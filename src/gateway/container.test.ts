import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readPrivateJson } from "../platform/index.js";
import { DEFAULT_CONTAINER_PORT, parseContainerConfig, runContainerCommand } from "./container.js";
import { pairingControl } from "./pairing.js";
import { managementRequest, startGateway } from "./server.js";

/** `/tmp` on POSIX keeps socket paths under the state root short; Windows has no `/tmp`. */
const SHORT_TEMPORARY_ROOT = process.platform === "win32" ? tmpdir() : "/tmp";

const operator = generateKeyPairSync("ed25519");
const operatorPublic = operator.publicKey
  .export({ type: "spki", format: "der" })
  .toString("base64");
const operatorInput = async function* () {
  yield operator.privateKey.export({ type: "pkcs8", format: "pem" });
};
const owned: { directory: string; gateway?: Awaited<ReturnType<typeof startGateway>> }[] = [];

afterEach(async () => {
  for (const item of owned.splice(0)) {
    if (item.gateway) await item.gateway.stop();
    await rm(item.directory, { recursive: true, force: true });
  }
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

async function containerFixture(
  container: {
    port: number;
    bindHost: "0.0.0.0" | "127.0.0.1";
    origin: string;
  },
  beta = false,
  maintenance?: () => string | undefined,
) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-container-gw-")));
  const assets = join(directory, "assets");
  await mkdir(assets);
  await writeFile(join(assets, "index.html"), "<!doctype html><title>Code60</title>");
  const env = {
    ...process.env,
    ...(beta
      ? {
          CODE60_SERVER: "1",
          CODE60_OPERATOR_PUBLIC_KEY: operatorPublic,
          CODE60_SERVER_NAME: "Test server",
        }
      : {}),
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
    ...(maintenance ? { maintenance } : {}),
    container,
  });
  owned.push({ directory, gateway });
  return { directory, gateway, env };
}

