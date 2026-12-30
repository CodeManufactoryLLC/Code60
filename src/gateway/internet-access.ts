import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type RequestListener, request } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import {
  type BrowserSession,
  buildMismatchMessage,
  connectionRequestSchema,
  GATEWAY_LIMITS,
  type InternetStatus,
} from "../bridge/index.js";
import { CODE60_VERSION } from "../core/index.js";
import {
  checkDnsPublication,
  hostPlatform,
  registerPrivateListener,
  spawnOwnedProcess,
} from "../platform/index.js";
import { DesktopApproval } from "./desktop-approval.js";

export type Tunnel = (
  port: number,
  email: string,
  privateHost?: string,
) => Promise<{
  origin: Promise<string>;
  exited: Promise<unknown>;
  waitingFor?(): "registration" | "address" | "verification";
  stop(): Promise<void>;
}>;

const endpoint = /^https:\/\/[a-z0-9-]{1,63}\.trycloudflare\.com$/;
const failure =
  "Could not keep the secure link open. Check your network and the Desktop installation, then start a new link.";

function helperPath() {
  return fileURLToPath(
    new URL(`../tunnel/cloudflared${hostPlatform().os === "win32" ? ".exe" : ""}`, import.meta.url),
  );
}

export function tunnelInstalled() {
  return existsSync(helperPath());
}

// Poll the configured DNS servers first. A lookup through fetch before a
// new hostname is published can leave the OS (and browser) caching NXDOMAIN.
// Never use an IP override. HTTPS still performs normal name and TLS checks.
const probeEdge = async (url: string, init: RequestInit) => {
  if (init.method === "HEAD") await checkDnsPublication(new URL(url).hostname);
  return fetch(url, init);
};

// Never parse user configuration or pass inherited tunnel credentials, provider
// secrets or unrelated process settings to the packaged helper.
export function quickTunnel(
  root: string,
  start: typeof spawnOwnedProcess = spawnOwnedProcess,
  probe: (url: string, init: RequestInit) => Promise<Response> = probeEdge,
): Tunnel {
  return async (port, email, privateHost) => {
    const cwd = await mkdtemp(join(root, "tunnel-"));
    try {
      const config = join(cwd, "config.yml");
      await writeFile(config, "{}\n");
      const executable = helperPath();
      const env: NodeJS.ProcessEnv = { HOME: cwd, USERPROFILE: cwd };
      // The helper overrides Host only on its local hop, after email
      // authentication. Keep this per-launch value out of argv and URLs.
      if (privateHost) env.TUNNEL_HTTP_HOST_HEADER = privateHost;
      if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
      const child = await start(
        [
          executable,
          "tunnel",
          "--config",
          config,
          "--no-autoupdate",
          "--metrics",
          "127.0.0.1:0",
          "--url",
          `http://127.0.0.1:${port}`,
          "--allowed-mail",
          email,
        ],
        cwd,
        env,
        { endWithOwner: true, privateArguments: true },
      );
      const exited = child.exited.finally(() =>
        rm(cwd, { recursive: true, force: true }).catch(() => {}),
      );
      const registered = new Promise<string>((resolve, reject) => {
        let protectedLink = false,
          connected = false,
          url = "";
        for (const pipe of [child.stderr, child.stdout]) {
          let pending = "";
          pipe.setEncoding("utf8").on("data", (chunk: string) => {
            const lines = (pending + chunk).split("\n");
            pending = (lines.pop() ?? "").slice(-4096);
            for (const line of lines) {
              if (line.includes("Your protected quick Tunnel has been created"))
                protectedLink = true;
              if (line.includes("Registered tunnel connection")) connected = true;
              const match = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com(?=\s|$)/);
              if (match) url = match[0];
              if (protectedLink && connected && url) resolve(url);
            }
          });
        }
        void exited.then(() => reject(Error(failure)));
      });
      // Registration can succeed before DNS exists. Do not give out the URL
      // until its unauthenticated edge challenges both navigation and API calls.
      const closing = new AbortController();
      void exited.then(() => closing.abort());
      let stage: "registration" | "address" | "verification" = "registration";
      const origin = registered.then(async (url) => {
        if (!endpoint.test(url)) throw Error(failure);
        stage = "address";
        while (!closing.signal.aborted) {
          const options: RequestInit = {
            redirect: "manual",
            signal: AbortSignal.any([closing.signal, AbortSignal.timeout(5000)]),
          };
          try {
            const login = await probe(`${url}/`, { ...options, method: "HEAD" });
            stage = "verification";
            const target = login.headers.get("location");
            const redirect = target && new URL(target);
            if (
              login.status === 302 &&
              redirect &&
              redirect.origin === "https://login.trycloudflare.com" &&
              redirect.pathname === "/authorize" &&
              redirect.searchParams.get("hostname") === new URL(url).hostname
            ) {
              const denied = await probe(`${url}/api/connect`, { ...options, method: "POST" });
              await denied.body?.cancel();
              if (denied.status === 401) return url;
            }
          } catch {
            /* DNS publication and routing can lag registration. */
          }
          await delay(2000, undefined, { signal: closing.signal });
        }
        throw Error(failure);
      });
      return {
        origin,
        exited,
        waitingFor: () => stage,
        stop: () => {
          closing.abort();
          return child.stop();
        },
      };
    } catch {
      await rm(cwd, { recursive: true, force: true }).catch(() => {});
      throw Error(failure);
    }
  };
}

