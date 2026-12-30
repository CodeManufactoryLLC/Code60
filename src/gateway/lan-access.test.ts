import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { WebSocket } from "ws";
import type { Tunnel } from "./internet-access.js";
import { startGateway } from "./server.js";

// The version a page from this build sends; vitest.config.ts fills it in from package.json.
declare const __CODE60_VERSION__: string;

const owned: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of owned.splice(0).reverse()) await close();
});
async function fixture(tunnel?: Tunnel) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-lan-access-")));
  const assets = join(directory, "assets");
  await mkdir(assets);
  await writeFile(join(assets, "index.html"), "<!doctype html><title>Bundled LAN</title>");
  await writeFile(join(assets, "private.map"), "not served");
  const env = {
    ...process.env,
    HOME: directory,
    CODE60_DEV_CONTAINER: "0",
    XDG_STATE_HOME: join(directory, "state"),
    XDG_CONFIG_HOME: join(directory, "config"),
    SHELL: "/bin/sh",
  };
  let target = 0;
  const options = {
    env,
    assets,
    roots: [directory],
    ...(tunnel
      ? {
          internetTunnel: async (port: number, email: string, privateHost?: string) => {
            target = port;
            return tunnel(port, email, privateHost);
          },
        }
      : {}),
    lanPublisher: {
      address: async () => "192.168.50.20",
      publish: async (port: number) => {
        target = port;
        return "192.168.50.20";
      },
      withdraw: async () => {},
      onLost: () => () => {},
      close: async () => {},
    },
  };
  let gateway = await startGateway(options);
  owned.push(async () => {
    await gateway.stop();
    await rm(directory, { recursive: true, force: true });
  });
  const post = async (
    origin: string,
    path: string,
    value: unknown,
    auth: Record<string, string> = {},
    extra: Record<string, string> = {},
  ) =>
    raw(origin, path, {
      method: "POST",
      body: JSON.stringify(value),
      headers: { "Content-Type": "application/json", Origin: origin, ...auth, ...extra },
    });
  const local = (await post(gateway.origin, "/api/connect", { version: __CODE60_VERSION__ })).value;
  const auth = {
    "X-Code60-Session": String(local.token),
    "X-Code60-Generation": String(local.generation),
    "X-Code60-Client": crypto.randomUUID(),
  };
  const stream = (origin: string, headers: Record<string, string>) =>
    new Promise<void>((resolve, reject) => {
      const request = httpRequest(
        `http://127.0.0.1:${origin === gateway.origin ? new URL(origin).port : target}/api/events`,
        { headers: { Host: new URL(origin).host, ...headers } },
        (response) => {
          response.resume();
          owned.push(async () => {
            response.destroy();
            request.destroy();
          });
          resolve();
        },
      );
      request.once("error", reject);
      request.end();
    });
  await stream(gateway.origin, auth);
  const operation = (name: string, value?: unknown) =>
    post(
      gateway.origin,
      "/api/operation",
      { id: crypto.randomUUID(), operation: name, ...(value === undefined ? {} : { value }) },
      auth,
    );
  async function raw(
    origin: string,
    path: string,
    options: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ) {
    return new Promise<{ status: number; value: Record<string, unknown> }>((resolve, reject) => {
      const request = httpRequest(
        `http://127.0.0.1:${origin === gateway.origin ? new URL(origin).port : target}${path}`,
        {
          method: options.method ?? "GET",
          headers: { Host: new URL(origin).host, ...options.headers },
        },
        (response) => {
          let body = "";
          response.on("data", (bytes) => {
            body += bytes;
          });
          response.on("end", () => {
            let value: Record<string, unknown>;
            try {
              value = JSON.parse(body);
            } catch {
              value = { html: body };
            }
            resolve({ status: response.statusCode ?? 0, value });
          });
        },
      );
      request.on("error", reject);
      request.end(options.body);
    });
  }
  return {
    operation,
    raw,
    post,
    stream,
    auth,
    directory,
    env,
    get gateway() {
      return gateway;
    },
    async restart() {
      await gateway.stop();
      gateway = await startGateway(options);
    },
  };
}
it("requires LAN-scoped pairing and denies local tokens, management and remote administration", async () => {
  const f = await fixture();
  expect((await f.operation("web-server-status")).value).toMatchObject({
    enabled: false,
    state: "disabled",
    canManage: true,
  });
  expect((await f.operation("web-server-enabled", { enabled: true, port: 80 })).status).toBe(400);
  const enabled = await f.operation("web-server-enabled", { enabled: true });
  expect(enabled.status).toBe(200);
  const origin = enabled.value.url as string;
  expect((await f.raw(origin, "/api/connection")).value.requirePairing).toBe(true);
  expect((await f.post(origin, "/api/connect", { version: __CODE60_VERSION__ })).status).toBe(403);
  expect((await f.raw(origin, "/api/session", { headers: f.auth })).status).toBe(400);
  const management = JSON.parse(
    await readFile(join(f.directory, "state/code60/gateway/connection.json"), "utf8"),
  );
  for (const path of ["/management/status", "/management/prepare-database"])
    expect(
      (
        await f.raw(origin, path, {
          method: "POST",
          headers: { "X-Code60-Management": management.token },
        })
      ).status,
    ).toBe(403);
  // Pages of a file tree are never served to another device.
  expect(
    (await f.raw(origin, "/", { headers: { Host: `${"0".repeat(32)}.localhost` } })).status,
  ).toBe(403);
  expect((await f.raw(origin, "/private.map")).status).toBe(404);
  expect((await f.raw(origin, "/?import")).status).toBe(400);
  expect(
    (
      await f.raw(origin, "/", {
        headers: {
          "Sec-Fetch-Site": "cross-site",
          "Sec-Fetch-Mode": "navigate",
          "Sec-Fetch-Dest": "document",
        },
      })
    ).status,
  ).toBe(200);
  const firstCode = (await f.operation("web-server-code")).value.code;
  const code = (await f.operation("web-server-code")).value.code;
  expect(code).toMatch(/^[0-9]{3}-[0-9]{3}$/);
  expect(
    (await f.post(origin, "/api/pair", { version: __CODE60_VERSION__, code: firstCode })).status,
  ).toBe(400);
  expect(
    (await f.post(f.gateway.origin, "/api/pair", { version: __CODE60_VERSION__, code })).status,
  ).toBe(400);
  const paired = await f.post(origin, "/api/pair", {
    version: __CODE60_VERSION__,
    code: String(code).replace("-", ""),
  });
  expect(paired.status).toBe(200);
  expect((await f.post(origin, "/api/pair", { version: __CODE60_VERSION__, code })).status).toBe(
    400,
  );
  const remote = {
    "X-Code60-Session": String(paired.value.token),
    "X-Code60-Generation": String(paired.value.generation),
    "X-Code60-Client": crypto.randomUUID(),
  };
  expect((await f.raw(f.gateway.origin, "/api/session", { headers: remote })).status).toBe(400);
  const takeover = await f.post(origin, "/api/control", {}, remote);
  remote["X-Code60-Generation"] = String(takeover.value.generation);
  await f.stream(origin, remote);
  for (const operation of ["web-server-enabled", "web-server-code"])
    expect(
      (
        await f.post(
          origin,
          "/api/operation",
          { id: crypto.randomUUID(), operation, value: { enabled: false } },
          remote,
        )
      ).value.error,
    ).toContain("localhost");
  expect(
    (
      await f.post(
        origin,
        "/api/operation",
        { id: crypto.randomUUID(), operation: "web-server-status" },
        remote,
      )
    ).value.canManage,
  ).toBe(false);
});
it("persists only the preference, throttles pairing and restores listeners without retaining codes", async () => {
  const f = await fixture();
  const origin = String((await f.operation("web-server-enabled", { enabled: true })).value.url);
  const code = (await f.operation("web-server-code")).value.code;
  for (let index = 0; index < 10; index++)
    expect(
      (await f.post(origin, "/api/pair", { version: __CODE60_VERSION__, code: "invalid" })).status,
    ).toBe(400);
  expect((await f.post(origin, "/api/pair", { version: __CODE60_VERSION__, code })).status).toBe(
    429,
  );
  const text = await readFile(join(f.directory, "state/code60/gateway/settings.json"), "utf8");
  expect(JSON.parse(text)).toEqual({ webServerEnabled: true });
  expect(text).not.toContain(code);
  await f.restart();
  const restoredOrigin = `http://192.168.50.20:${new URL(f.gateway.origin).port}`;
  expect((await f.raw(restoredOrigin, "/api/connection")).value.requirePairing).toBe(true);
  expect(
    (
      await f.raw(restoredOrigin, "/api/pair", {
        method: "POST",
        headers: { Origin: restoredOrigin, "Content-Type": "application/json" },
        body: JSON.stringify({ version: __CODE60_VERSION__, code }),
      })
    ).status,
  ).not.toBe(200);
  expect((await fetch(f.gateway.origin)).status).toBe(200);
});
it("pairs by email once, only over the protected helper hop for the active link", async () => {
  const origin = "https://email-test.trycloudflare.com";
  const host = new URL(origin).host;
  let port = 0;
  let helper: string | undefined;
  const f = await fixture(async (p, _email, privateHost) => {
    port = p;
    helper = privateHost;
    return {
      origin: Promise.resolve(origin),
      exited: new Promise<void>(() => {}),
      async stop() {},
    };
  });
  const start = async (pairByEmail: boolean) => {
    const result = await f.operation("internet-access", {
      enabled: true,
      email: "person@example.org",
      ...(pairByEmail ? { pairByEmail: true } : {}),
    });
    expect(result.status).toBe(200);
  };
  const stop = async () =>
    expect((await f.operation("internet-access", { enabled: false })).status).toBe(200);
  const open = (target: string, forward = host) =>
    new WebSocket(`ws://127.0.0.1:${port}/api/live`, {
      origin,
      headers: { Host: target, "X-Forwarded-Host": forward },
    });
  const pair = async (socket: WebSocket, version = __CODE60_VERSION__) => {
    const response = once(socket, "message");
    socket.send(JSON.stringify({ id: 1, path: "/api/email-pair", body: { version } }));
    const [bytes] = await response;
    return JSON.parse(String(bytes));
  };
  await start(false);
  expect(helper).toBeUndefined();
  const standard = open(host);
  await once(standard, "open");
  expect(await pair(standard)).toEqual([1, 200, null]);
  standard.terminate();
  await stop();
  await start(true);
  if (!helper) throw Error("Missing helper binding");
  const firstHost = helper;
  const status = async () => (await f.operation("web-server-status")).value.internet;
  expect(JSON.stringify(await status())).not.toContain(helper);
  expect(await status()).toMatchObject({ emailPairing: "ready" });
  const direct = open(host);
  await once(direct, "open");
  expect(await pair(direct)).toEqual([1, 200, null]);
  direct.terminate();
  await once(open(helper, "other.example.org"), "error");
  const first = open(helper),
    second = open(helper);
  await Promise.all([once(first, "open"), once(second, "open")]);
  expect((await pair(first, "older"))[1]).toBe(409);
  const results = await Promise.all([pair(first), pair(second)]);
  expect(results.filter((r) => r[2]?.token)).toHaveLength(1);
  expect(results.filter((r) => r[2] === null)).toHaveLength(1);
  expect(await status()).toMatchObject({ emailPairing: "used" });
  expect(await pair(first)).toEqual([1, 200, null]);
  const session = results.find((r) => r[2])?.[2];
  first.terminate();
  second.terminate();
  await stop();
  await start(true);
  expect(helper).not.toBe(firstHost);
  await once(open(firstHost), "error");
  expect(
    (await f.raw(origin, "/api/session", { headers: { "X-Code60-Session": session.token } }))
      .status,
  ).not.toBe(200);
  await stop();
});

