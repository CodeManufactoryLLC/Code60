import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { startGateway } from "../src/gateway/server.js";
import { fakeGithub, fakeKeychain, json } from "./support/fake-github.js";
import { syntheticSecret } from "./support/synthetic-secrets.js";

// The version a page from this build sends; vitest.config.ts fills it in from package.json.
declare const __CODE60_VERSION__: string;

// Assembled at runtime so repository secret scanning does not flag the fixture.
const TOKEN = syntheticSecret("github", "pat", "gateway", "fixture");
const owned: {
  directory: string;
  gateway: Awaited<ReturnType<typeof startGateway>>;
  page: AbortController;
  draining: Promise<void>;
}[] = [];
afterEach(async () => {
  for (const item of owned.splice(0)) {
    item.page.abort();
    await item.draining;
    await item.gateway.stop();
    await rm(item.directory, { recursive: true, force: true });
  }
});

it("removes the retired CODE60_GITHUB_TOKEN from its environment and never uses it", async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-github-gateway-")));
  const assets = join(directory, "assets");
  await mkdir(assets);
  await writeFile(join(assets, "index.html"), "<!doctype html><title>Code60</title>");
  // GitHub answers only this token, so an account here would mean the gateway used it.
  const github = fakeGithub(TOKEN, { "/user": () => json({ login: "octo", name: "Octo" }) });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: directory,
    SHELL: "/bin/sh",
    XDG_DATA_HOME: join(directory, "data"),
    XDG_STATE_HOME: join(directory, "state"),
    XDG_CONFIG_HOME: join(directory, "config"),
    CODE60_GITHUB_TOKEN: TOKEN,
  };
  const gateway = await startGateway({
    env,
    assets,
    roots: [directory],
    githubFetch: github.network,
    // An empty in-memory keychain: the real one is never read, and nothing is signed in.
    credentials: fakeKeychain().port,
  });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${gateway.origin}${path}`, {
      method: "POST",
      headers: { Origin: gateway.origin, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const session = await (await post("/api/connect", { version: __CODE60_VERSION__ })).json();
  const auth = {
    "X-Code60-Session": session.token,
    "X-Code60-Generation": String(session.generation),
    "X-Code60-Client": crypto.randomUUID(),
  };
  // Operations need a live page: hold the event stream open and consume it, as a browser does.
  const page = new AbortController();
  const stream = await fetch(`${gateway.origin}/api/events`, {
    headers: auth,
    signal: page.signal,
  });
  const reader = stream.body?.getReader();
  if (!reader) throw new Error("Missing browser event stream");
  const draining = (async () => {
    try {
      while (!(await reader.read()).done) {
        /* consume authenticated notices */
      }
    } catch {
      if (!page.signal.aborted) throw new Error("Browser event stream ended unexpectedly");
    }
  })();
  owned.push({ directory, gateway, page, draining });

  // Processes that inherit the backend environment (agents, providers, terminals, Git) cannot
  // see it (SEC-4.5.3).
  expect("CODE60_GITHUB_TOKEN" in env).toBe(false);
  expect(Object.values(env)).not.toContain(TOKEN);

  // GitHub is not connected through it: no request carries it and no account comes from it.
  const response = await post(
    "/api/operation",
    { id: crypto.randomUUID(), operation: "github-connection", value: { action: "status" } },
    auth,
  );
  expect(response.status).toBe(200);
  const text = await response.text();
  expect(JSON.parse(text)).toMatchObject({ status: "missing", account: null, problem: null });
  expect(github.requests).toEqual([]);
  expect(text).not.toContain(TOKEN);
});
