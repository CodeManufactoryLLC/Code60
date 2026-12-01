import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseProcNetTcp } from "../platform/index.js";
import { ContainerPreview, PREVIEW_LIMITS, type PreviewListener } from "./preview.js";

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const HEADER =
  "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt uid timeout inode\n";
const row = (local: string, state: string, inode: string) =>
  `   0: ${local} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0000000000000000 100 0 0 10 0\n`;

describe("parseProcNetTcp", () => {
  it("keeps only LISTEN sockets reachable through IPv4 loopback", () => {
    const text =
      HEADER +
      row("0100007F:0BB8", "0A", "11") + // 127.0.0.1:3000 listening
      row("00000000:1F90", "0A", "12") + // 0.0.0.0:8080 listening
      row("0100007F:1388", "01", "13") + // established, not listening
      row("0A00020F:1771", "0A", "14") + // container LAN address only
      row("0100007F:0BB8", "0A", "15"); // duplicate port
    expect(parseProcNetTcp(text, 4)).toEqual([
      { port: 3000, host: "127.0.0.1" },
      { port: 8080, host: "127.0.0.1" },
    ]);
  });
  it("maps IPv6 wildcard and v4-mapped listeners to 127.0.0.1 and ::1 listeners to ::1", () => {
    const text =
      HEADER +
      row("00000000000000000000000000000000:0BB9", "0A", "21") +
      row("0000000000000000FFFF00000100007F:0BBA", "0A", "22") +
      row("00000000000000000000000001000000:0BBB", "0A", "23");
    expect(parseProcNetTcp(text, 6)).toEqual([
      { port: 3001, host: "127.0.0.1" },
      { port: 3002, host: "127.0.0.1" },
      { port: 3003, host: "::1" },
    ]);
    expect(
      parseProcNetTcp(HEADER + row("00000000000000000000000002000000:0BBC", "0A", "24"), 6),
    ).toEqual([]);
  });
  it("excludes sockets owned by the gateway process", () => {
    const text = HEADER + row("0100007F:0BB8", "0A", "11") + row("0100007F:0BB9", "0A", "99");
    expect(parseProcNetTcp(text, 4, new Set(["99"]))).toEqual([{ port: 3000, host: "127.0.0.1" }]);
  });
});

describe("default port scan", () => {
  it("never offers sockets held by the gateway process itself (SEC-1.5.3)", async () => {
    const own = createServer();
    own.listen(0, "127.0.0.1");
    await once(own, "listening");
    closers.push(() => new Promise<void>((done) => own.close(() => done())));
    const address = own.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const preview = new ContainerPreview({
      appOrigin: "http://127.0.0.1:6060",
      gatewayPort: 6060,
    });
    const entries = await preview.list();
    expect(Array.isArray(entries)).toBe(true);
    expect(entries.map(({ port }) => port)).not.toContain(address.port);
  });
});