it("grants Desktop approval only to the requesting live socket and requires separate takeover", async () => {
  const origin = "https://approval-test.trycloudflare.com";
  let port = 0;
  const f = await fixture(async (p) => {
    port = p;
    return {
      origin: Promise.resolve(origin),
      exited: new Promise<void>(() => {}),
      async stop() {},
    };
  });
  expect(
    (await f.operation("internet-access", { enabled: true, email: "person@example.org" })).status,
  ).toBe(200);
  const open = () =>
    new WebSocket(`ws://127.0.0.1:${port}/api/live`, {
      origin,
      headers: { Host: new URL(origin).host },
    });
  const phone = open();
  const other = open();
  await Promise.all([once(phone, "open"), once(other, "open")]);
  let sequence = 0;
  const send = async (ws: WebSocket, action: string, id?: string) => {
    const reply = once(ws, "message");
    ws.send(
      JSON.stringify({
        id: ++sequence,
        path: "/api/desktop-approval",
        body: { version: __CODE60_VERSION__, action, id },
      }),
    );
    const [bytes] = await reply;
    return JSON.parse(String(bytes));
  };
  const [, ok, prompt] = await send(phone, "request");
  expect(ok).toBe(200);
  const waiting = send(phone, "wait", prompt.id);
  await expect
    .poll(async () => (await f.operation("web-server-status")).value.internet)
    .toMatchObject({ approval: prompt });
  expect((await send(other, "wait", prompt.id))[1]).toBe(410);
  expect((await send(other, "cancel", prompt.id))[1]).toBe(410);
  const allow = () => f.operation("internet-approval", { id: prompt.id, allow: true });
  expect((await allow()).status).toBe(200);
  const [, status, session] = await waiting;
  expect(status).toBe(200);
  expect(session).toMatchObject({ controlling: false, version: __CODE60_VERSION__ });
  expect((await allow()).status).toBe(400);
  expect((await f.operation("web-server-status")).value.internet).not.toHaveProperty("approval");
  phone.terminate();
  other.terminate();
});

