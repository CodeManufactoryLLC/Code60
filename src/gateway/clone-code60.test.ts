import { once } from "node:events";
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { startGateway } from "./server.js";

// The version a page from this build sends; vitest.config.ts fills it in from package.json.
declare const __CODE60_VERSION__: string;

const owned: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of owned.splice(0).reverse()) await close();
});

async function freePort(): Promise<number> {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("Missing ephemeral port");
  await new Promise<void>((done) => probe.close(() => done()));
  return address.port;
}

async function fixture(container: boolean) {
  const containerPort = container ? await freePort() : 0;
  const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-clone-gw-")));
  const assets = join(directory, "assets");
  const workspaces = join(directory, "workspaces");
  await mkdir(assets);
  await mkdir(workspaces);
  await writeFile(join(assets, "index.html"), "<!doctype html><title>Code60</title>");
  const env = {
    ...process.env,
    HOME: directory,
    SHELL: "/bin/sh",
    CODE60_DEV_CONTAINER: "0",
    XDG_DATA_HOME: join(directory, "data"),
    XDG_STATE_HOME: join(directory, "state"),
    XDG_CONFIG_HOME: join(directory, "config"),
  };
  const gateway = await startGateway({
    env,
    assets,
    roots: [workspaces],
    ...(container
      ? {
          container: {
            port: containerPort,
            bindHost: "127.0.0.1" as const,
            origin: `http://127.0.0.1:${containerPort}`,
          },
        }
      : {}),
  });
  owned.push(async () => {
    await gateway.stop();
    await rm(directory, { recursive: true, force: true });
  });
  // Container mode serves the exact configured origin; development mode serves its own.
  const origin = gateway.origin;
  const base = gateway.origin;
  const headers = {
    Host: new URL(origin).host,
    Origin: origin,
    "Content-Type": "application/json",
  };
  const connect = await (
    await fetch(`${base}/api/connect`, {
      method: "POST",
      headers,
      body: JSON.stringify({ version: __CODE60_VERSION__ }),
    })
  ).json();
  const auth = {
    ...headers,
    "X-Code60-Session": String(connect.token),
    "X-Code60-Generation": String(connect.generation),
    "X-Code60-Client": crypto.randomUUID(),
  };
  // Operations require the page's event stream to be attached.
  const stream = await fetch(`${base}/api/events`, {
    headers: auth,
    signal: AbortSignal.timeout(20_000),
  });
  const reader = stream.body?.getReader();
  owned.push(async () => {
    await reader?.cancel().catch(() => {});
  });
  const operation = (value?: unknown) =>
    fetch(`${base}/api/operation`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        id: crypto.randomUUID(),
        operation: "clone-code60",
        ...(value === undefined ? {} : { value }),
      }),
    });
  return { operation, workspaces, base, auth, reader };
}

it("reports the fixed checkout as ready in the container and rejects unexpected fields", async () => {
  const f = await fixture(true);
  const response = await f.operation({ action: "status" });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    state: "ready",
    repositoryUrl: "https://github.com/CodeManufactoryLLC/code60.git",
    destination: join(f.workspaces, "code60"),
    message: null,
    detail: null,
  });
  for (const body of [
    { action: "status", url: "https://example.invalid/x.git" },
    { action: "clone", path: "/etc" },
    { action: "other" },
    undefined,
  ])
    expect((await f.operation(body)).status).toBe(400);
  expect(await readdir(f.workspaces)).toEqual([]);
});

it("is unavailable outside the container and never writes to the workspace", async () => {
  const f = await fixture(false);
  const response = await f.operation({ action: "clone" });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ state: "unavailable", destination: null });
  expect(await readdir(f.workspaces)).toEqual([]);
});

it("downloads nothing when the human declines the confirmation", async () => {
  const f = await fixture(true);
  const pending = f.operation({ action: "clone" });
  const reader = f.reader;
  let received = "";
  while (!received.includes('"event":"interaction"')) {
    const frame = await reader?.read();
    if (frame?.done) throw new Error("Interaction stream ended early");
    received += new TextDecoder().decode(frame?.value);
  }
  const interaction = received
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice(6)))
    .find((frame) => frame.event === "interaction").value;
  expect(interaction).toMatchObject({ title: "Clone Code60?" });
  expect(interaction.detail).toContain(join(f.workspaces, "code60"));
  const answered = await fetch(`${f.base}/api/interaction`, {
    method: "POST",
    headers: f.auth,
    body: JSON.stringify({ id: interaction.id, accepted: false }),
  });
  expect(answered.status).toBe(200);
  expect(await (await pending).json()).toMatchObject({ state: "ready" });
  expect(await readdir(f.workspaces)).toEqual([]);
});
