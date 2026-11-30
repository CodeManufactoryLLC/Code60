import { readdir, readFile, readlink } from "node:fs/promises";
import {
  type ClientRequest,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";

/** SEC-1.5.* container preview of agent-started web servers. */
export const PREVIEW_LIMITS = {
  perPort: 64,
  total: 256,
  connectMs: 5_000,
  upstreamIdleMs: 5 * 60_000,
  upgradeMs: 8 * 60 * 60_000,
  listingMs: 1_000,
} as const;

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
/** RFC 9110 token characters in lowercase; Node lowercases incoming names. */
const SAFE_HEADER_NAME = /^[!#$%&'*+.^_`|~0-9a-z-]+$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const IPV4_REACHABLE = new Set(["0100007F", "00000000"]);
const IPV6_ANY = new Set(["00000000000000000000000000000000", "0000000000000000FFFF00000100007F"]);
const IPV6_LOOPBACK = "00000000000000000000000001000000";

/** Container loopback address that reaches a listening port. */
export type PreviewHost = "127.0.0.1" | "::1";
export type PreviewListener = number | { port: number; host: PreviewHost };
export interface PreviewEntry {
  port: number;
  /** Address of the preview; any browser on this computer can open it. */
  url: string;
}

/**
 * Pure parser for Linux `/proc/net/tcp{,6}`: LISTEN sockets reachable through container
 * loopback (127.0.0.1, or ::1 for IPv6-only listeners such as a default Vite server),
 * minus sockets whose inode belongs to `ownInodes`.
 */
export function parseProcNetTcp(
  text: string,
  version: 4 | 6,
  ownInodes: ReadonlySet<string> = new Set(),
): { port: number; host: PreviewHost }[] {
  const found = new Map<number, PreviewHost>();
  for (const line of text.split("\n").slice(1)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 10 || fields[3] !== "0A") continue;
    const [rawAddress, hexPort] = (fields[1] ?? "").split(":");
    const address = rawAddress?.toUpperCase();
    if (!address || !hexPort || ownInodes.has(fields[9] ?? "")) continue;
    let host: PreviewHost;
    if (version === 4 ? IPV4_REACHABLE.has(address) : IPV6_ANY.has(address)) host = "127.0.0.1";
    else if (version === 6 && address === IPV6_LOOPBACK) host = "::1";
    else continue;
    const port = Number.parseInt(hexPort, 16);
    if (Number.isInteger(port) && found.get(port) !== "127.0.0.1") found.set(port, host);
  }
  return [...found].map(([port, host]) => ({ port, host })).sort((a, b) => a.port - b.port);
}

async function ownSocketInodes(): Promise<Set<string>> {
  const inodes = new Set<string>();
  for (const name of await readdir("/proc/self/fd")) {
    try {
      const match = /^socket:\[(\d+)\]$/.exec(await readlink(`/proc/self/fd/${name}`));
      if (match?.[1]) inodes.add(match[1]);
    } catch {
      // The descriptor closed while scanning.
    }
  }
  return inodes;
}

/** Linux only; any other platform reports no previewable ports. */
async function listContainerPorts(): Promise<{ port: number; host: PreviewHost }[]> {
  try {
    const [v4, v6, own] = await Promise.all([
      readFile("/proc/net/tcp", "utf8"),
      readFile("/proc/net/tcp6", "utf8").catch(() => ""),
      ownSocketInodes(),
    ]);
    const merged = new Map<number, PreviewHost>();
    for (const entry of [...parseProcNetTcp(v4, 4, own), ...parseProcNetTcp(v6, 6, own)])
      if (merged.get(entry.port) !== "127.0.0.1") merged.set(entry.port, entry.host);
    return [...merged].map(([port, host]) => ({ port, host }));
  } catch {
    return [];
  }
}

export interface PreviewOptions {
  /** Exact browser origin of the gateway, such as `http://127.0.0.1:6060`. */
  appOrigin: string;
  /** Port the gateway listens on inside the container. */
  gatewayPort: number;
  listeningPorts?: () => Promise<readonly PreviewListener[]>;
  now?: () => number;
}
interface Active {
  port: number;
  destroy(): void;
}

/**
 * Flat `[name, value, ...]` list. Header names come from the network, so they are never
 * used as object keys (a name such as `__proto__` must not write a property).
 */
function headerList(headers: IncomingHttpHeaders, skip: (name: string) => boolean): string[] {
  const out: string[] = [];
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || skip(name) || !SAFE_HEADER_NAME.test(name)) continue;
    // Literal comparisons so that a prototype-related name can never reach a header or key.
    if (name === "__proto__" || name === "constructor" || name === "prototype") continue;
    for (const item of Array.isArray(value) ? value : [value]) out.push(name, item);
  }
  return out;
}
function forwardedHeaders(headers: IncomingHttpHeaders): string[] {
  return headerList(headers, (name) => HOP_BY_HOP.has(name) || name.startsWith("x-code60-"));
}
function responseHeaders(headers: IncomingHttpHeaders): string[] {
  const policy = headers["content-security-policy"];
  return [
    ...headerList(
      headers,
      (name) =>
        HOP_BY_HOP.has(name) ||
        name === "content-security-policy" ||
        name === "x-content-type-options",
    ),
    "content-security-policy",
    [...(Array.isArray(policy) ? policy : policy ? [policy] : []), "frame-ancestors 'self'"].join(
      ", ",
    ),
    "x-content-type-options",
    "nosniff",
  ];
}

