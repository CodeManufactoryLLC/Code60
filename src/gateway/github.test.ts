import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { GithubConnectionState, GithubOverview } from "../bridge/index.js";
import { startGateway } from "./server.js";

const owned: { directory: string; gateway: Awaited<ReturnType<typeof startGateway>> }[] = [];

afterEach(async () => {
  for (const fixture of owned.splice(0)) {
    await fixture.gateway.stop();
    await rm(fixture.directory, { recursive: true, force: true });
  }
});

/**
 * Seam test (TEST-1.3.1): the real gateway composes the real controller, GitHub service and
 * credential helper. No token is ever stored here, so no request leaves the machine.
 */
it("serves the GitHub operations to the controlling page and validates their inputs", async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-github-gw-")));
  const assets = join(directory, "assets");
  await mkdir(assets);
  await writeFile(join(assets, "index.html"), "<!doctype html><title>Code60</title>");
  const gateway = await startGateway({
    env: {
      ...process.env,
      HOME: directory,
      SHELL: "/bin/sh",
      XDG_DATA_HOME: join(directory, "data"),
      XDG_STATE_HOME: join(directory, "state"),
      XDG_CONFIG_HOME: join(directory, "config"),
    },
    assets,
    roots: [directory],
  });
  owned.push({ directory, gateway });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${gateway.origin}${path}`, {
      method: "POST",
      headers: { Origin: gateway.origin, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const session = (await (await post("/api/connect", { version: 1 })).json()) as {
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
  try {
    const status = await call("github-connection", { action: "status" });
    expect(status.status).toBe(200);
    const connection = (await status.json()) as GithubConnectionState;
    // No token exists in a fresh home; the keychain itself may be absent on this host.
    expect(["missing", "locked", "unavailable"]).toContain(connection.status);
    expect(connection.account).toBeNull();
    expect(connection.problem).toBeNull();

    const overview = await call("github-overview");
    expect(overview.status).toBe(200);
    expect((await overview.json()) as GithubOverview).toMatchObject({
      state: "not-connected",
      repository: null,
      pullRequests: [],
      issues: [],
    });

    for (const [operation, value] of [
      ["github-connection", { action: "read-token" }],
      ["github-connection", { action: "connect", token: "has space" }],
      ["github-connection", undefined],
      ["github-overview", { repository: "other/repo" }],
    ] as const)
      expect((await call(operation, value)).status, JSON.stringify(value)).not.toBe(200);

    // The gateway stays live after rejected requests.
    expect((await call("github-connection", { action: "status" })).status).toBe(200);
  } finally {
    events.abort();
    await draining;
  }
});