interface Upstream {
  server: Server;
  port: number;
  seen: IncomingMessage[];
  upgrades: { headers: IncomingMessage["headers"]; url: string | undefined }[];
}
async function upstream(
  handler?: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<Upstream> {
  const seen: IncomingMessage[] = [];
  const upgrades: Upstream["upgrades"] = [];
  const sockets = new Set<Duplex>();
  const server = createServer((request, response) => {
    seen.push(request);
    response.setHeader("Content-Type", "text/plain; charset=utf-8");
    if (handler) return handler(request, response);
    response.setHeader("Set-Cookie", "app=1");
    response.setHeader("X-App", "yes");
    response.setHeader("Content-Security-Policy", "default-src 'self'");
    response.end(`hello ${request.method} ${request.url}`);
  });
  server.on("upgrade", (request, socket) => {
    sockets.add(socket);
    upgrades.push({ headers: request.headers, url: request.url });
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nwelcome",
    );
    socket.on("data", (chunk) => socket.write(Buffer.from(`echo:${chunk.toString()}`)));
    socket.on("error", () => {});
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  closers.push(() => {
    for (const socket of sockets) socket.destroy();
    server.closeAllConnections();
    return new Promise<void>((done) => server.close(() => done()));
  });
  return { server, port: address.port, seen, upgrades };
}

interface Harness {
  preview: ContainerPreview;
  listening: PreviewListener[];
  clock: { now: number };
  gateway: Server;
  gatewayPort: number;
}
async function harness(
  ports: PreviewListener[],
  options: { appOrigin?: string; gatewayPort?: number } = {},
): Promise<Harness> {
  const listening = [...ports];
  const clock = { now: 1_000_000 };
  const gateway = createServer();
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  const address = gateway.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const gatewayPort = options.gatewayPort ?? address.port;
  const preview = new ContainerPreview({
    appOrigin: options.appOrigin ?? `http://127.0.0.1:${gatewayPort}`,
    gatewayPort,
    listeningPorts: async () => listening,
    now: () => clock.now,
  });
  gateway.on("request", (request, response) => preview.handle(request, response));
  gateway.on("upgrade", (request, socket, head) => {
    if (preview.owns(request.headers.host)) preview.upgrade(request, socket, head);
    else socket.destroy();
  });
  closers.push(() => {
    preview.close();
    gateway.closeAllConnections();
    return new Promise<void>((done) => gateway.close(() => done()));
  });
  return { preview, listening, clock, gateway, gatewayPort: address.port };
}

interface Reply {
  status: number;
  headers: IncomingMessage["headers"];
  body: string;
}
function send(
  h: Harness,
  host: string,
  path: string,
  headers: Record<string, string> = {},
  method = "GET",
  body?: string,
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: h.gatewayPort,
        method,
        path,
        headers: { host, ...headers },
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}
const hostFor = (h: Harness, port: number) => `${port}.localhost:${h.gatewayPort}`;

describe("ContainerPreview listing", () => {
  it("lists only eligible listening ports with their addresses", async () => {
    const app = await upstream();
    const h = await harness([app.port, 80, 70000, 0]);
    expect(await h.preview.list()).toEqual([
      { port: app.port, url: `http://${app.port}.localhost:${h.gatewayPort}/` },
    ]);
    h.listening.push(h.gatewayPort);
    expect((await h.preview.list()).map(({ port }) => port)).toEqual([app.port]);
  });

  it("builds addresses for a remapped host port and a portless origin", async () => {
    const app = await upstream();
    const remapped = await harness([app.port], {
      appOrigin: "http://127.0.0.1:8080",
      gatewayPort: 6060,
    });
    expect(await remapped.preview.list()).toEqual([
      { port: app.port, url: `http://${app.port}.localhost:8080/` },
    ]);
    expect(remapped.preview.owns(`${app.port}.localhost:8080`)).toBe(true);
    expect(remapped.preview.owns(`${app.port}.localhost:6060`)).toBe(false);
    const bare = await harness([app.port], { appOrigin: "http://localhost", gatewayPort: 6060 });
    expect((await bare.preview.list())[0]?.url).toBe(`http://${app.port}.localhost/`);
    expect(bare.preview.owns(`${app.port}.localhost`)).toBe(true);
  });

  it("is disabled for non-loopback and non-http origins (SEC-1.5.1)", async () => {
    const app = await upstream();
    for (const appOrigin of [
      "http://192.168.1.5:6060",
      "https://example.test",
      "https://127.0.0.1:6060",
    ]) {
      const h = await harness([app.port], { appOrigin, gatewayPort: 6060 });
      expect(h.preview.enabled).toBe(false);
      expect(h.preview.owns("3000.localhost:6060")).toBe(false);
      expect(await h.preview.list()).toEqual([]);
    }
  });
});

describe("ContainerPreview request handling", () => {
  it("serves a direct visit without any credential (SEC-1.5.6)", async () => {
    const app = await upstream();
    const h = await harness([app.port]);
    const page = await send(h, hostFor(h, app.port), "/hello?x=1");
    expect(page).toMatchObject({ status: 200, body: "hello GET /hello?x=1" });
    expect(page.headers["set-cookie"]).toEqual(["app=1"]);
    expect(app.seen).toHaveLength(1);
  });

  it("rejects hosts that are not exact preview origins before any routing (SEC-1.5.5, SEC-1.5.8)", async () => {
    const app = await upstream();
    const h = await harness([app.port]);
    for (const host of [
      `127.0.0.1:${h.gatewayPort}`,
      `localhost:${h.gatewayPort}`,
      `${app.port}.localhost`,
      `${app.port}.localhost:1`,
      `${app.port}.evil.test:${h.gatewayPort}`,
      `x${app.port}.localhost:${h.gatewayPort}`,
      `80.localhost:${h.gatewayPort}`,
      `${h.gatewayPort}.localhost:${h.gatewayPort}`,
    ]) {
      expect((await send(h, host, "/")).status, host).toBe(403);
    }
    expect(h.preview.owns(`${app.port}.localhost:${h.gatewayPort}`)).toBe(true);
    expect(h.preview.owns(`127.0.0.1:${h.gatewayPort}`)).toBe(false);
    expect(h.preview.owns(undefined)).toBe(false);
    expect(app.seen).toHaveLength(0);
  });

  it("forwards management and API paths to the app, never to Code60 (SEC-1.5.8)", async () => {
    const app = await upstream();
    const h = await harness([app.port]);
    for (const path of ["/management/status", "/api/connection"]) {
      const reply = await send(h, hostFor(h, app.port), path);
      expect(reply.body).toBe(`hello GET ${path}`);
    }
  });

  it("rejects non-origin-form request targets", async () => {
    const app = await upstream();
    const h = await harness([app.port]);
    expect((await send(h, hostFor(h, app.port), "http://evil.test/")).status).toBe(400);
  });

  it("strips Code60 headers but forwards the app's own cookies and authorization", async () => {
    const app = await upstream();
    const h = await harness([app.port]);
    await send(h, hostFor(h, app.port), "/", {
      cookie: "a=1; b=2",
      "x-code60-session": "token",
      "x-code60-generation": "1",
      "x-code60-client": "c",
      authorization: "Bearer app-token",
    });
    const forwarded = app.seen[0]?.headers;
    expect(forwarded?.cookie).toBe("a=1; b=2");
    expect(forwarded?.["x-code60-session"]).toBeUndefined();
    expect(forwarded?.["x-code60-generation"]).toBeUndefined();
    expect(forwarded?.["x-code60-client"]).toBeUndefined();
    expect(forwarded?.authorization).toBe("Bearer app-token");
    expect(forwarded?.host).toBe(hostFor(h, app.port));
  });

  it("treats hostile header names as data, never as object properties", async () => {
    let received: readonly string[] = [];
    const app = await upstream((request, response) => {
      received = request.rawHeaders.map((item) => item.toLowerCase());
      response.setHeader("Content-Type", "text/plain");
      response.writeHead(200, ["__proto__", "polluted", "constructor", "x"]);
      response.end("ok");
    });
    const h = await harness([app.port]);
    const raw = await new Promise<string>((resolve, reject) => {
      const socket = connect({ host: "127.0.0.1", port: h.gatewayPort });
      let data = "";
      socket.on("data", (chunk) => {
        data += chunk.toString();
      });
      socket.on("close", () => resolve(data));
      socket.on("error", reject);
      socket.write(
        `GET / HTTP/1.1\r\nHost: ${hostFor(h, app.port)}\r\n__proto__: polluted\r\nconstructor: x\r\nConnection: close\r\n\r\n`,
      );
    });
    expect(raw).toMatch(/^HTTP\/1\.1 200 /);
    expect(raw).toContain("ok");
    expect(received).not.toContain("__proto__");
    expect(received).not.toContain("constructor");
    expect(received).toContain("host");
    expect(raw.toLowerCase()).not.toContain("__proto__");
    expect(raw.toLowerCase()).not.toContain("constructor");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
  });

  it("adds nosniff and frame-ancestors without discarding app policy (SEC-1.5.9, SEC-1.5.10)", async () => {
    const app = await upstream();
    const h = await harness([app.port]);
    const reply = await send(h, hostFor(h, app.port), "/");
    expect(reply.headers["x-content-type-options"]).toBe("nosniff");
    expect(reply.headers["content-security-policy"]).toBe(
      "default-src 'self', frame-ancestors 'self'",
    );
    expect(reply.headers["x-app"]).toBe("yes");
  });

  it("proxies request bodies and statuses", async () => {
    const app = await upstream((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        response.statusCode = 201;
        response.end(`got ${Buffer.concat(chunks).toString()}`);
      });
    });
    const h = await harness([app.port]);
    const reply = await send(h, hostFor(h, app.port), "/", {}, "POST", "payload");
    expect(reply).toMatchObject({ status: 201, body: "got payload" });
  });

  it("reaches IPv6-only loopback servers such as a default Vite dev server", async () => {
    const server = createServer((request, response) => {
      response.setHeader("Content-Type", "text/plain; charset=utf-8");
      response.end(`v6 ${request.url}`);
    });
    server.listen(0, "::1");
    try {
      await once(server, "listening");
    } catch {
      return; // IPv6 loopback is unavailable on this machine.
    }
    closers.push(
      () =>
        new Promise<void>((done) => {
          server.closeAllConnections();
          server.close(() => done());
        }),
    );
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const h = await harness([{ port: address.port, host: "::1" }]);
    expect((await h.preview.list()).map(({ port }) => port)).toEqual([address.port]);
    const reply = await send(h, hostFor(h, address.port), "/ok");
    expect(reply).toMatchObject({ status: 200, body: "v6 /ok" });
  });

  it("answers 502 when the target stops listening or refuses connections", async () => {
    const app = await upstream();
    const h = await harness([app.port]);
    expect((await send(h, hostFor(h, app.port), "/")).status).toBe(200);
    h.clock.now += PREVIEW_LIMITS.listingMs + 1;
    h.listening.length = 0;
    expect((await send(h, hostFor(h, app.port), "/")).status).toBe(502);
    h.listening.push(app.port);
    h.clock.now += PREVIEW_LIMITS.listingMs + 1;
    app.server.closeAllConnections();
    await new Promise<void>((done) => app.server.close(() => done()));
    expect((await send(h, hostFor(h, app.port), "/")).status).toBe(502);
  });

  it("answers page navigations with a readable page and everything else with JSON", async () => {
    const app = await upstream();
    const h = await harness([]);
    const host = hostFor(h, app.port);
    const page = await send(h, host, "/", { accept: "text/html,application/xhtml+xml" });
    expect(page.status).toBe(502);
    expect(page.headers["content-type"]).toContain("text/html");
    expect(page.body).toContain(`Nothing is listening on port ${app.port}`);
    expect(page.body).not.toContain('"error"');
    expect(page.headers["content-security-policy"]).toContain("default-src 'none'");
    const data = await send(h, host, "/data", { accept: "application/json" });
    expect(data.status).toBe(502);
    expect(data.headers["content-type"]).toContain("application/json");
    expect(JSON.parse(data.body).error).toContain("Nothing is listening");
  });
});

