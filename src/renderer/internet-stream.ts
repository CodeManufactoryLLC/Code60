import { type BrowserSession, GATEWAY_LIMITS } from "../bridge/index.js";

type Pending = { resolve(reply: Response): void; reject(cause: Error): void };
type Channel = { socket: WebSocket; pending: Map<number, Pending>; ready: Promise<boolean> };
let current: Channel | undefined;
let sequence = 0;

// An authorized upgrade starts a tab-specific connection. Both commands and
// live updates use it until the socket, Desktop link or Code60 session ends.
function channel(): Channel {
  if (current && current.socket.readyState <= WebSocket.OPEN) return current;
  const startup =
    typeof window === "undefined"
      ? undefined
      : (window as Window & { code60DesktopLink?: WebSocket });
  const early = startup?.code60DesktopLink;
  if (startup) delete startup.code60DesktopLink;
  const socket =
    early && early.readyState <= WebSocket.OPEN
      ? early
      : new WebSocket("wss://" + location.host + "/api/live");
  socket.binaryType = "arraybuffer";
  const pending = new Map<number, Pending>();
  const ready = new Promise<boolean>((resolve) => {
    if (socket.readyState === WebSocket.OPEN) resolve(true);
    else socket.addEventListener("open", () => resolve(true), { once: true });
    socket.addEventListener(
      "close",
      () => {
        resolve(false);
        for (const call of pending.values()) call.reject(Error("Disconnected"));
        pending.clear();
        if (current?.socket === socket) current = undefined;
      },
      { once: true },
    );
  });
  socket.addEventListener("message", ({ data }) => {
    if (typeof data !== "string") return;
    try {
      const [id, status, result] = JSON.parse(data);
      const reply = Response.json(result, { status });
      pending.get(id)?.resolve(reply);
      pending.delete(id);
    } catch {
      socket.close();
    }
  });
  current = { socket, pending, ready };
  return current;
}

// If an upgrade was refused, a read-only HTTP request can distinguish
// expired email verification from a network failure. Never retry a sent call.
export async function internetRequest(
  path: string,
  session: BrowserSession | null,
  value: unknown,
  signal?: AbortSignal,
) {
  const { socket, pending, ready } = channel();
  if (!(await ready)) return undefined;
  signal?.throwIfAborted();
  if (
    pending.size >= GATEWAY_LIMITS.requests ||
    socket.bufferedAmount > GATEWAY_LIMITS.requestBytes
  )
    throw Error("Connection busy");
  const id = ++sequence;
  const frame = JSON.stringify({
    id,
    path,
    token: session?.token,
    generation: session?.generation,
    clientId: session?.clientId,
    body: value,
  });
  return new Promise<Response>((resolve, reject) => {
    const cancel = () => {
      pending.delete(id);
      reject(signal?.reason);
    };
    const cleanup = () => signal?.removeEventListener("abort", cancel);
    socket.send(frame);
    pending.set(id, {
      resolve: (reply) => {
        cleanup();
        resolve(reply);
      },
      reject: (cause) => {
        cleanup();
        reject(cause);
      },
    });
    signal?.addEventListener("abort", cancel, { once: true });
  });
}

// Expose the usual byte stream so reconnection and resync have a single owner.
export function internetStream(session: BrowserSession, signal: AbortSignal) {
  signal.throwIfAborted();
  const { socket } = channel();
  const stop = () => socket.close();
  const abort = () => {
    stop();
    controller?.error(signal.reason);
  };
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>(
    {
      start(sink) {
        controller = sink;
        signal.addEventListener("abort", abort, { once: true });
        const subscribe = () =>
          socket.send(
            JSON.stringify({
              token: session.token,
              generation: session.generation,
              clientId: session.clientId,
            }),
          );
        if (socket.readyState === WebSocket.OPEN) subscribe();
        else socket.onopen = subscribe;
        socket.onmessage = ({ data }) => {
          if (typeof data === "string") return;
          if (socket.readyState !== WebSocket.OPEN) return;
          if (!(data instanceof ArrayBuffer) || data.byteLength > (sink.desiredSize ?? 0)) {
            sink.error(Error("Live updates interrupted."));
            stop();
            return;
          }
          sink.enqueue(new Uint8Array(data));
        };
        socket.onclose = () => {
          signal.removeEventListener("abort", abort);
          sink.error(Error("Live updates disconnected."));
        };
      },
      cancel: stop,
    },
    { highWaterMark: GATEWAY_LIMITS.streamBytes, size: (bytes) => bytes.byteLength },
  );
  return { ok: true, body };
}
