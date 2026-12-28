import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { startGateway } from "./server.js";

// The version a page from this build sends; vitest.config.ts fills it in from package.json.
declare const __CODE60_VERSION__: string;

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function listen(server: Server): Promise<number> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing port");
  closers.push(
    () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  );
  return address.port;
}
async function freePort(): Promise<number> {
  const probe = createServer();
  const port = await listen(probe);
  await closers.pop()?.();
  return port;
}

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  json: Record<string, unknown>;
}
function http(
  port: number,
  host: string,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method: options.method ?? "GET",
        headers: {
          host,
          ...(options.body === undefined ? {} : { "content-type": "application/json" }),
          ...options.headers,
        },
        agent: false,
      },
      (response) => {
        let body = "";
        response.on("data", (chunk) => {
          body += chunk;
        });
        response.on("end", () => {
          let json: Record<string, unknown> = {};
          try {
            json = JSON.parse(body);
          } catch {
            // Not JSON.
          }
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body, json });
        });
      },
    );
    request.on("error", reject);
    request.end(options.body === undefined ? undefined : JSON.stringify(options.body));
  });
}

async function fixture(container: boolean, previewPorts: () => Promise<number[]>) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-container-preview-")));
  const assets = join(directory, "assets");
  await mkdir(assets);
  await writeFile(join(assets, "index.html"), "<!doctype html><title>Code60</title>");
  const port = await freePort();
  const gateway = await startGateway({
    env: {
      ...process.env,
      HOME: directory,
      SHELL: "/bin/sh",
      CODE60_DEV_CONTAINER: "0",
      XDG_DATA_HOME: join(directory, "data"),
      XDG_STATE_HOME: join(directory, "state"),
      XDG_CONFIG_HOME: join(directory, "config"),
    },
    assets,
    roots: [directory],
    previewPorts,
    ...(container
      ? { container: { port, bindHost: "127.0.0.1" as const, origin: `http://127.0.0.1:${port}` } }
      : {}),
  });
  closers.push(async () => {
    await gateway.stop();
    await rm(directory, { recursive: true, force: true });
  });
  const gatewayPort = container ? port : Number(new URL(gateway.origin).port);
  const appHost = `127.0.0.1:${gatewayPort}`;
  const origin = `http://${appHost}`;
  async function session() {
    const connected = await http(gatewayPort, appHost, "/api/connect", {
      method: "POST",
      headers: { origin },
      body: { version: __CODE60_VERSION__ },
    });
    expect(connected.status).toBe(200);
    const auth = {
      "x-code60-session": String(connected.json.token),
      "x-code60-generation": String(connected.json.generation),
      "x-code60-client": crypto.randomUUID(),
    };
    await new Promise<void>((resolve, reject) => {
      const stream = httpRequest(
        {
          host: "127.0.0.1",
          port: gatewayPort,
          path: "/api/events",
          headers: { host: appHost, ...auth },
        },
        (response) => {
          response.resume();
          closers.push(() => {
            response.destroy();
            stream.destroy();
          });
          resolve();
        },
      );
      stream.once("error", reject);
      stream.end();
    });
    const operation = (name: string, value?: unknown) =>
      http(gatewayPort, appHost, "/api/operation", {
        method: "POST",
        headers: { origin, ...auth },
        body: {
          id: crypto.randomUUID(),
          operation: name,
          ...(value === undefined ? {} : { value }),
        },
      });
    return { auth, operation };
  }
  return { gatewayPort, appHost, origin, session };
}

function application() {
  const seen: { url: string | undefined; headers: Record<string, unknown> }[] = [];
  const server = createServer((request, response) => {
    seen.push({ url: request.url, headers: request.headers });
    response.setHeader("Content-Type", "text/plain; charset=utf-8");
    response.end(`app:${request.url}`);
  });
  return { server, seen };
}

