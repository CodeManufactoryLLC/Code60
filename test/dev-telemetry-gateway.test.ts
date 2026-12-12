import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { devTelemetryRecordSchema } from "../src/contracts/index.js";
import { startGateway } from "../src/gateway/server.js";
import { runTelemetryCli } from "../src/management/telemetry.js";
import { DEV_TELEMETRY_FILE } from "../src/platform/index.js";

// The version a page from this build sends; vitest.config.ts fills it in from package.json.
declare const __CODE60_VERSION__: string;

interface Fixture {
  directory: string;
  gateway: Awaited<ReturnType<typeof startGateway>>;
  detach: () => Promise<void>;
}
const owned: Fixture[] = [];

afterEach(async () => {
  for (const fixture of owned.splice(0)) {
    await fixture.detach();
    await fixture.gateway.stop();
    await rm(fixture.directory, { recursive: true, force: true });
  }
});

async function open(telemetry: boolean) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-dev-telemetry-gw-")));
  const assets = join(directory, "assets");
  await mkdir(assets);
  await writeFile(join(assets, "index.html"), "<!doctype html><title>Code60</title>");
  const { CODE60_GITHUB_TOKEN: _token, CODE60_DEV_TELEMETRY: _telemetry, ...ambient } = process.env;
  const gateway = await startGateway({
    env: {
      ...ambient,
      HOME: directory,
      SHELL: "/bin/sh",
      XDG_DATA_HOME: join(directory, "data"),
      XDG_STATE_HOME: join(directory, "state"),
      XDG_CONFIG_HOME: join(directory, "config"),
      ...(telemetry ? { CODE60_DEV_TELEMETRY: "1" } : {}),
    },
    assets,
    roots: [directory],
  });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${gateway.origin}${path}`, {
      method: "POST",
      headers: { Origin: gateway.origin, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const session = (await (await post("/api/connect", { version: __CODE60_VERSION__ })).json()) as {
    token: string;
    generation: number;
  };
  const auth = {
    "X-Code60-Session": session.token,
    "X-Code60-Generation": String(session.generation),
    "X-Code60-Client": crypto.randomUUID(),
  };
  const call = (operation: string, value?: unknown) =>
    post(
      "/api/operation",
      { id: crypto.randomUUID(), operation, ...(value === undefined ? {} : { value }) },
      auth,
    );
  // Operations run only for a page whose event stream is attached.
  const events = new AbortController();
  const stream = await fetch(`${gateway.origin}/api/events`, {
    headers: auth,
    signal: events.signal,
  });
  expect(stream.status).toBe(200);
  const reader = stream.body?.getReader();
  if (!reader) throw new Error("Missing browser event stream");
  const draining = (async () => {
    try {
      while (!(await reader.read()).done) {
        /* Drain SSE frames while the test page is attached. */
      }
    } catch {
      /* Stream aborted during teardown. */
    }
  })();
  const fixture: Fixture = {
    directory,
    gateway,
    detach: async () => {
      events.abort();
      await draining;
    },
  };
  owned.push(fixture);
  const status = async () =>
    (await (await fetch(`${gateway.origin}/api/connection`)).json()) as Record<string, unknown>;
  const telemetryDir = join(directory, "state", "code60", "dev-telemetry");
  return { fixture, call, status, telemetryDir };
}

const batch = (name: string) => ({
  records: [
    {
      ts: new Date().toISOString(),
      kind: "error",
      name,
      attrs: { page: "#/home" },
      err: { name: "TypeError", message: "x is undefined", stack: "TypeError: x\n at app.js:1:1" },
    },
  ],
});

it("adds nothing while telemetry is off", async () => {
  const { call, status, telemetryDir } = await open(false);
  expect(await status()).not.toHaveProperty("devTelemetry");
  const refused = await call("dev-telemetry-ingest", batch("renderer.error"));
  expect(refused.status).toBe(400);
  expect(await refused.json()).toEqual({ error: "Dev telemetry is off." });
  expect((await call("github-repositories")).status).toBe(200);
  expect(existsSync(telemetryDir)).toBe(false);
});

/**
 * Seam test (TEST-1.3.1): the real gateway records operations, failures and browser records,
 * and every written line satisfies the contract `code60 telemetry` reads.
 */
it("records operations, hidden failure causes and browser telemetry for the CLI", async () => {
  const { fixture, call, status, telemetryDir } = await open(true);
  expect(await status()).toMatchObject({ devTelemetry: true });
  expect((await call("github-repositories")).status).toBe(200);
  expect((await call("github-overview", { databaseEpoch: 0 })).status).toBe(400);
  expect((await call("dev-telemetry-ingest", batch("renderer.error"))).status).toBe(200);
  // Only renderer names are accepted from the browser.
  expect((await call("dev-telemetry-ingest", batch("process.exit"))).status).toBe(400);

  await fixture.detach();
  await fixture.gateway.stop();
  owned.splice(owned.indexOf(fixture), 1);
  const files = (await readdir(telemetryDir)).filter((entry) => DEV_TELEMETRY_FILE.test(entry));
  expect(files.length).toBeGreaterThan(0);
  const records = [];
  for (const file of files)
    for (const line of (await readFile(join(telemetryDir, file), "utf8")).split("\n"))
      if (line) records.push(devTelemetryRecordSchema.parse(JSON.parse(line)));

  expect(records.find((record) => record.name === "telemetry.started")?.proc).toBe("gateway");
  const operation = records.find(
    (record) =>
      record.name === "gateway.operation" && record.attrs?.operation === "github-repositories",
  );
  expect(operation).toMatchObject({ kind: "span", outcome: "ok" });
  expect(operation?.attrs?.result).toMatchObject({ repositories: [] });
  expect(
    records.find(
      (record) => record.name === "http.request" && record.attrs?.path === "/api/operation",
    ),
  ).toMatchObject({ kind: "span", attrs: { method: "POST", status: 200 } });
  expect(records.some((record) => record.name === "sse.connect")).toBe(true);
  expect(
    records.find((record) => record.name === "http.request_failed")?.err?.message,
  ).toBeTruthy();
  expect(records.find((record) => record.name === "renderer.error")).toMatchObject({
    proc: "renderer",
    err: { name: "TypeError", message: "x is undefined" },
  });
  // The ingest itself is never traced, so browser telemetry cannot feed back on itself.
  expect(
    records.some(
      (record) =>
        record.name === "gateway.operation" && record.attrs?.operation === "dev-telemetry-ingest",
    ),
  ).toBe(false);

  let output = "";
  await runTelemetryCli(
    ["summary", "--dir", telemetryDir],
    {},
    {
      write: (text) => {
        output += text;
      },
      cwd: fixture.directory,
      now: Date.now,
    },
  );
  expect(output).toContain("gateway.operation github-repositories");
  expect(output).toContain("renderer.error");
  await rm(fixture.directory, { recursive: true, force: true });
});