async function rawRequest(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; body: string; cookies: string[] }> {
  return await new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: "127.0.0.1", port, method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          cookies: res.headers["set-cookie"] ?? [],
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

describe("parseContainerConfig", () => {
  it("uses port 6060, bind 0.0.0.0, and matching loopback origin by default", () => {
    expect(parseContainerConfig({})).toEqual({
      container: {
        port: DEFAULT_CONTAINER_PORT,
        bindHost: "0.0.0.0",
        origin: "http://127.0.0.1:6060",
      },
    });
  });

  it("parses custom port, bind, origin, and workspace roots", () => {
    expect(
      parseContainerConfig({
        CODE60_PORT: "7060",
        CODE60_BIND: "127.0.0.1",
        CODE60_ORIGIN: "https://code60.example.test:8443",
        CODE60_WORKSPACE_ROOTS: "/workspaces:/extra",
      }),
    ).toEqual({
      container: {
        port: 7060,
        bindHost: "127.0.0.1",
        origin: "https://code60.example.test:8443",
      },
      roots: ["/workspaces", "/extra"],
    });
  });

  it("starts Server only with private publication, matching HTTPS and explicit storage", () => {
    const base = {
      CODE60_SERVER: "1",
      CODE60_OPERATOR_PUBLIC_KEY: operatorPublic,
      CODE60_ORIGIN: "https://server.example.test:8443",
      CODE60_WORKSPACE_ROOTS: "/workspaces",
      HOME: "/home/node",
    };
    expect(parseContainerConfig(base).container.origin).toBe(base.CODE60_ORIGIN);
    expect(() => parseContainerConfig({ ...base, CODE60_SERVER_NAME: "invalid\nname" })).toThrow(
      "SERVER_NAME",
    );
    expect(() => parseContainerConfig({ ...base, CODE60_OPERATOR_PUBLIC_KEY: "" })).toThrow(
      "OPERATOR_PUBLIC_KEY",
    );
    expect(
      parseContainerConfig({
        ...base,
        CODE60_SERVER_IP: "192.168.1.10",
        CODE60_HOST_PORT: "443",
        CODE60_ORIGIN: "https://server.test",
      }).container.origin,
    ).toBe("https://server.test");
    for (const CODE60_ORIGIN of [
      "",
      "https://127.0.0.1:8443",
      "http://server.test:8443",
      "https://localhost:8443",
      "https://x.localhost:8443",
      "https://*.test:8443",
      "https://server.test:444",
      "https://[::1]:8443",
    ]) {
      expect(() => parseContainerConfig({ ...base, CODE60_ORIGIN })).toThrow("CODE60_ORIGIN");
    }
    for (const CODE60_SERVER_IP of ["0.0.0.0", "203.0.113.4", "::ffff:10.1.1.1"]) {
      expect(() => parseContainerConfig({ ...base, CODE60_SERVER_IP })).toThrow("CODE60_SERVER_IP");
    }
    expect(() => parseContainerConfig({ ...base, CODE60_SERVER: "true" })).toThrow("CODE60_SERVER");
    expect(() => parseContainerConfig({ ...base, HOME: "" })).toThrow("HOME");
    expect(() => parseContainerConfig({ ...base, CODE60_WORKSPACE_ROOTS: "" })).toThrow(
      "WORKSPACE_ROOTS",
    );
  });

  it("rejects invalid ports, binds, origins, and workspace roots", () => {
    for (const bad of ["0", "65536", "-1", "abc", "06060"])
      expect(() => parseContainerConfig({ CODE60_PORT: bad })).toThrow("CODE60_PORT");
    for (const bad of ["::", "192.168.1.2", "localhost"])
      expect(() => parseContainerConfig({ CODE60_BIND: bad })).toThrow("CODE60_BIND");
    for (const bad of [
      "not-a-url",
      "ftp://127.0.0.1:6060",
      "http://127.0.0.1:6060/path",
      "http://127.0.0.1:6060?a=1",
      "http://127.0.0.1:6060#frag",
      "http://user:pass@127.0.0.1:6060",
      "http://127.0.0.1:6060/",
    ])
      expect(() => parseContainerConfig({ CODE60_ORIGIN: bad })).toThrow("CODE60_ORIGIN");
    for (const bad of ["relative/path", "/ok::/empty", "/bad\0root"])
      expect(() => parseContainerConfig({ CODE60_WORKSPACE_ROOTS: bad })).toThrow(
        "CODE60_WORKSPACE_ROOTS",
      );
  });
});

describe("container gateway server mode", () => {
  it("validates container options strictly and refuses mixing with development mode", async () => {
    await expect(
      startGateway({
        developmentAssets: "http://127.0.0.1:43161",
        container: { port: 6060, bindHost: "0.0.0.0", origin: "http://127.0.0.1:6060" },
      }),
    ).rejects.toThrow("cannot be combined");
    await expect(
      startGateway({
        container: { port: 0, bindHost: "0.0.0.0", origin: "http://127.0.0.1:6060" },
      }),
    ).rejects.toThrow("between 1 and 65535");
    await expect(
      startGateway({
        container: {
          port: 6060,
          bindHost: "192.168.1.5" as "0.0.0.0",
          origin: "http://127.0.0.1:6060",
        },
      }),
    ).rejects.toThrow("0.0.0.0 or 127.0.0.1");
    await expect(
      startGateway({
        container: { port: 6060, bindHost: "0.0.0.0", origin: "http://127.0.0.1:6060/bad" },
      }),
    ).rejects.toThrow("normalized http:// or https:// origin");
    await expect(
      startGateway({
        container: { port: 6060, bindHost: "0.0.0.0", origin: "invalid-origin" },
      }),
    ).rejects.toThrow("valid http:// or https:// origin");
  });

  it("enforces custom Host/Origin while keeping loopback management functional", async () => {
    const port = await freePort();
    const mappedPort = port === 65535 ? port - 1 : port + 1;
    const browserOrigin = `http://127.0.0.1:${mappedPort}`;
    const { directory, gateway, env } = await containerFixture({
      port,
      bindHost: "0.0.0.0",
      origin: browserOrigin,
    });

    expect(gateway.origin).toBe(browserOrigin);
    expect(gateway.requirePairing).toBe(false);
    expect(gateway.application.snapshot().database).toBe(
      join(directory, "data/code60/databases/default.sqlite"),
    );
    expect((await managementRequest(env, "status")).database).toEqual({ state: "ready" });

    // connection.json keeps the container's loopback management address
    const connection = (await readPrivateJson(
      join(directory, "state/code60/gateway/connection.json"),
      4096,
    )) as { origin: string; token: string };
    expect(connection.origin).toBe(`http://127.0.0.1:${port}`);

    // Requests with the exact configured browser Host/Origin succeed
    const ok = await rawRequest(port, "GET", "/api/connection", {
      Host: `127.0.0.1:${mappedPort}`,
    });
    expect(ok.status).toBe(200);

    // Requests using the unmapped internal port or hostile Origin fail with 403
    const wrongHost = await rawRequest(port, "GET", "/api/connection", {
      Host: `127.0.0.1:${port}`,
    });
    expect(wrongHost.status).toBe(403);

    const wrongOrigin = await rawRequest(
      port,
      "POST",
      "/api/connect",
      {
        Host: `127.0.0.1:${mappedPort}`,
        Origin: "https://evil.example",
        "Content-Type": "application/json",
      },
      JSON.stringify({ version: 1 }),
    );
    expect(wrongOrigin.status).toBe(403);

    // Path-traversal attempt using management header against non-management path is rejected
    const traversal = await rawRequest(port, "GET", "/management/../api/connection", {
      Host: `127.0.0.1:${port}`,
      "X-Code60-Management": connection.token,
    });
    expect(traversal.status).toBe(403);

    // Loopback management works and returns the configured browser origin
    const pairInfo = await managementRequest(env, "pair");
    expect(pairInfo.origin).toBe(browserOrigin);
    expect(pairInfo.requirePairing).toBe(false);

    await pairingControl(env, true);
    expect(gateway.requirePairing).toBe(true);
    const pairAfter = await managementRequest(env, "pair");
    expect(pairAfter.requirePairing).toBe(true);
    expect(typeof pairAfter.code).toBe("string");
  });

  it("forces pairing on and refuses disabling it for non-loopback container origins", async () => {
    const port = await freePort();
    const { gateway, env } = await containerFixture({
      port,
      bindHost: "0.0.0.0",
      origin: "https://code60.example.test",
    });

    expect(gateway.requirePairing).toBe(true);
    const headers = {
      Host: "code60.example.test",
      Origin: gateway.origin,
      "Content-Type": "application/json",
    };
    const policy = await rawRequest(port, "GET", "/api/connection", headers);
    expect(JSON.parse(policy.body)).toMatchObject({ requirePairing: true, pairingMode: "server" });
    const { code } = await managementRequest(env, "pair");
    expect(code).toMatch(/^[a-f0-9]{16}$/);
    const request = () =>
      rawRequest(
        port,
        "POST",
        "/api/pair",
        headers,
        JSON.stringify({ code, version: JSON.parse(policy.body).version }),
      );
    expect((await request()).status).toBe(200);
    expect((await request()).status).toBe(400);
    for (let i = 2; i < 10; i++) expect((await request()).status).toBe(400);
    expect((await request()).status).toBe(429);
    expect(
      (await rawRequest(port, "GET", "/", { Host: `${"a".repeat(32)}.localhost` })).status,
    ).toBe(403);
    await expect(pairingControl(env, false)).rejects.toThrow();
    expect(gateway.requirePairing).toBe(true);
  });
});

it("Server enforces enrollment, controller access, per-device logout and operator recovery on live streams", async () => {
  const port = await freePort();
  const origin = "https://beta.test:8443";
  let maintenance: string | undefined;
  const { env } = await containerFixture(
    { port, bindHost: "127.0.0.1", origin },
    true,
    () => maintenance,
  );
  const headers = {
    Host: new URL(origin).host,
    Origin: origin,
    "Content-Type": "application/json",
  };
  const get = (path: string, auth: Record<string, string> = {}) =>
    rawRequest(port, "GET", path, { ...headers, ...auth });
  const post = (path: string, data: unknown, auth: Record<string, string> = {}) =>
    rawRequest(port, "POST", path, { ...headers, ...auth }, JSON.stringify(data));
  const command = async (...args: string[]) => {
    const reply: string[] = [];
    expect(
      await runContainerCommand(args, {
        env,
        operatorInput: operatorInput(),
        stdout: { write: (text) => reply.push(text) },
      }),
    ).toBe(0);
    return JSON.parse(reply.join(""));
  };
  const { version, serverName } = JSON.parse((await get("/api/connection")).body);
  expect(serverName).toBe("Test server");
  expect((await command("inspect")).ready).toBe(true);
  const errors: string[] = [];
  expect(
    await runContainerCommand(["revoke", "bogus"], {
      env,
      operatorInput: operatorInput(),
      stderr: { write: (text) => errors.push(text) },
    }),
  ).toBe(1);
  expect(errors.join("")).toContain("operator key");
  expect((await post("/api/device", { version: "older" })).status).toBe(409);
  expect((await post("/api/connect", { version }, { "X-Forwarded-User": "owner" })).status).toBe(
    403,
  );
  expect((await post("/api/device", { version })).body).toBe("null");
  const pair = async (remember: boolean) => {
    const { code } = await command("pair");
    const reply = await post("/api/pair", { code, version, remember });
    expect(reply.status).toBe(200);
    expect((await post("/api/pair", { code, version, remember })).status).toBe(400);
    return { session: JSON.parse(reply.body), cookie: reply.cookies[0]?.split(";")[0] ?? "" };
  };
  const { session, cookie } = await pair(true);
  expect(cookie).toContain("__Host-code60-v1-8443=");
  const auth = (value: typeof session) => ({
    "X-Code60-Session": value.token,
    "X-Code60-Generation": String(value.generation),
    "X-Code60-Client": randomUUID(),
  });
  const current = auth(session);
  const resumed = JSON.parse((await post("/api/device", { version }, { Cookie: cookie })).body);
  expect(resumed.controlling).toBe(false);
  expect(resumed.server.deviceId).toBe(session.server.deviceId);
  expect((await get("/api/server-devices", auth(resumed))).status).toBe(400);
  const open = async (identity: Record<string, string>) => {
    const stream = httpRequest({
      hostname: "127.0.0.1",
      port,
      path: "/api/events",
      headers: { ...headers, ...identity },
    });
    const response = once(stream, "response");
    stream.end();
    const [res] = await response;
    expect(res.statusCode).toBe(200);
    await once(res, "data");
    res.resume();
    return { closed: once(res, "end") };
  };
  const first = await open(current);
  expect(
    (await post("/api/operation", { operation: "backend-stop", id: randomUUID() }, current)).body,
  ).toContain("operator console");
  const other = await pair(false);
  expect(other.cookie).toBe("");
  const taken = JSON.parse((await post("/api/control", {}, auth(other.session))).body);
  await first.closed;
  expect((await post("/api/interaction", {}, current)).status).toBe(400);
  const active = auth(taken);
  const second = await open(active);
  maintenance = "Draining";
  expect((await command("inspect")).ready).toBe(false);
  expect((await post("/api/server-revoke", { all: true }, active)).body).toContain("maintenance");
  expect(
    await runContainerCommand(["ready"], {
      env,
      operatorInput: operatorInput(),
      stdout: { write: () => {} },
    }),
  ).toBe(3);
  maintenance = undefined;
  expect((await command("ready")).ready).toBe(true);
  const devices = JSON.parse((await get("/api/server-devices", active)).body);
  expect(devices.devices).toHaveLength(2);
  expect(devices.controller).toBe(taken.server.deviceId);
  expect((await post("/api/server-revoke", { id: session.server.deviceId }, active)).status).toBe(
    200,
  );
  expect((await get("/api/session", current)).status).toBe(400);
  expect((await post("/api/device", { version }, { Cookie: cookie })).body).toBe("null");
  expect((await post("/api/sign-out", {}, active)).status).toBe(200);
  await second.closed;
  expect((await command("devices")).devices).toEqual([]);
  const recovered = await pair(true);
  const last = await open(auth(recovered.session));
  expect((await command("revoke", "--all")).devices).toEqual([]);
  await last.closed;
  expect((await get("/api/session", auth(recovered.session))).status).toBe(400);
  const again = await pair(false);
  expect(again.session.controlling).toBe(true);
  const owner = auth(again.session);
  const stream = await open(owner);
  expect((await post("/api/server-revoke", { all: true }, owner)).cookies.join("")).toContain(
    "Max-Age=0",
  );
  await stream.closed;
});

describe("runContainerCommand", () => {
  it("prints help and rejects invalid subcommands or wrong Node major", async () => {
    const out: string[] = [];
    const err: string[] = [];
    expect(
      await runContainerCommand(["--help"], {
        stdout: { write: (s) => out.push(s) },
        stderr: { write: (s) => err.push(s) },
      }),
    ).toBe(0);
    expect(out.join("")).toContain("CODE60_PORT");

    expect(
      await runContainerCommand(["serve", "extra"], {
        stderr: { write: (s) => err.push(s) },
      }),
    ).toBe(1);
    expect(
      await runContainerCommand(["unknown"], {
        stderr: { write: (s) => err.push(s) },
      }),
    ).toBe(1);
    expect(
      await runContainerCommand(["serve"], {
        nodeMajor: 22,
        stderr: { write: (s) => err.push(s) },
      }),
    ).toBe(1);
    expect(err.join("")).toContain("Node 24");
  });

  it.skipIf(process.platform === "win32")(
    "checks Server mounts before startup and keeps proofs out of logs",
    async () => {
      const directory = await realpath(await mkdtemp(join(SHORT_TEMPORARY_ROOT, "c60-server-")));
      owned.push({ directory });
      const assets = join(directory, "assets");
      const projects = join(directory, "projects");
      await mkdir(assets);
      await writeFile(join(assets, "index.html"), "<title>Code60</title>");
      const env = {
        HOME: directory,
        PATH: "/usr/bin:/bin",
        SHELL: "/bin/sh",
        XDG_DATA_HOME: join(directory, "d"),
        XDG_STATE_HOME: join(directory, "s"),
        XDG_CONFIG_HOME: join(directory, "c"),
        CODE60_PORT: String(await freePort()),
        CODE60_BIND: "127.0.0.1",
        CODE60_SERVER: "1",
        CODE60_OPERATOR_PUBLIC_KEY: operatorPublic,
        CODE60_ORIGIN: "https://server.test:8443",
        CODE60_WORKSPACE_ROOTS: projects,
      };
      const output: string[] = [];
      const stream = { write: (text: string) => output.push(text) };
      expect(await runContainerCommand(["serve"], { env, stderr: stream })).toBe(1);
      expect(output.join("")).toContain("writable persistent volume");
      await mkdir(projects);
      let stop: (() => void) | undefined;
      const running = runContainerCommand(["serve"], {
        env,
        stdout: stream,
        stderr: stream,
        onTerminationRequest: (listener) => {
          stop = listener;
        },
        start: (options) => startGateway({ ...options, assets }),
      });
      try {
        await vi.waitFor(() =>
          expect(output.join("")).toContain("Run code60-gateway pair privately"),
        );
        expect(output.join("")).not.toContain("Pairing code (");
        await expect(managementRequest(env, "pair")).rejects.toThrow();
        const reply: string[] = [];
        expect(
          await runContainerCommand(["pair"], {
            env,
            operatorInput: operatorInput(),
            stdout: { write: (text) => reply.push(text) },
          }),
        ).toBe(0);
        const proof = JSON.parse(reply.join(""));
        expect(proof.code).toMatch(/^[a-f0-9]{16}$/);
        expect(proof.origin).toBe(env.CODE60_ORIGIN);
      } finally {
        stop?.();
        expect(await running).toBe(0);
      }
    },
  );

  it("handles health and pair subcommands cleanly", async () => {
    const out: string[] = [];
    const err: string[] = [];
    expect(
      await runContainerCommand(["health"], {
        request: vi.fn().mockResolvedValue({ pid: 42, version: 1 }),
        stderr: { write: (s) => err.push(s) },
      }),
    ).toBe(0);
    expect(
      await runContainerCommand(["health"], {
        request: vi.fn().mockResolvedValue({ bad: true }),
        stderr: { write: (s) => err.push(s) },
      }),
    ).toBe(1);
    expect(
      await runContainerCommand(["health"], {
        request: vi.fn().mockRejectedValue(new Error("down")),
        stderr: { write: (s) => err.push(s) },
      }),
    ).toBe(1);

    expect(
      await runContainerCommand(["pair"], {
        request: vi.fn().mockResolvedValue({
          origin: "http://127.0.0.1:6060",
          requirePairing: true,
          code: "123456",
        }),
        stdout: { write: (s) => out.push(s) },
      }),
    ).toBe(0);
    expect(out.join("")).toContain("Open http://127.0.0.1:6060");
    expect(out.join("")).toContain("123456");

    out.length = 0;
    expect(
      await runContainerCommand(["pair"], {
        request: vi.fn().mockResolvedValue({
          origin: "http://127.0.0.1:6060",
          requirePairing: false,
        }),
        stdout: { write: (s) => out.push(s) },
      }),
    ).toBe(0);
    expect(out.join("")).toContain("Pairing is off");

    expect(
      await runContainerCommand(["pair"], {
        request: vi.fn().mockResolvedValue({}),
        stderr: { write: (s) => err.push(s) },
      }),
    ).toBe(1);
    expect(
      await runContainerCommand(["pair"], {
        request: vi.fn().mockRejectedValue(new Error("offline")),
        stderr: { write: (s) => err.push(s) },
      }),
    ).toBe(1);
  });

  it("starts gateway in serve mode, prints pairing code when required, and stops cleanly on SIGTERM", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const handlers = new Map<string, () => void>();
    const stop = vi.fn().mockResolvedValue(undefined);
    const start = vi.fn().mockResolvedValue({
      origin: "http://127.0.0.1:6060",
      requirePairing: true,
      proof: () => "654321",
      stop,
    });

    const running = runContainerCommand(["serve"], {
      env: { CODE60_PORT: "6060", CODE60_WORKSPACE_ROOTS: "/workspaces" },
      stdout: { write: (s) => out.push(s) },
      stderr: { write: (s) => err.push(s) },
      onTerminationRequest: (listener) => {
        for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) handlers.set(signal, listener);
      },
      start: start as unknown as typeof startGateway,
    });

    await vi.waitFor(() => expect(handlers.has("SIGTERM")).toBe(true));
    expect(start).toHaveBeenCalledWith({
      env: { CODE60_PORT: "6060", CODE60_WORKSPACE_ROOTS: "/workspaces" },
      container: { port: 6060, bindHost: "0.0.0.0", origin: "http://127.0.0.1:6060" },
      roots: ["/workspaces"],
    });
    expect(out.join("")).toContain("Open http://127.0.0.1:6060");
    expect(out.join("")).toContain("654321");

    handlers.get("SIGTERM")?.();
    handlers.get("SIGINT")?.();
    expect(await running).toBe(0);
    expect(stop).toHaveBeenCalledOnce();
  });

  it("returns 1 on config error, startup failure, or shutdown cleanup failure", async () => {
    const err: string[] = [];
    expect(
      await runContainerCommand(["serve"], {
        env: { CODE60_PORT: "bad" },
        stderr: { write: (s) => err.push(s) },
      }),
    ).toBe(1);
    expect(
      await runContainerCommand(["serve"], {
        env: {},
        stderr: { write: (s) => err.push(s) },
        start: vi
          .fn()
          .mockRejectedValue(
            new Error("Service is already running token=secret123456"),
          ) as unknown as typeof startGateway,
      }),
    ).toBe(1);
    expect(err.join("")).toContain("Service is already running");
    expect(err.join("")).toContain("[REDACTED]");
    expect(err.join("")).not.toContain("secret123456");

    // Real SIGHUP shutdown releases gateway ownership so a replacement gateway starts cleanly.
    const sighupDir = await realpath(await mkdtemp(join(SHORT_TEMPORARY_ROOT, "c60-hup-")));
    owned.push({ directory: sighupDir });
    const sighupAssets = join(sighupDir, "assets");
    await mkdir(sighupAssets);
    await writeFile(join(sighupAssets, "index.html"), "<!doctype html><title>Code60</title>");
    const sighupPort = await freePort();
    const sighupEnv = {
      ...process.env,
      HOME: sighupDir,
      SHELL: "/bin/sh",
      XDG_DATA_HOME: join(sighupDir, "d"),
      XDG_STATE_HOME: join(sighupDir, "s"),
      XDG_CONFIG_HOME: join(sighupDir, "c"),
      CODE60_PORT: String(sighupPort),
      CODE60_BIND: "127.0.0.1",
      CODE60_ORIGIN: `http://127.0.0.1:${sighupPort}`,
      // The container lists its roots as colon-separated POSIX paths, which no Windows path is.
      // Without the list the only root is the home directory: the same folder.
      ...(process.platform === "win32" ? {} : { CODE60_WORKSPACE_ROOTS: sighupDir }),
    };
    const sighupHandlers = new Map<string, () => void>();
    const sighupOut: string[] = [];
    const sighupRun = runContainerCommand(["serve"], {
      env: sighupEnv,
      stdout: { write: (s) => sighupOut.push(s) },
      stderr: { write: (s) => err.push(s) },
      onTerminationRequest: (listener) => {
        for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) sighupHandlers.set(signal, listener);
      },
      start: (opts) => startGateway({ ...opts, assets: sighupAssets }),
    });
    await vi.waitFor(() => expect(sighupOut.join("")).toContain("Open http://127.0.0.1:"));
    expect(sighupHandlers.has("SIGHUP")).toBe(true);
    sighupHandlers.get("SIGHUP")?.();
    expect(await sighupRun).toBe(0);

    // Replacement gateway must acquire ownership cleanly against the exact same state directory.
    const replacement = await startGateway({
      env: sighupEnv,
      assets: sighupAssets,
      roots: [sighupDir],
      container: {
        port: sighupPort,
        bindHost: "127.0.0.1",
        origin: `http://127.0.0.1:${sighupPort}`,
      },
    });
    owned.push({ directory: sighupDir, gateway: replacement });
    expect((await managementRequest(sighupEnv, "status")).database).toEqual({ state: "ready" });
    await replacement.stop();
    owned.pop();

    // SIGHUP arriving before async startup finishes must still stop the gateway and exit 0.
    const earlyHandlers = new Map<string, () => void>();
    const earlyRun = runContainerCommand(["serve"], {
      env: sighupEnv,
      stdout: { write: () => {} },
      stderr: { write: (s) => err.push(s) },
      onTerminationRequest: (listener) => {
        for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) earlyHandlers.set(signal, listener);
      },
      start: async (opts) => {
        earlyHandlers.get("SIGHUP")?.();
        return await startGateway({ ...opts, assets: sighupAssets });
      },
    });
    expect(await earlyRun).toBe(0);
    const afterEarly = await startGateway({
      env: sighupEnv,
      assets: sighupAssets,
      roots: [sighupDir],
      container: {
        port: sighupPort,
        bindHost: "127.0.0.1",
        origin: `http://127.0.0.1:${sighupPort}`,
      },
    });
    expect((await managementRequest(sighupEnv, "status")).database).toEqual({ state: "ready" });
    await afterEarly.stop();

    const handlers = new Map<string, () => void>();
    const running = runContainerCommand(["serve"], {
      env: {},
      stdout: { write: () => {} },
      stderr: { write: (s) => err.push(s) },
      onTerminationRequest: (listener) => {
        for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) handlers.set(signal, listener);
      },
      start: vi.fn().mockResolvedValue({
        origin: "http://127.0.0.1:6060",
        requirePairing: false,
        proof: () => "",
        stop: vi.fn().mockRejectedValue(new Error("cleanup failed")),
      }) as unknown as typeof startGateway,
    });
    await vi.waitFor(() => expect(handlers.has("SIGINT")).toBe(true));
    handlers.get("SIGINT")?.();
    expect(await running).toBe(1);
    expect(err.join("")).toContain("Backend cleanup could not finish");
  });
});
