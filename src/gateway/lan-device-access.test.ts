// Remembered Remote Access devices through the real gateway (SEC-1.4.22 to SEC-1.4.25).
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { lanDeviceForgottenMessage } from "../bridge/index.js";
import { verifyPrivatePath } from "../platform/index.js";
import { startGateway } from "./server.js";

// The version a page from this build sends; vitest.config.ts fills it in from package.json.
declare const __CODE60_VERSION__: string;

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
type Reply = { status: number; value: Record<string, unknown> };

const owned: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of owned.splice(0).reverse()) await close();
});
/** Holds a loopback port, as another program would, until the test ends. */
async function occupy(port: number) {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  owned.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
}
async function fixture() {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-lan-devices-access-")));
  const assets = join(directory, "assets");
  await mkdir(assets);
  await writeFile(join(assets, "index.html"), "<!doctype html><title>Bundled LAN</title>");
  const env = {
    ...process.env,
    HOME: directory,
    CODE60_DEV_CONTAINER: "0",
    XDG_STATE_HOME: join(directory, "state"),
    XDG_CONFIG_HOME: join(directory, "config"),
    XDG_DATA_HOME: join(directory, "data"),
    SHELL: "/bin/sh",
  };
  let address = "192.168.50.20";
  let target = 0;
  // No fixed port: the gateway reuses its last loopback port on restart (SEC-1.1.1).
  const options = {
    env,
    assets,
    roots: [directory],
    lanIntervalMs: 50,
    lanPublisher: {
      address: async () => address,
      publish: async (published: number) => {
        target = published;
        return address;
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
  const portFor = (origin: string) =>
    origin === gateway.origin ? new URL(origin).port : String(target);
  const raw = (
    origin: string,
    path: string,
    options: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ) =>
    new Promise<Reply>((resolve, reject) => {
      const request = httpRequest(
        `http://127.0.0.1:${portFor(origin)}${path}`,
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
  const post = (
    origin: string,
    path: string,
    value: unknown,
    headers: Record<string, string> = {},
  ) =>
    raw(origin, path, {
      method: "POST",
      body: JSON.stringify(value),
      headers: { "Content-Type": "application/json", Origin: origin, ...headers },
    });
  const authFor = (session: Record<string, unknown>) => ({
    "X-Code60-Session": String(session.token),
    "X-Code60-Generation": String(session.generation),
    "X-Code60-Client": crypto.randomUUID(),
  });
  let local: Record<string, string> = {};
  /** A localhost tab that controls Code60 with its event stream open, like the settings page. */
  const takeLocalControl = async () => {
    const session = (await post(gateway.origin, "/api/connect", { version: __CODE60_VERSION__ }))
      .value;
    local = authFor(session);
    const control = await post(gateway.origin, "/api/control", {}, local);
    local["X-Code60-Generation"] = String(control.value.generation);
    const events = await stream(gateway.origin, local);
    await expect.poll(events.text).toContain("resync");
  };
  const operation = (name: string, value?: unknown) =>
    post(
      gateway.origin,
      "/api/operation",
      { id: crypto.randomUUID(), operation: name, ...(value === undefined ? {} : { value }) },
      local,
    );
  /** Collects an event stream's text until it ends. */
  const stream = (origin: string, headers: Record<string, string>) =>
    new Promise<{ text: () => string; ended: Promise<void> }>((resolve, reject) => {
      let text = "";
      let ended!: () => void;
      const done = new Promise<void>((settle) => {
        ended = settle;
      });
      const request = httpRequest(
        `http://127.0.0.1:${portFor(origin)}/api/events`,
        { headers: { Host: new URL(origin).host, ...headers } },
        (response) => {
          response.on("data", (bytes) => {
            text += bytes;
          });
          response.on("end", ended);
          response.on("close", ended);
          owned.push(async () => {
            response.destroy();
            request.destroy();
          });
          resolve({ text: () => text, ended: done });
        },
      );
      request.once("error", reject);
      request.end();
    });
  await takeLocalControl();
  const enable = async () => {
    const enabled = await operation("web-server-enabled", { enabled: true });
    expect(enabled.value).toMatchObject({ state: "listening" });
    return String(enabled.value.url);
  };
  /** Pairs a LAN browser with a fresh code, as a phone does. */
  const pair = async (origin: string) => {
    const code = (await operation("web-server-code")).value.code;
    const paired = await post(
      origin,
      "/api/pair",
      { version: __CODE60_VERSION__, code },
      { "User-Agent": IPHONE },
    );
    expect(paired.status).toBe(200);
    return paired.value;
  };
  const resume = (origin: string, device: unknown) =>
    post(origin, "/api/device", { version: __CODE60_VERSION__, device });
  return {
    directory,
    raw,
    post,
    authFor,
    operation,
    stream,
    enable,
    pair,
    resume,
    takeLocalControl,
    get gateway() {
      return gateway;
    },
    set address(next: string) {
      address = next;
    },
    /** Stops and starts the backend; `between` runs while it is down. */
    async restart(between?: (port: number) => Promise<void>) {
      const port = Number(new URL(gateway.origin).port);
      await gateway.stop();
      await between?.(port);
      gateway = await startGateway(options);
    },
  };
}
/** Every file under a directory whose text contains the value. */
async function filesContaining(directory: string, value: string) {
  const found: string[] = [];
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    if ((await readFile(path)).includes(value)) found.push(path);
  }
  return found;
}

it("connects new tabs of a paired device without a code, only on its LAN origin", async () => {
  const f = await fixture();
  const origin = await f.enable();
  const paired = await f.pair(origin);
  const device = String(paired.device);
  expect(device).toMatch(/^[a-f0-9]{64}$/);

  // A new tab gets its own session from the device credential, without a code.
  const tab = await f.resume(origin, device);
  expect(tab.status).toBe(200);
  expect(tab.value.token).toMatch(/^[a-f0-9]{64}$/);
  expect(tab.value.token).not.toBe(paired.token);
  expect(tab.value.device).toBeUndefined();
  expect((await f.raw(origin, "/api/session", { headers: f.authFor(tab.value) })).status).toBe(200);

  // Neither the credential nor a LAN session works on localhost, and no local session on LAN.
  expect((await f.resume(f.gateway.origin, device)).status).toBe(404);
  expect(
    (await f.raw(f.gateway.origin, "/api/session", { headers: f.authFor(tab.value) })).status,
  ).toBe(400);
  const local = (await f.post(f.gateway.origin, "/api/connect", { version: __CODE60_VERSION__ }))
    .value;
  expect((await f.raw(origin, "/api/session", { headers: f.authFor(local) })).status).toBe(400);
  // Pairing on localhost never issues a device credential.
  expect(local.device).toBeUndefined();

  // The localhost page lists the device without its hash or credential; a LAN tab cannot.
  const listed = await f.operation("web-server-devices");
  expect(listed.value).toEqual({
    devices: [
      {
        id: expect.any(String),
        label: "Safari on iPhone",
        origin,
        pairedAt: expect.any(Number),
        lastSeenAt: expect.any(Number),
        sessions: 2,
      },
    ],
    error: null,
  });
  const remote = f.authFor(tab.value);
  const control = await f.post(origin, "/api/control", {}, remote);
  remote["X-Code60-Generation"] = String(control.value.generation);
  const events = await f.stream(origin, remote);
  await expect.poll(events.text).toContain("resync");
  for (const [operation, value] of [
    ["web-server-devices", undefined],
    ["web-server-forget", { all: true }],
  ] as const)
    expect(
      (
        await f.post(
          origin,
          "/api/operation",
          { id: crypto.randomUUID(), operation, ...(value ? { value } : {}) },
          remote,
        )
      ).value.error,
    ).toContain("localhost");

  // The credential is stored only as a hash in an owner-only file, and nowhere else.
  const file = join(f.directory, "state/code60/gateway/lan-devices.json");
  await expect(verifyPrivatePath(file, false)).resolves.toBeDefined();
  expect(await readFile(file, "utf8")).not.toContain(device);
  const snapshot = await (async () => {
    await f.takeLocalControl();
    return f.operation("snapshot");
  })();
  expect(snapshot.status).toBe(200);
  expect(JSON.stringify(snapshot.value)).not.toContain(device);
  expect(await filesContaining(f.directory, device)).toEqual([]);
});

it("keeps a paired device across a restart, a disable and a pairing policy change", async () => {
  const f = await fixture();
  const origin = await f.enable();
  const device = String((await f.pair(origin)).device);
  const before = (await f.resume(origin, device)).value;

  // Disabling ends LAN sessions; the device connects again once access is back on.
  expect((await f.operation("web-server-enabled", { enabled: false })).status).toBe(200);
  // Nothing listens on the LAN while access is off.
  await expect(f.resume(origin, device)).rejects.toThrow();
  expect(await f.enable()).toBe(origin);
  expect((await f.raw(origin, "/api/session", { headers: f.authFor(before) })).status).toBe(400);
  expect((await f.resume(origin, device)).status).toBe(200);

  // A restarted backend with no fixed port reuses its loopback port, so the LAN origin is the
  // same; it forgets every tab session but still knows the device.
  const localOrigin = f.gateway.origin;
  await f.restart();
  expect(f.gateway.origin).toBe(localOrigin);
  expect(new URL(f.gateway.origin).hostname).toBe("127.0.0.1");
  await f.takeLocalControl();
  expect((await f.resume(origin, device)).status).toBe(200);

  // Turning local pairing on ends every session but keeps paired devices (SEC-1.2.8).
  const management = JSON.parse(
    await readFile(join(f.directory, "state/code60/gateway/connection.json"), "utf8"),
  );
  const changed = await f.raw(f.gateway.origin, "/management/pairing", {
    method: "POST",
    headers: { "X-Code60-Management": management.token, "Content-Type": "application/json" },
    body: JSON.stringify({ requirePairing: true }),
  });
  expect(changed.status).toBe(200);
  expect((await f.resume(origin, device)).status).toBe(200);
});

it("ends a forgotten device's live tabs at once and refuses its credential", async () => {
  const f = await fixture();
  const origin = await f.enable();
  const paired = await f.pair(origin);
  const device = String(paired.device);
  const tab = (await f.resume(origin, device)).value;
  const other = String((await f.pair(origin)).device);
  const listed = (await f.operation("web-server-devices")).value.devices as {
    id: string;
    sessions: number;
  }[];
  // The first device has its pairing tab and one new tab; the second only its pairing tab.
  const first = listed.find((entry) => entry.sessions === 2);
  const second = listed.find((entry) => entry.sessions === 1);
  expect(listed).toHaveLength(2);

  const forgotten = await f.operation("web-server-forget", { id: String(first?.id) });
  expect(forgotten.status).toBe(200);
  expect((forgotten.value.devices as { id: string }[]).map((entry) => entry.id)).toEqual([
    second?.id,
  ]);
  // Both tabs of the forgotten device lost their sessions; the other device keeps working.
  for (const session of [paired, tab])
    expect((await f.raw(origin, "/api/session", { headers: f.authFor(session) })).status).toBe(400);
  const refused = await f.resume(origin, device);
  expect(refused.status).toBe(403);
  expect(refused.value.error).toBe(lanDeviceForgottenMessage);
  expect((await f.resume(origin, other)).status).toBe(200);

  expect((await f.operation("web-server-forget", { all: true })).value).toEqual({
    devices: [],
    error: null,
  });
  expect((await f.resume(origin, other)).status).toBe(403);
});

it("falls back to a new port when the last one is taken, which needs a new code", async () => {
  const f = await fixture();
  const origin = await f.enable();
  const device = String((await f.pair(origin)).device);
  const before = f.gateway.origin;
  await f.restart(occupy);
  expect(f.gateway.origin).not.toBe(before);
  expect(new URL(f.gateway.origin).hostname).toBe("127.0.0.1");
  const moved = `http://192.168.50.20:${new URL(f.gateway.origin).port}`;
  await f.takeLocalControl();
  expect((await f.operation("web-server-status")).value.url).toBe(moved);
  expect((await f.resume(moved, device)).status).toBe(403);
});

it("starts on an ephemeral loopback port when the last-port file is damaged", async () => {
  const f = await fixture();
  const path = join(f.directory, "state/code60/gateway/last-port.json");
  expect(JSON.parse(await readFile(path, "utf8")).port).toBe(
    Number(new URL(f.gateway.origin).port),
  );
  await f.restart(() => writeFile(path, "{not json"));
  expect(new URL(f.gateway.origin).hostname).toBe("127.0.0.1");
  expect(JSON.parse(await readFile(path, "utf8")).port).toBe(
    Number(new URL(f.gateway.origin).port),
  );
});

it("refuses a remembered device at a changed LAN address and rate-limits wrong credentials", async () => {
  const f = await fixture();
  const origin = await f.enable();
  const device = String((await f.pair(origin)).device);
  f.address = "192.168.50.21";
  const moved = origin.replace("192.168.50.20", "192.168.50.21");
  await expect.poll(async () => (await f.operation("web-server-status")).value.url).toBe(moved);
  expect((await f.resume(moved, device)).status).toBe(403);
  for (let attempt = 1; attempt < 10; attempt++)
    expect((await f.resume(moved, "0".repeat(64))).status).toBe(403);
  expect((await f.resume(moved, device)).status).toBe(429);
});