// Only the Desktop browser's own API can cross this socket. The path selects a
// fixed method on this link's loopback listener. The gateway still validates
// the proof, session scope, controller, page and operation on every request.
const methods = new Map([
  ["/api/connection", "GET"],
  ["/api/session", "GET"],
  ["/api/pair", "POST"],
  ["/api/control", "POST"],
  ["/api/operation", "POST"],
  ["/api/operation-receipt", "POST"],
  ["/api/interaction", "POST"],
]);

function eventBridge(
  port: number,
  host: string,
  approval: DesktopApproval,
  pairByEmail: (req: IncomingMessage) => BrowserSession | null,
) {
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: GATEWAY_LIMITS.requestBytes + 1024,
    perMessageDeflate: false,
  });
  sockets.on("connection", (ws, upgrade) => {
    const active = new Map<number, ReturnType<typeof request>>();
    const approvalIds = new Set<number>();
    // The page connects during initial load, before the user pairs.
    const timer = setTimeout(() => ws.terminate(), GATEWAY_LIMITS.desktopLinkPairingMs);
    timer.unref();
    ws.on("error", () => ws.terminate());
    ws.once("close", () => {
      clearTimeout(timer);
      approval.disconnect(ws);
      for (const req of active.values()) req.destroy();
      active.clear();
    });
    ws.on("message", (bytes, binary) => {
      if (binary || active.size >= GATEWAY_LIMITS.requests) return ws.terminate();
      try {
        const frame = JSON.parse(bytes.toString());
        const { token, generation, clientId, body } = frame;
        const feed = frame.path === undefined;
        const id = feed ? 0 : frame.id;
        const path = feed ? "/api/events" : frame.path;
        // Only this verified socket may wait for the desktop decision.
        // There is deliberately no corresponding HTTP endpoint.
        if (approvalIds.has(id)) return ws.terminate();
        if (path === "/api/desktop-approval" || path === "/api/email-pair") {
          if (
            !Number.isSafeInteger(id) ||
            id <= 0 ||
            active.has(id) ||
            token !== undefined ||
            generation !== undefined ||
            clientId !== undefined
          )
            return ws.terminate();
          if (path === "/api/email-pair") {
            const { version } = connectionRequestSchema.parse(body);
            if (version !== CODE60_VERSION) {
              ws.send(
                JSON.stringify([id, 409, { error: buildMismatchMessage(version, CODE60_VERSION) }]),
              );
              return;
            }
            const session = pairByEmail(upgrade);
            if (session) clearTimeout(timer);
            ws.send(JSON.stringify([id, 200, session]));
            return;
          }
          approvalIds.add(id);
          approval.receive(ws, body, (status, value) => {
            approvalIds.delete(id);
            if (ws.readyState !== ws.OPEN) return;
            if (status === 200 && body.action === "wait") clearTimeout(timer);
            if (ws.bufferedAmount > GATEWAY_LIMITS.responseBytes) return ws.terminate();
            ws.send(JSON.stringify([id, status, value]));
          });
          return;
        }
        const method = feed ? "GET" : methods.get(path);
        if (
          !method ||
          !Number.isSafeInteger(id) ||
          (!feed && id <= 0) ||
          active.has(id) ||
          (method === "GET" && body !== undefined) ||
          (method === "POST" && body === undefined)
        )
          return ws.terminate();
        const headers: Record<string, string> = {
          Host: host,
          Origin: `https://${host}`,
          "Content-Type": "application/json",
        };
        if (path !== "/api/connection" && path !== "/api/pair") {
          if (
            typeof token !== "string" ||
            !/^[a-f0-9]{64}$/.test(token) ||
            !Number.isSafeInteger(generation) ||
            ((feed || clientId !== undefined) &&
              (typeof clientId !== "string" || !/^[a-f0-9-]{36}$/.test(clientId)))
          )
            return ws.terminate();
          headers["X-Code60-Session"] = token;
          headers["X-Code60-Generation"] = String(generation);
          if (clientId) headers["X-Code60-Client"] = clientId;
        }
        if (feed) headers["X-Code60-Run-Deltas"] = "1";
        const req = request(
          { host: "127.0.0.1", port, path, method, agent: false, headers },
          (res) => {
            res.on("error", () => ws.terminate());
            const status = res.statusCode ?? 500;
            if (status === 200 && (feed || path === "/api/session" || path === "/api/pair"))
              clearTimeout(timer);
            if (feed) {
              if (status !== 200) {
                res.destroy();
                ws.close(1008);
                return;
              }
              res.on("data", (chunk: Buffer) => {
                // A bounded detail-read reply can itself be larger than the
                // event budget. Let it drain before forwarding more events.
                res.pause();
                ws.send(chunk, (error) => {
                  if (error) ws.terminate();
                  else res.resume();
                });
              });
              res.once("close", () => ws.close());
              return;
            }
            // Text carries a numbered JSON reply. Binary messages are the existing
            // live feed. A lost reply is never replayed by the transport.
            const chunks: Buffer[] = [];
            let size = 0;
            res.on("data", (chunk: Buffer) => {
              size += chunk.length;
              if (size > GATEWAY_LIMITS.responseBytes) return ws.terminate();
              chunks.push(chunk);
            });
            res.once("end", () => {
              active.delete(id);
              if (ws.bufferedAmount > GATEWAY_LIMITS.responseBytes) return ws.terminate();
              ws.send(`[${id},${status},${Buffer.concat(chunks).toString()}]`);
            });
          },
        );
        active.set(id, req);
        req.on("error", () => ws.terminate());
        req.end(JSON.stringify(body));
      } catch {
        ws.terminate();
      }
    });
  });
  return sockets;
}