describe("ContainerPreview limits and shutdown", () => {
  it("bounds concurrent connections per port (SEC-1.5.11)", async () => {
    const waiting: ServerResponse[] = [];
    const app = await upstream((_request, response) => {
      waiting.push(response);
    });
    const h = await harness([app.port]);
    const pending = Array.from({ length: PREVIEW_LIMITS.perPort }, () =>
      send(h, hostFor(h, app.port), "/slow"),
    );
    await waitFor(() => waiting.length === PREVIEW_LIMITS.perPort);
    expect((await send(h, hostFor(h, app.port), "/more")).status).toBe(503);
    for (const response of waiting) response.end("done");
    expect((await Promise.all(pending)).every((reply) => reply.status === 200)).toBe(true);
    // Capacity is released once the connections complete.
    waiting.length = 0;
    const next = send(h, hostFor(h, app.port), "/again");
    await waitFor(() => waiting.length === 1);
    waiting[0]?.end("ok");
    expect((await next).status).toBe(200);
  });

  it("close stops serving, drops open connections and disables the preview (SEC-1.5.12)", async () => {
    const waiting: ServerResponse[] = [];
    const app = await upstream((_request, response) => {
      waiting.push(response);
    });
    const h = await harness([app.port]);
    const inFlight = send(h, hostFor(h, app.port), "/slow").catch((error: Error) => error);
    await waitFor(() => waiting.length === 1);
    h.preview.close();
    expect(await inFlight).toBeInstanceOf(Error);
    expect(h.preview.enabled).toBe(false);
    expect(h.preview.owns(hostFor(h, app.port))).toBe(false);
    expect(await h.preview.list()).toEqual([]);
    expect((await send(h, hostFor(h, app.port), "/")).status).toBe(403);
  });
});

