import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { startGateway } from "../src/gateway/server.js";
import { syntheticSecret } from "./support/synthetic-secrets.js";

// The version a page from this build sends; vitest.config.ts fills it in from package.json.
declare const __CODE60_VERSION__: string;

// Assembled at runtime so repository secret scanning does not flag the fixture.
const KEY = syntheticSecret("sk", "or", "v1", "gateway", "fixture");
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

/** A real gateway, application host and key store, started with `extra` in the environment. */
async function fixture(extra: Record<string, string>) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-openrouter-gateway-")));
  const assets = join(directory, "assets");
  await mkdir(assets);
  await writeFile(join(assets, "index.html"), "<!doctype html><title>Code60</title>");
  // Hermetic: a key in the developer's own shell must not decide what this gateway sees.
  const { OPENROUTER_API_KEY: _ambient, ...ambient } = process.env;
  const env: NodeJS.ProcessEnv = {
    ...ambient,
    HOME: directory,
    SHELL: "/bin/sh",
    XDG_DATA_HOME: join(directory, "data"),
    XDG_STATE_HOME: join(directory, "state"),
    XDG_CONFIG_HOME: join(directory, "config"),
    ...extra,
  };
  const gateway = await startGateway({ env, assets, roots: [directory] });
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
  return { env, gateway, operation };
}

it("hands a key from the backend environment to the application and removes it from the environment", async () => {
  const { env, gateway, operation } = await fixture({ OPENROUTER_API_KEY: KEY });
  // Processes that inherit the backend environment (other providers, terminals) cannot see it.
  expect("OPENROUTER_API_KEY" in env).toBe(false);
  expect(Object.values(env)).not.toContain(KEY);

  // The captured key reached the real application host through the gateway's own wiring.
  const status = await operation("openrouter-key", { action: "status" });
  expect(status.status).toBe(200);
  expect(JSON.parse(status.text)).toEqual({ status: "environment" });

  // The browser can neither replace nor remove it, and no response carries it.
  const replace = await operation("openrouter-key", { action: "set", key: "replacement" });
  const remove = await operation("openrouter-key", { action: "clear" });
  expect(replace.status).not.toBe(200);
  expect(remove.status).not.toBe(200);
  expect(JSON.parse((await operation("openrouter-key", { action: "status" })).text)).toEqual({
    status: "environment",
  });
  const pages = await Promise.all(
    ["/", "/api/connection"].map(async (path) => (await fetch(`${gateway.origin}${path}`)).text()),
  );
  for (const text of [status.text, replace.text, remove.text, ...pages])
    expect(text).not.toContain(KEY);
});

it("reports no environment key when the backend was started without one", async () => {
  const { operation } = await fixture({});
  const status = JSON.parse((await operation("openrouter-key", { action: "status" })).text);
  expect(typeof status.status).toBe("string");
  expect(status.status).not.toBe("environment");
});