export class ContainerPreview {
  readonly #origin: URL;
  readonly #enabled: boolean;
  readonly #gatewayPort: number;
  readonly #suffix: string;
  readonly #source: () => Promise<readonly PreviewListener[]>;
  readonly #hosts = new Map<number, PreviewHost>();
  readonly #now: () => number;
  readonly #active = new Set<Active>();
  #cache: { at: number; ports: number[] } | undefined;
  #closed = false;

  constructor(options: PreviewOptions) {
    this.#origin = new URL(options.appOrigin);
    this.#enabled = this.#origin.protocol === "http:" && LOOPBACK_HOSTS.has(this.#origin.hostname);
    this.#gatewayPort = options.gatewayPort;
    this.#suffix = this.#origin.port ? `:${this.#origin.port}` : "";
    this.#source = options.listeningPorts ?? listContainerPorts;
    this.#now = options.now ?? Date.now;
  }

  get enabled(): boolean {
    return this.#enabled && !this.#closed;
  }

  /** True when `host` is exactly a preview origin host for an eligible port. */
  owns(host: string | undefined): boolean {
    return this.enabled && this.#portOf(host) !== undefined;
  }

  /** Eligible listening ports with the address that opens each preview. */
  async list(): Promise<PreviewEntry[]> {
    if (!this.enabled) return [];
    return (await this.#listed(true)).map((port) => ({
      port,
      url: `${this.#previewOrigin(port)}/`,
    }));
  }

  handle(request: IncomingMessage, response: ServerResponse): void {
    void this.#serve(request, response).catch(() => {
      if (response.headersSent) response.destroy();
      else this.#fail(response, 500, "Preview failed.");
    });
  }

  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
    socket.on("error", () => {});
    const reject = (status: number, text: string) => {
      socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    const port = this.#portOf(request.headers.host);
    if (port === undefined || !this.enabled) return reject(403, "Forbidden");
    if (String(request.headers.upgrade).toLowerCase() !== "websocket")
      return reject(400, "Bad Request");
    if (request.headers.origin !== this.#previewOrigin(port)) return reject(403, "Forbidden");
    if (!request.url?.startsWith("/")) return reject(400, "Bad Request");
    void this.#listed()
      .then((ports) => {
        if (!ports.includes(port)) return reject(502, "Bad Gateway");
        this.#tunnel(request, socket, head, port, reject);
      })
      .catch(() => reject(502, "Bad Gateway"));
  }

  /** Stops serving previews and closes every open connection. */
  close(): void {
    this.#closed = true;
    for (const active of [...this.#active]) active.destroy();
  }

  #previewOrigin(port: number): string {
    return `http://${port}.localhost${this.#suffix}`;
  }
  #portOf(host: string | undefined): number | undefined {
    if (!host) return undefined;
    const suffix = `.localhost${this.#suffix}`;
    if (!host.endsWith(suffix)) return undefined;
    const label = host.slice(0, -suffix.length);
    if (!/^[1-9]\d{3,4}$/.test(label)) return undefined;
    const port = Number(label);
    return port >= 1024 && port <= 65535 && port !== this.#gatewayPort ? port : undefined;
  }
  async #listed(fresh = false): Promise<number[]> {
    const now = this.#now();
    if (!fresh && this.#cache && now - this.#cache.at < PREVIEW_LIMITS.listingMs)
      return this.#cache.ports;
    const ports: number[] = [];
    this.#hosts.clear();
    try {
      for (const listener of await this.#source()) {
        const { port, host } =
          typeof listener === "number" ? { port: listener, host: "127.0.0.1" as const } : listener;
        if (
          Number.isInteger(port) &&
          port >= 1024 &&
          port <= 65535 &&
          port !== this.#gatewayPort &&
          !this.#hosts.has(port)
        ) {
          ports.push(port);
          this.#hosts.set(port, host);
        }
      }
    } catch {
      ports.length = 0;
      this.#hosts.clear();
    }
    this.#cache = { at: now, ports };
    return ports;
  }
  #admit(port: number, destroy: () => void): (() => void) | undefined {
    let samePort = 0;
    for (const active of this.#active) if (active.port === port) samePort++;
    if (samePort >= PREVIEW_LIMITS.perPort || this.#active.size >= PREVIEW_LIMITS.total)
      return undefined;
    const entry: Active = { port, destroy };
    this.#active.add(entry);
    return () => {
      this.#active.delete(entry);
    };
  }
  #fail(
    response: ServerResponse,
    status: number,
    message: string,
    request?: IncomingMessage,
  ): void {
    const page =
      request?.headers["sec-fetch-dest"] === "document" ||
      String(request?.headers.accept).includes("text/html");
    response.writeHead(status, {
      "Content-Type": page ? "text/html; charset=utf-8" : "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(page
        ? {
            "Content-Security-Policy":
              "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
          }
        : {}),
    });
    response.end(
      page
        ? `<!doctype html><meta charset="utf-8"><title>Preview unavailable</title><body style="font:16px system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1 style="font-size:1.25rem">Preview unavailable</h1><p>${message}</p></body>`
        : JSON.stringify({ error: message }),
    );
  }

  async #serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const port = this.#portOf(request.headers.host);
    if (port === undefined || !this.enabled)
      return this.#fail(response, 403, "Untrusted origin.", request);
    if (!request.url?.startsWith("/"))
      return this.#fail(response, 400, "Invalid request.", request);
    if (!(await this.#listed()).includes(port))
      return this.#fail(
        response,
        502,
        `Nothing is listening on port ${port}. Start the server in the Code60 container, then reload.`,
        request,
      );
    this.#proxy(request, response, port);
  }

  #proxy(request: IncomingMessage, response: ServerResponse, port: number): void {
    let current: ClientRequest | undefined;
    const release = this.#admit(port, () => {
      current?.destroy();
      response.destroy();
    });
    if (!release) {
      this.#fail(response, 503, "Too many preview connections.", request);
      return;
    }
    const upstream = httpRequest({
      host: this.#hosts.get(port) ?? "127.0.0.1",
      port,
      method: request.method,
      path: request.url,
      headers: forwardedHeaders(request.headers),
      agent: false,
    });
    current = upstream;
    upstream.once("socket", (socket) => {
      if (!socket.connecting) return;
      const timer = setTimeout(() => upstream.destroy(), PREVIEW_LIMITS.connectMs);
      socket.once("connect", () => clearTimeout(timer));
      upstream.once("close", () => clearTimeout(timer));
    });
    upstream.setTimeout(PREVIEW_LIMITS.upstreamIdleMs, () => upstream.destroy());
    upstream.once("response", (reply) => {
      response.writeHead(reply.statusCode ?? 502, responseHeaders(reply.headers));
      reply.on("error", () => response.destroy());
      reply.pipe(response);
    });
    upstream.on("error", () => {
      if (response.headersSent) response.destroy();
      else this.#fail(response, 502, "Preview target is unavailable.", request);
    });
    response.once("close", () => {
      upstream.destroy();
      release();
    });
    request.on("error", () => upstream.destroy());
    request.pipe(upstream);
  }

  #tunnel(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    port: number,
    reject: (status: number, text: string) => void,
  ) {
    let upstream: Socket | undefined;
    let timers: ReturnType<typeof setTimeout>[] = [];
    const destroy = () => {
      for (const timer of timers) clearTimeout(timer);
      timers = [];
      upstream?.destroy();
      socket.destroy();
    };
    const release = this.#admit(port, destroy);
    if (!release) return reject(503, "Service Unavailable");
    upstream = connect({ host: this.#hosts.get(port) ?? "127.0.0.1", port });
    upstream.on("error", destroy);
    const finish = () => {
      release();
      destroy();
    };
    upstream.once("close", finish);
    socket.once("close", finish);
    timers.push(setTimeout(destroy, PREVIEW_LIMITS.connectMs));
    upstream.once("connect", () => {
      for (const timer of timers) clearTimeout(timer);
      timers = [setTimeout(destroy, PREVIEW_LIMITS.upgradeMs)];
      const lines = [`${request.method} ${request.url} HTTP/${request.httpVersion}`];
      for (let index = 0; index + 1 < request.rawHeaders.length; index += 2) {
        const name = request.rawHeaders[index] ?? "";
        if (name.toLowerCase().startsWith("x-code60-")) continue;
        lines.push(`${name}: ${request.rawHeaders[index + 1] ?? ""}`);
      }
      upstream?.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length) upstream?.write(head);
      upstream?.pipe(socket);
      socket.pipe(upstream as Socket);
    });
  }
}
