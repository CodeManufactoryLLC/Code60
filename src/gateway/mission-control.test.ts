import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { MissionControlSnapshot } from "../bridge/index.js";
import { startGateway } from "./server.js";

// The version a page from this build sends; vitest.config.ts fills it in from package.json.
declare const __CODE60_VERSION__: string;

const owned: { directory: string; gateway: Awaited<ReturnType<typeof startGateway>> }[] = [];

afterEach(async () => {
  for (const fixture of owned.splice(0)) {
    await fixture.gateway.stop();
    await rm(fixture.directory, { recursive: true, force: true });
  }
});

async function startFixture() {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-mc-gw-")));
  const assets = join(directory, "assets");
  await mkdir(assets);
  await writeFile(join(assets, "index.html"), "<!doctype html><title>Code60</title>");
  const env = {
    ...process.env,
    HOME: directory,
    SHELL: "/bin/sh",
    XDG_DATA_HOME: join(directory, "data"),
    XDG_STATE_HOME: join(directory, "state"),
    XDG_CONFIG_HOME: join(directory, "config"),
  };
  const gateway = await startGateway({
    env,
    assets,
    roots: [directory],
  });
  owned.push({ directory, gateway });
  return gateway;
}

describe("gateway mission-control-snapshot RPC", () => {
  it("returns validated telemetry snapshots across windows and rejects invalid queries", async () => {
    const gateway = await startFixture();
    const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${gateway.origin}${path}`, {
        method: "POST",
        headers: { Origin: gateway.origin, "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      });

    const session = (await (
      await post("/api/connect", { version: __CODE60_VERSION__ })
    ).json()) as {
      token: string;
      generation: number;
    };
    const auth = {
      "X-Code60-Session": session.token,
      "X-Code60-Generation": String(session.generation),
      "X-Code60-Client": crypto.randomUUID(),
    };

    const call = (value?: unknown) =>
      post(
        "/api/operation",
        {
          id: crypto.randomUUID(),
          operation: "mission-control-snapshot",
          ...(value === undefined ? {} : { value }),
        },
        auth,
      );

    const events = new AbortController();
    let draining: Promise<void> | undefined;
    try {
      const stream = await fetch(`${gateway.origin}/api/events`, {
        headers: auth,
        signal: events.signal,
      });
      expect(stream.status).toBe(200);
      const reader = stream.body?.getReader();
      if (!reader) throw new Error("Missing browser event stream");
      draining = (async () => {
        try {
          while (!(await reader.read()).done) {
            /* Drain SSE frames while the test page is attached. */
          }
        } catch {
          /* Stream aborted during teardown. */
        }
      })();

      const header = await post(
        "/api/operation",
        { id: crypto.randomUUID(), operation: "header-metrics" },
        auth,
      );
      expect(header.status).toBe(200);
      expect(await header.json()).toEqual({
        workingAgents: 0,
        runningAgents: 0,
        diskUsedPercent: expect.any(Number),
      });

      // Default 15m window
      const defaultRes = await call({});
      expect(defaultRes.status).toBe(200);
      const defaultSnapshot = (await defaultRes.json()) as MissionControlSnapshot;
      expect(defaultSnapshot.window).toBe("15m");
      expect(defaultSnapshot.timestamps).toHaveLength(180);
      expect(Array.isArray(defaultSnapshot.events)).toBe(true);
      expect(defaultSnapshot.series.map((s) => s.id)).toEqual([
        "estimated-token-spend",
        "cpu-utilization",
        "disk-space",
        "running-agents",
        "working-agents",
        "open-debug-cases",
        "event-tool-calls",
        "event-thoughts",
        "event-acp-payloads",
        "event-turns-started",
        "event-turns-ended",
      ]);
      // Startup samples populate disk space and both running/working agent counters.
      const diskSpace = defaultSnapshot.series.find((s) => s.id === "disk-space");
      expect(diskSpace?.latest).not.toBeNull();
      expect(diskSpace?.latest ?? -1).toBeGreaterThanOrEqual(0);
      expect(diskSpace?.latest ?? 101).toBeLessThanOrEqual(100);
      const runningAgents = defaultSnapshot.series.find((s) => s.id === "running-agents");
      expect(runningAgents?.latest).toBe(0);
      const workingAgents = defaultSnapshot.series.find((s) => s.id === "working-agents");
      expect(workingAgents?.latest).toBe(0);
      const openCases = defaultSnapshot.series.find((s) => s.id === "open-debug-cases");
      expect(openCases?.latest).toBe(0);

      // Short 1s-resolution windows (30s, 1m, 2m) plus 5m and 24h windows
      const thirtySec = (await (await call({ window: "30s" })).json()) as MissionControlSnapshot;
      expect(thirtySec.timestamps).toHaveLength(30);
      expect(thirtySec.bucketMs).toBe(1_000);

      const oneMin = (await (await call({ window: "1m" })).json()) as MissionControlSnapshot;
      expect(oneMin.timestamps).toHaveLength(60);
      expect(oneMin.bucketMs).toBe(1_000);

      const twoMin = (await (await call({ window: "2m" })).json()) as MissionControlSnapshot;
      expect(twoMin.timestamps).toHaveLength(120);
      expect(twoMin.bucketMs).toBe(1_000);

      const fiveMinRes = await call({ window: "5m" });
      expect(fiveMinRes.status).toBe(200);
      const fiveMin = (await fiveMinRes.json()) as MissionControlSnapshot;
      expect(fiveMin.timestamps).toHaveLength(60);

      const dayRes = await call({ window: "24h" });
      expect(dayRes.status).toBe(200);
      const day = (await dayRes.json()) as MissionControlSnapshot;
      expect(day.timestamps).toHaveLength(240);

      // Strict Zod schema rejects unsupported windows and unexpected keys (SEC-1.2.1).
      const invalidWindow = await call({ window: "99d" });
      expect(invalidWindow.status).toBe(400);

      const extraField = await call({ window: "5m", unexpected: true });
      expect(extraField.status).toBe(400);
    } finally {
      events.abort();
      await draining;
    }
  });
});