/** Loopback proxy round trips settle well within this budget. */
const LOOPBACK_CONDITION_WAIT_MS = 3_000;

async function waitFor(condition: () => boolean): Promise<void> {
  await vi.waitFor(
    () => {
      if (!condition()) throw new Error("Timed out waiting for condition.");
    },
    { timeout: LOOPBACK_CONDITION_WAIT_MS, interval: 10 },
  );
}

function webSocket(
  h: Harness,
  port: number,
  headers: Record<string, string>,
  path = "/socket",
): Promise<{ status: number; socket: Socket; buffer: () => string }> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port: h.gatewayPort });
    let data = "";
    const all: Record<string, string> = {
      Upgrade: "websocket",
      Connection: "Upgrade",
      "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
      "Sec-WebSocket-Version": "13",
      ...headers,
    };
    const lines = [
      `GET ${path} HTTP/1.1`,
      `Host: ${hostFor(h, port)}`,
      ...Object.entries(all).map(([name, value]) => `${name}: ${value}`),
    ];
    let settled = false;
    socket.on("error", reject);
    // Resolve as soon as the response status line arrives; later data stays in the buffer.
    socket.on("data", (chunk) => {
      data += chunk.toString();
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(data)?.[1] ?? 0);
      if (status && !settled) {
        settled = true;
        resolve({ status, socket, buffer: () => data });
      }
    });
    socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    closers.push(() => {
      socket.destroy();
    });
  });
}