it("lists agent-started servers with their preview addresses through the operation map", async () => {
  const app = application();
  const appPort = await listen(app.server);
  const f = await fixture(true, async () => [appPort]);
  const s = await f.session();

  const listed = await s.operation("preview-ports");
  expect(listed.status).toBe(200);
  expect(listed.json).toEqual({
    enabled: true,
    ports: [{ port: appPort, url: `http://${appPort}.localhost:${f.gatewayPort}/` }],
  });
  expect((await s.operation("preview-ports", { extra: true })).status).toBe(400);
  // Opening is a plain link: there is no operation that mints access.
  expect((await s.operation("preview-open", { port: appPort })).status).toBe(400);
});

it("serves a direct visit to the preview address with no sign-in and keeps Code60 apart", async () => {
  const app = application();
  const appPort = await listen(app.server);
  const f = await fixture(true, async () => [appPort]);
  const host = `${appPort}.localhost:${f.gatewayPort}`;

  const page = await http(f.gatewayPort, host, "/");
  expect(page).toMatchObject({ status: 200, body: "app:/" });
  expect(page.headers["set-cookie"]).toBeUndefined();

  // Paths Code60 itself uses belong to the app on a preview origin.
  const api = await http(f.gatewayPort, host, "/api/connection");
  expect(api.body).toBe("app:/api/connection");
  const management = await http(f.gatewayPort, host, "/management/status", {
    headers: { "x-code60-management": "token" },
  });
  expect(management.body).toBe("app:/management/status");
  expect(app.seen.at(-1)?.headers["x-code60-management"]).toBeUndefined();

  // The application origin still behaves as before.
  const connection = await http(f.gatewayPort, f.appHost, "/api/connection");
  expect(connection.status).toBe(200);
  expect(connection.json).toHaveProperty("requirePairing");
  expect(connection.headers["content-security-policy"]).toBe("frame-ancestors 'none'");

  // A port that is not listening is refused, and other hosts are not previews.
  expect((await http(f.gatewayPort, `1999.localhost:${f.gatewayPort}`, "/")).status).toBe(502);
  expect((await http(f.gatewayPort, `localhost:${f.gatewayPort}`, "/api/connection")).status).toBe(
    403,
  );
});

it("only the controlling browser can list ports", async () => {
  const app = application();
  const appPort = await listen(app.server);
  const f = await fixture(true, async () => [appPort]);
  const first = await f.session();
  expect((await first.operation("preview-ports")).status).toBe(200);
  const unauthenticated = await http(f.gatewayPort, f.appHost, "/api/operation", {
    method: "POST",
    headers: { origin: f.origin },
    body: { id: crypto.randomUUID(), operation: "preview-ports" },
  });
  expect(unauthenticated.status).toBeGreaterThanOrEqual(400);
  expect(unauthenticated.json).not.toHaveProperty("ports");
});

it("is unavailable outside the container entrypoint and for hostile hosts", async () => {
  const app = application();
  const appPort = await listen(app.server);
  const f = await fixture(false, async () => [appPort]);
  const s = await f.session();
  const ports = await s.operation("preview-ports");
  expect(ports.status).toBe(400);
  expect(String(ports.json.error)).toContain("unavailable");
  const host = `${appPort}.localhost:${f.gatewayPort}`;
  expect((await http(f.gatewayPort, host, "/")).status).toBe(403);
  expect(app.seen).toHaveLength(0);
});

it("dispatches HTML preview origins apart from Code60, in and outside a container", async () => {
  for (const container of [true, false]) {
    const f = await fixture(container, async () => []);
    const host = `${"0".repeat(32)}.localhost:${f.gatewayPort}`;
    const ended = await http(f.gatewayPort, host, "/api/connection");
    expect(ended).toMatchObject({
      status: 404,
      body: "This preview has ended. Open the file again.",
    });
    expect(ended.headers["content-security-policy"]).toBe(`frame-ancestors 'self' ${f.origin}`);
    const s = await f.session();
    const request = { projectId: crypto.randomUUID(), databaseEpoch: 0, root: "/r" };
    for (const path of ["../a.html", "a.txt", "a.html"])
      expect((await s.operation("html-preview", { ...request, path })).status).toBe(400);
  }
});
