import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { startGateway } from "../src/gateway/server.js";
import { fakeGithub, json } from "./support/fake-github.js";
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

/** A real gateway, application host and GitHub service; only the GitHub network is replaced. */
async function fixture(extra: Record<string, string>) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-github-gateway-")));
  const assets = join(directory, "assets");
  await mkdir(assets);
  await writeFile(join(assets, "index.html"), "<!doctype html><title>Code60</title>");
  const github = fakeGithub(TOKEN, { "/user": () => json({ login: "octo", name: "Octo" }) });
  // Hermetic: a token in the developer's own shell must not decide what this gateway sees.
  const { CODE60_GITHUB_TOKEN: _ambient, ...ambient } = process.env;
  const env: NodeJS.ProcessEnv = {
    ...ambient,
    HOME: directory,
    SHELL: "/bin/sh",
    XDG_DATA_HOME: join(directory, "data"),
    XDG_STATE_HOME: join(directory, "state"),
    XDG_CONFIG_HOME: join(directory, "config"),
    ...extra,
  };
  const gateway = await startGateway({
    env,
    assets,
    roots: [directory],
    githubFetch: github.network,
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
  /** One authenticated browser operation; returns the HTTP status and the raw response text. */
  const operation = async (name: string, value: unknown) => {
    const response = await post(
      "/api/operation",
      { id: crypto.randomUUID(), operation: name, value },
      auth,
    );
    return { status: response.status, text: await response.text() };
  };
  return { env, gateway, github, operation };
}

it("hands a token from the backend environment to the GitHub integration and removes it from the environment", async () => {
  const { env, gateway, github, operation } = await fixture({ CODE60_GITHUB_TOKEN: TOKEN });
  // Processes that inherit the backend environment (agents, providers, terminals, Git) cannot
  // see it (SEC-4.5.3).
  expect("CODE60_GITHUB_TOKEN" in env).toBe(false);
  expect(Object.values(env)).not.toContain(TOKEN);

  // The captured token reached the real GitHub service through the gateway's own wiring.
  const status = await operation("github-connection", { action: "status" });
  expect(status.status).toBe(200);
  expect(JSON.parse(status.text)).toEqual({
    status: "environment",
    account: { login: "octo", name: "Octo" },
    problem: null,
    token: { kind: "other", expiresAt: null },
  });
  expect(github.requests.map((request) => request.authorization)).toEqual([`Bearer ${TOKEN}`]);

  // The browser can neither replace nor remove it, and no response carries it.
  const replace = await operation("github-connection", {
    action: "connect",
    token: "replacement",
    temporary: true,
  });
  const remove = await operation("github-connection", { action: "disconnect" });
  expect(replace.status).not.toBe(200);
  expect(remove.status).not.toBe(200);
  const after = await operation("github-connection", { action: "status" });
  expect(JSON.parse(after.text).status).toBe("environment");
  // No project is open, so the overview answers without a repository read.
  const overview = await operation("github-overview", null);
  expect(overview.status).toBe(200);
  expect(JSON.parse(overview.text).state).toBe("no-project");
  const pages = await Promise.all(
    ["/", "/api/connection"].map(async (path) => (await fetch(`${gateway.origin}${path}`)).text()),
  );
  for (const text of [status.text, replace.text, remove.text, after.text, overview.text, ...pages])
    expect(text).not.toContain(TOKEN);
});

it("reports no environment token when the backend was started without one", async () => {
  const { github, operation } = await fixture({});
  const status = JSON.parse((await operation("github-connection", { action: "status" })).text);
  expect(typeof status.status).toBe("string");
  expect(status.status).not.toBe("environment");
  expect(github.requests).toEqual([]);
});