it("isolates a temporary desktop link, revokes on helper loss and pairs again only with a new code", async () => {
  const origin = "https://desktop-test.trycloudflare.com";
  let port = 0;
  let lose!: () => void;
  let address = "http://wrong.example";
  const f = await fixture(async (p, email) => {
    expect(email).toBe("person@example.org");
    port = p;
    const exited = new Promise<void>((resolve) => {
      lose = resolve;
    });
    return {
      origin: Promise.resolve(address),
      exited,
      stop: async () => lose(),
    };
  });
  const start = () =>
    f.operation("internet-access", { enabled: true, email: "person@example.org" });
  const generate = () => f.operation("web-server-code", "internet");
  const stop = () => f.operation("internet-access", { enabled: false });
  const status = async () => (await f.operation("web-server-status")).value.internet;
  expect((await generate()).status).toBe(400);
  expect(
    (await f.operation("internet-access", { enabled: true, email: "*@example.org" })).status,
  ).toBe(400);
  expect((await start()).status).toBe(400);
  expect(await status()).toMatchObject({ state: "unavailable" });
  address = origin;
  expect((await start()).status).toBe(200);
  expect((await start()).status).toBe(400);
  expect(await status()).toMatchObject({ state: "listening", url: origin });
  expect((await f.raw(origin, "/api/connection")).value).toMatchObject({
    requirePairing: true,
    pairingMode: "internet",
  });
  expect(
    (await f.raw(origin, "/api/connection", { headers: { Host: "example.org" } })).status,
  ).toBe(403);
  expect(
    (await f.raw(origin, "/management/status", { headers: { "X-Code60-Management": "some" } }))
      .status,
  ).toBe(403);
  expect((await f.raw(origin, "/api/session", { headers: f.auth })).status).toBe(400);
  expect((await f.post(origin, "/api/connect", { version: __CODE60_VERSION__ })).status).toBe(403);
  expect((await f.post(origin, "/api/device", {})).status).toBe(404);
  const first = (await generate()).value.code;
  const code = (await generate()).value.code;
  expect(code).toMatch(/^[a-f0-9]{32}$/);
  const pair = (value: unknown) =>
    f.post(origin, "/api/pair", { version: __CODE60_VERSION__, code: value });
  expect((await pair(first)).status).toBe(400);
  expect(
    (
      await f.post(
        origin,
        "/api/pair",
        { version: __CODE60_VERSION__, code },
        {},
        { Origin: f.gateway.origin },
      )
    ).status,
  ).toBe(403);
  expect(await status()).toMatchObject({ keyAvailable: true });
  const paired = await pair(code);
  expect(await status()).toMatchObject({ keyAvailable: false });
  expect(paired.status).toBe(200);
  expect(paired.value.device).toBeUndefined();
  expect((await pair(code)).status).toBe(400);
  const token = String(paired.value.token);
  const fresh = (await generate()).value.code;
  const auth = {
    "X-Code60-Session": token,
    "X-Code60-Generation": String(paired.value.generation),
    "X-Code60-Client": crypto.randomUUID(),
  };
  const takeover = await f.post(origin, "/api/control", {}, auth);
  auth["X-Code60-Generation"] = String(takeover.value.generation);
  const open = (from: string) =>
    new WebSocket("ws://127.0.0.1:" + port + "/api/live", {
      origin: from,
      headers: { Host: new URL(origin).host },
    });
  const invalid = open(f.gateway.origin);
  await once(invalid, "error");
  for (const denied of [
    { id: 1, path: "/management/status" },
    { id: 2, path: "/api/device", body: {} },
    { id: 3, path: "/api/control", body: {} },
    { id: 4, path: "/api/connection", body: {} },
    { id: 5, path: "/api/session", token, generation: 1, clientId: "bad" },
  ]) {
    const restricted = open(origin);
    await once(restricted, "open");
    const refused = once(restricted, "close");
    restricted.send(JSON.stringify(denied));
    await refused;
  }
  const sock = open(origin);
  await once(sock, "open");
  const call = async (message: object) => {
    const response = once(sock, "message");
    sock.send(JSON.stringify(message));
    const [bytes, binary] = await response;
    expect(binary).toBe(false);
    return JSON.parse(String(bytes));
  };
  expect(await call({ id: 1, path: "/api/connection" })).toEqual([
    1,
    200,
    expect.objectContaining({ pairingMode: "internet" }),
  ]);
  expect(
    await call({ id: 2, path: "/api/pair", body: { code, version: __CODE60_VERSION__ } }),
  ).toEqual([2, 400, expect.any(Object)]);
  const [, pairedStatus, second] = await call({
    id: 3,
    path: "/api/pair",
    body: { code: fresh, version: __CODE60_VERSION__ },
  });
  expect(pairedStatus).toBe(200);
  expect(second.device).toBeUndefined();
  expect((await pair(fresh)).status).toBe(400);
  expect(
    await call({ id: 4, path: "/api/session", token: second.token, generation: second.generation }),
  ).toEqual([4, 200, expect.objectContaining({ controlling: false })]);
  sock.send(
    JSON.stringify({
      token,
      generation: takeover.value.generation,
      clientId: auth["X-Code60-Client"],
    }),
  );
  const [frame] = await once(sock, "message");
  expect(String(frame)).toContain("resync");
  const remote = (operation: string, value?: unknown) =>
    f.post(origin, "/api/operation", { operation, value, id: crypto.randomUUID() }, auth);
  expect((await remote("internet-access", { enabled: false })).status).toBe(400);
  expect((await remote("web-server-code", "internet")).status).toBe(400);
  expect(
    (await remote("internet-approval", { id: "11111111-1111-4111-8111-111111111111", allow: true }))
      .status,
  ).toBe(400);
  expect((await remote("web-server-status")).value.internet).toBeUndefined();
  const closed = once(sock, "close");
  lose();
  await closed;
  const local = await f.post(f.gateway.origin, "/api/control", {}, f.auth);
  f.auth["X-Code60-Generation"] = String(local.value.generation);
  await f.stream(f.gateway.origin, f.auth);
  await expect.poll(status).toMatchObject({ state: "unavailable" });
  expect((await start()).status).toBe(200);
  expect((await f.raw(origin, "/api/session", { headers: auth })).status).toBe(400);
  expect((await pair(code)).status).toBe(400);
  expect((await stop()).status).toBe(200);
  expect(await status()).toEqual({ state: "disabled" });
  expect((await f.operation("web-server-status")).value.enabled).toBe(false);
});