export class InternetAccess {
  approval = new DesktopApproval();
  private state: InternetStatus = { state: "disabled" };
  private release: (() => Promise<void>) | undefined;
  private pending = Promise.resolve();
  private closed = false;
  private cancelStartup: (() => void) | undefined;
  private generation = 0;
  constructor(
    private tunnel: Tunnel,
    private handler: (origin: string) => RequestListener,
    private revoke: () => Promise<void>,
    private connectByEmail?: (scope: string) => BrowserSession,
  ) {}
  status() {
    return this.state;
  }
  scope(origin: string) {
    return `internet:${this.generation}:${origin}`;
  }
  active(origin: string) {
    return (
      this.state.state === "listening" &&
      this.state.url === origin &&
      Date.now() < this.state.expiresAt
    );
  }
  set(email: string | null, assertPage: () => void, pairByEmail = false) {
    if (!email && this.cancelStartup) {
      assertPage();
      this.cancelStartup();
    }
    const run = this.pending.then(async () => {
      assertPage();
      if (this.closed) throw Error("Desktop is stopping.");
      if (email && this.release) throw Error("Stop the current link first.");
      await this.stop();
      if (!email) return;
      assertPage();
      const epoch = ++this.generation;
      const end = (failed: boolean) => {
        this.pending = this.pending
          .then(async () => {
            if (epoch !== this.generation) return;
            await this.stop();
            if (failed) this.state = { state: "unavailable", error: failure };
          })
          .catch(() => {
            this.state = { state: "unavailable", error: failure };
          });
      };
      this.state = { state: "starting" };
      let child: Awaited<ReturnType<Tunnel>> | undefined;
      let sockets: ReturnType<typeof eventBridge> | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let message = failure;
      let cancelled = false;
      this.cancelStartup = () => {
        cancelled = true;
      };
      // A local caller can supply the public Host and Origin. Email-only
      // pairing additionally requires the private helper hop and the exact
      // original host forwarded by cloudflared. Never trust X-Forwarded-Host
      // on its own. A fresh listener and marker belong to each activation.
      const privateHost = pairByEmail ? randomBytes(24).toString("hex") + ".invalid" : undefined;
      const forwarded = new WeakSet<IncomingMessage>();
      const restoreHost = (req: IncomingMessage, url: string) => {
        if (
          !privateHost ||
          req.headers.host !== privateHost ||
          req.headers["x-forwarded-host"] !== new URL(url).host
        )
          return;
        req.headers.host = new URL(url).host;
        delete req.headers["x-forwarded-host"];
        forwarded.add(req);
      };
      const listener = createServer(
        { requestTimeout: 30000, headersTimeout: 10000 },
        (req, res) => {
          const status = this.state;
          if (
            epoch !== this.generation ||
            status.state !== "listening" ||
            !this.active(status.url)
          ) {
            res.writeHead(503).end();
            return;
          }
          restoreHost(req, status.url);
          this.handler(status.url)(req, res);
        },
      );
      listener.maxConnections = 64;
      listener.on("upgrade", (req, socket, head) => {
        const status = this.state;
        if (status.state === "listening") restoreHost(req, status.url);
        if (
          epoch !== this.generation ||
          status.state !== "listening" ||
          !this.active(status.url) ||
          !sockets ||
          sockets.clients.size >= GATEWAY_LIMITS.sessions ||
          req.url !== "/api/live" ||
          req.headers.host !== new URL(status.url).host ||
          req.headers.origin !== status.url ||
          req.headers["sec-websocket-protocol"]
        )
          return socket.destroy();
        const hub = sockets;
        hub.handleUpgrade(req, socket, head, (ws) => hub.emit("connection", ws, req));
      });
      this.release = async () => {
        clearTimeout(timer);
        for (const ws of sockets?.clients ?? []) ws.terminate();
        sockets?.close();
        listener.close();
        listener.closeAllConnections();
        await Promise.all([this.revoke(), child?.stop()]);
      };
      try {
        listener.listen(0, "127.0.0.1");
        await once(listener, "listening");
        listener.on("error", () => end(true));
        const address = listener.address();
        if (!address || typeof address === "string") throw Error(failure);
        listener.once("close", registerPrivateListener(address.port));
        child = await this.tunnel(address.port, email, privateHost);
        void child.exited.then(() => end(true));
        const url = await Promise.race([
          child.origin,
          new Promise<never>((_, reject) => {
            this.cancelStartup = () => {
              cancelled = true;
              reject(Error(failure));
            };
            if (cancelled || this.closed) return this.cancelStartup();
            timer = setTimeout(() => {
              const stage = child?.waitingFor?.();
              if (stage === "address")
                message =
                  "The public address did not become reachable. Check your connection and start a new link.";
              if (stage === "verification")
                message =
                  "Code60 could not verify Cloudflare email protection. The link was closed. Start a new link.";
              reject(Error(message));
            }, GATEWAY_LIMITS.desktopLinkStartupMs);
          }),
        ]);
        clearTimeout(timer);
        if (!endpoint.test(url) || this.closed) throw Error(failure);
        assertPage();
        this.approval = new DesktopApproval();
        sockets = eventBridge(address.port, new URL(url).host, this.approval, (upgrade) => {
          const current = this.state;
          if (
            !forwarded.has(upgrade) ||
            epoch !== this.generation ||
            !this.active(url) ||
            current.state !== "listening" ||
            current.emailPairing !== "ready" ||
            !this.connectByEmail
          )
            return null;
          // Claim synchronously. A second tab must pair independently.
          const session = this.connectByEmail(this.scope(url));
          this.state = { ...current, emailPairing: "used" };
          return session;
        });
        const lifetime = GATEWAY_LIMITS.sessionMs;
        timer = setTimeout(() => end(false), lifetime);
        timer.unref();
        this.state = {
          state: "listening",
          url,
          expiresAt: Date.now() + lifetime,
          ...(privateHost ? { emailPairing: "ready" as const } : {}),
        };
      } catch {
        await this.stop();
        if (cancelled && !this.closed) return;
        this.state = { state: "unavailable", error: message };
        throw Error(message);
      } finally {
        this.cancelStartup = undefined;
      }
    });
    this.pending = run.catch(() => {});
    return run;
  }
  private async stop() {
    this.approval.close();
    this.generation++;
    this.state = { state: "disabled" };
    if (this.release) {
      try {
        await this.release();
        this.release = undefined;
      } catch {
        this.state = {
          state: "unavailable",
          error: "Could not stop the helper. Quit Desktop and retry.",
        };
        throw Error(this.state.error);
      }
    }
  }
  async close() {
    this.closed = true;
    this.cancelStartup?.();
    await this.pending;
    await this.stop();
  }
}