describe("ContainerPreview WebSocket upgrades", () => {
  it("tunnels a same-origin upgrade without credentials and strips Code60 headers (SEC-1.5.5)", async () => {
    const app = await upstream();
    const h = await harness([app.port]);
    const result = await webSocket(h, app.port, {
      Origin: `http://${hostFor(h, app.port)}`,
      Cookie: "keep=1",
      "X-Code60-Session": "secret",
    });
    expect(result.status).toBe(101);
    await waitFor(() => result.buffer().includes("welcome"));
    result.socket.write("ping");
    await waitFor(() => result.buffer().includes("echo:ping"));
    expect(app.upgrades[0]?.url).toBe("/socket");
    expect(app.upgrades[0]?.headers.cookie).toBe("keep=1");
    expect(app.upgrades[0]?.headers["x-code60-session"]).toBeUndefined();
    expect(app.upgrades[0]?.headers.origin).toBe(`http://${hostFor(h, app.port)}`);
  });

  it("rejects a foreign or missing Origin so another site cannot open a socket", async () => {
    const app = await upstream();
    const h = await harness([app.port]);
    expect((await webSocket(h, app.port, { Origin: "http://evil.test" })).status).toBe(403);
    expect((await webSocket(h, app.port, { Origin: "http://localhost:6060" })).status).toBe(403);
    expect((await webSocket(h, app.port, {})).status).toBe(403);
    expect(app.upgrades).toHaveLength(0);
  });

  it("rejects non-websocket upgrades and non-listening ports", async () => {
    const app = await upstream();
    const h = await harness([app.port]);
    const origin = `http://${hostFor(h, app.port)}`;
    expect((await webSocket(h, app.port, { Origin: origin, Upgrade: "h2c" })).status).toBe(400);
    h.clock.now += PREVIEW_LIMITS.listingMs + 1;
    h.listening.length = 0;
    expect((await webSocket(h, app.port, { Origin: origin })).status).toBe(502);
  });

  it("closes tunnels when the preview shuts down", async () => {
    const app = await upstream();
    const h = await harness([app.port]);
    const result = await webSocket(h, app.port, { Origin: `http://${hostFor(h, app.port)}` });
    expect(result.status).toBe(101);
    const closed = once(result.socket, "close");
    h.preview.close();
    await closed;
    expect(result.socket.destroyed).toBe(true);
  });
});
