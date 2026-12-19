import { isUtf8 } from "node:buffer";
import { randomBytes, randomUUID } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import {
  chmod,
  type FileHandle,
  lstat,
  open,
  readdir,
  readlink,
  rmdir,
  stat,
  unlink,
} from "node:fs/promises";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { uptime } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { isDeepStrictEqual } from "node:util";
import { runningAdapter } from "./host.js";
import {
  atomicReplace,
  createPrivateDirectory,
  privateDirectory,
  writePrivateFile,
} from "./storage.js";

export const fileCode = (error: unknown) => (error as NodeJS.ErrnoException)?.code;

/** Same privacy and same-handle rules as desktop Relay storage, without a desktop dependency. */
export async function verifyPrivatePath(path: string, directory: boolean) {
  const info = await lstat(path, { bigint: true });
  if (
    info.isSymbolicLink() ||
    (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1n)
  )
    throw new Error("Unsafe private storage");
  const host = runningAdapter();
  // The repair hint names the POSIX command; Windows has none to suggest.
  const hint = host.os === "win32" ? "" : directory ? " (run chmod 700)" : " (run chmod 600)";
  if (!host.ownerOnly(path, info))
    throw new Error(
      directory
        ? `Unsafe private storage permissions: directory must be private to the owner${hint}.`
        : `Unsafe private storage permissions: file must be private to the owner${hint}.`,
    );
  if (!host.ownedByCurrentUser(path, info))
    throw new Error("Unsafe private storage permissions: path must be owned by the current user.");
  return info;
}

async function readVerifiedPrivateBytes(
  path: string,
  maximumBytes: number,
  messages: { limit: string; changed: string; encoding: string },
): Promise<{ stat: BigIntStats; text: string }> {
  const before = await verifyPrivatePath(path, false);
  const file = await runningAdapter().openNoFollow(path, constants.O_RDONLY);
  try {
    const start = await file.stat({ bigint: true });
    if (start.dev !== before.dev || start.ino !== before.ino || start.size > BigInt(maximumBytes))
      throw new Error(messages.limit);
    const bytes = Buffer.alloc(Number(start.size) + 1);
    let count = 0;
    while (count < bytes.length) {
      const read = await file.read(bytes, count, bytes.length - count, count);
      if (!read.bytesRead) break;
      count += read.bytesRead;
    }
    const end = await file.stat({ bigint: true });
    const entry = await verifyPrivatePath(path, false);
    if (
      count !== Number(start.size) ||
      start.ctimeNs !== end.ctimeNs ||
      start.mtimeNs !== end.mtimeNs ||
      start.dev !== entry.dev ||
      start.ino !== entry.ino
    )
      throw new Error(messages.changed);
    const source = bytes.subarray(0, count);
    if (!isUtf8(source)) throw new Error(messages.encoding);
    return { stat: end, text: source.toString("utf8") };
  } finally {
    await file.close();
  }
}

export async function readPrivateJson(path: string, maximumBytes: number): Promise<unknown> {
  const { text } = await readVerifiedPrivateBytes(path, maximumBytes, {
    limit: "Private state changed or exceeded its limit",
    changed: "Private state changed while reading",
    encoding: "Invalid private state encoding",
  });
  return JSON.parse(text);
}

export async function writePrivateJson(
  path: string,
  value: unknown,
  previous: unknown | undefined,
  maximumBytes: number,
): Promise<void> {
  const data = `${JSON.stringify(value)}\n`;
  if (Buffer.byteLength(data) > maximumBytes) throw new Error("Private state limit reached");
  const verify = async () => {
    await verifyPrivatePath(dirname(path), true);
    if (previous !== undefined) {
      if (!isDeepStrictEqual(await readPrivateJson(path, maximumBytes), previous))
        throw new Error("Private state changed outside its owner");
    } else {
      const exists = await lstat(path).catch((error) => {
        if (fileCode(error) !== "ENOENT") throw error;
        return null;
      });
      if (exists) throw new Error("Private state already exists");
    }
  };
  await verify();
  const temporary = join(dirname(path), `${randomUUID()}.tmp`);
  const host = runningAdapter();
  const handle = await host.openNoFollow(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
    { mode: 0o600 },
  );
  try {
    let staged: BigIntStats;
    try {
      await handle.writeFile(data);
      await handle.chmod(0o600);
      await handle.sync();
      staged = await handle.stat({ bigint: true });
      if (
        !staged.isFile() ||
        staged.nlink !== 1n ||
        !host.ownerOnly(temporary, staged) ||
        !host.ownedByCurrentUser(temporary, staged)
      )
        throw new Error("Unsafe private storage");
    } finally {
      await handle.close();
    }
    await verify();
    const preRename = await verifyPrivatePath(temporary, false);
    if (
      preRename.dev !== staged.dev ||
      preRename.ino !== staged.ino ||
      preRename.ctimeNs !== staged.ctimeNs
    )
      throw new Error("Private state changed before replacement");
    await atomicReplace(temporary, path);
    await host.syncDirectory(dirname(path));
  } finally {
    await unlink(temporary).catch((error) => {
      if (fileCode(error) !== "ENOENT") throw error;
    });
  }
}

const EMPTY_LOCK_GRACE_MS = 250;
const MAX_LOCK_OWNER_BYTES = 1024;
const MAX_LIVE_SOCKET_PATH_BYTES = 100;
const LIVE_SOCKET_PROBE_TIMEOUT_MS = 1000;
const LIVE_SOCKET_CLOSE_TIMEOUT_MS = 1000;
const MAX_CONFIRMED_DEAD_INSTANCES = 1024;
const UUID_RE = /^[a-f0-9-]{36}$/;
const SOCKET_NAME_RE = /^[a-f0-9]{16}\.sock$/;
const PID_NS_RE = /^pid:\[\d{1,30}\]$/;
const CREATED_RE = /^[1-9]\d{0,19}$/;
/** Windows names a liveness endpoint as a pipe; the record keeps the same socket-style name. */
const PIPE_PREFIX = "\\\\.\\pipe\\code60-live-";
const START_TICKS_RE = /^\d{1,30}$/;

const PROCESS_INSTANCE = randomUUID();
const PROCESS_START_NS = BigInt(Math.floor(performance.timeOrigin)) * 1_000_000n;

export interface LockOwnerRecord {
  v: 1;
  pid: number;
  instance: string;
  bootId?: string;
  startTicks?: string;
  pidNs?: string;
  /** When the owning process was created (Windows), unique even across a reused process ID. */
  created?: string;
  socket?: string;
}

interface LockOwnerLease {
  record: LockOwnerRecord;
  serialized: string;
  release: () => Promise<void>;
}

interface LinuxSelfIdentity {
  bootId?: string;
  startTicks?: string;
  pidNs?: string;
}

interface LiveSocketState {
  name: string;
  path: string;
  server: Server;
  peers: Set<Socket>;
}

interface LiveSocketAddress {
  /** Path handed to bind/connect; may be a short /proc/self/fd alias of `path`. */
  address: string;
  /** Pinned .live directory handle backing a /proc alias; close only after the socket is done. */
  directory?: FileHandle;
}

interface LiveSocketEntry {
  refs: number;
  promise: Promise<LiveSocketState | null>;
}

const activeLegacyLockOwners = new Set<string>();
const confirmedDeadInstances = new Set<string>();
const liveSockets = new Map<string, LiveSocketEntry>();
let linuxSelfIdentityPromise: Promise<LinuxSelfIdentity | undefined> | undefined;
let selfCreatedPromise: Promise<string | null | undefined> | undefined;

/** This process's creation stamp, where the host has one; asked once. */
function selfCreated(): Promise<string | null | undefined> {
  selfCreatedPromise ??= runningAdapter()
    .processCreated(process.pid)
    .catch(() => undefined);
  return selfCreatedPromise;
}

/** Whether liveness endpoints are named pipes rather than socket files in `.live`. */
const pipeEndpoints = () => runningAdapter().os === "win32";

function recordConfirmedDeadInstance(instance: string): void {
  if (confirmedDeadInstances.size >= MAX_CONFIRMED_DEAD_INSTANCES) {
    const oldest = confirmedDeadInstances.values().next().value;
    if (oldest !== undefined) confirmedDeadInstances.delete(oldest);
  }
  confirmedDeadInstances.add(instance);
}

/**
 * Whether no process has this identifier. A process this account may not signal (EPERM) still
 * exists, so it is not absent; whether it is the recorded owner is for the other checks to say.
 */
function processAbsent(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (probe) {
    const code = fileCode(probe);
    if (code === "ESRCH") return true;
    if (code === "EPERM") return false;
    throw probe;
  }
}

/** A Windows FILETIME (100-nanosecond intervals since 1601) at the Unix epoch. */
const FILETIME_AT_UNIX_EPOCH = 116_444_736_000_000_000n;
/** Slack for the boot stamp, which is worked out from whole seconds of uptime and the clock. */
const BOOT_STAMP_SLACK = 60n * 10_000_000n;

/**
 * When this machine last started, as a FILETIME like a Windows owner record's `created`. The
 * uptime counts sleep and hibernation, and a Fast Startup shutdown does not reset it, so the stamp
 * can only be earlier than the start a person would name, never later, unless the clock was moved
 * forward since. Exported for tests, which supply the clock and the uptime.
 */
export function systemBootStamp(nowMs = Date.now(), uptimeSeconds = uptime()): bigint {
  const bootMs = BigInt(Math.floor(nowMs)) - BigInt(Math.floor(uptimeSeconds * 1000));
  return bootMs * 10_000n + FILETIME_AT_UNIX_EPOCH;
}

/**
 * Whether an owner record's creation stamp predates this machine's last start, so its process
 * ended with the restart. Only a record with a creation stamp (Windows) can say. Exported for
 * tests.
 */
export function createdBeforeBoot(
  record: Pick<LockOwnerRecord, "created">,
  bootStamp: bigint = systemBootStamp(),
): boolean {
  if (!record.created) return false;
  return BigInt(record.created) < bootStamp - BOOT_STAMP_SLACK;
}

async function readBoundedProcText(path: string, maximumBytes: number): Promise<string | null> {
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
  ).catch(() => null);
  if (!handle) return null;
  try {
    const bytes = Buffer.alloc(maximumBytes + 1);
    let count = 0;
    while (count < bytes.length) {
      const read = await handle.read(bytes, count, bytes.length - count, null);
      if (!read.bytesRead) break;
      count += read.bytesRead;
    }
    if (count > maximumBytes) return null;
    return bytes.subarray(0, count).toString("utf8");
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => {});
  }
}

function parseStartTicksFromProcStat(raw: string, pid: number): string | undefined {
  const end = raw.lastIndexOf(")");
  if (!raw.startsWith(`${pid} (`) || end < 3) return undefined;
  const fields = raw
    .slice(end + 1)
    .trim()
    .split(/\s+/);
  const ticks = fields[19];
  return ticks && START_TICKS_RE.test(ticks) ? ticks : undefined;
}

async function readLinuxProcessStartTicks(pid: number): Promise<string | null | undefined> {
  if (process.platform !== "linux") return undefined;
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(
      `/proc/${pid}/stat`,
      constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
    );
  } catch (error) {
    const code = fileCode(error);
    if (code === "ENOENT" || code === "ESRCH") return null;
    return undefined;
  }
  try {
    const bytes = Buffer.alloc(16_385);
    let count = 0;
    while (count < bytes.length) {
      const read = await handle.read(bytes, count, bytes.length - count, null);
      if (!read.bytesRead) break;
      count += read.bytesRead;
    }
    if (count > 16_384) return undefined;
    return parseStartTicksFromProcStat(bytes.subarray(0, count).toString("utf8"), pid);
  } catch {
    return undefined;
  } finally {
    await handle.close().catch(() => {});
  }
}

function currentLinuxSelfIdentity(): Promise<LinuxSelfIdentity | undefined> {
  if (process.platform !== "linux") return Promise.resolve(undefined);
  linuxSelfIdentityPromise ??= (async () => {
    const [rawBootId, rawStat, rawPidNs] = await Promise.all([
      readBoundedProcText("/proc/sys/kernel/random/boot_id", 64),
      readBoundedProcText("/proc/self/stat", 16_384),
      readlink("/proc/self/ns/pid").catch(() => null),
    ]);
    const bootId = rawBootId?.trim();
    const startTicks = rawStat ? parseStartTicksFromProcStat(rawStat, process.pid) : undefined;
    const pidNs = rawPidNs?.trim();
    const result: LinuxSelfIdentity = {
      ...(bootId && UUID_RE.test(bootId) ? { bootId } : {}),
      ...(startTicks ? { startTicks } : {}),
      ...(pidNs && PID_NS_RE.test(pidNs) ? { pidNs } : {}),
    };
    return Object.keys(result).length ? result : undefined;
  })();
  return linuxSelfIdentityPromise;
}

function directoryKey(info: BigIntStats): string {
  return `${info.dev}:${info.ino}`;
}

function lockOwnerKey(directory: BigIntStats, ownerName: string): string {
  return `${directory.dev}:${directory.ino}:${ownerName}`;
}

export function parseLockOwnerRecord(value: unknown, expectedPid?: number): LockOwnerRecord {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid lock owner record");
  const candidate = value as Record<string, unknown>;
  const allowedKeys = new Set([
    "v",
    "pid",
    "instance",
    "bootId",
    "startTicks",
    "pidNs",
    "created",
    "socket",
  ]);
  for (const key of Object.keys(candidate)) {
    if (!allowedKeys.has(key)) throw new Error("Invalid lock owner record");
  }
  if (
    candidate.v !== 1 ||
    typeof candidate.pid !== "number" ||
    !Number.isSafeInteger(candidate.pid) ||
    candidate.pid < 1 ||
    candidate.pid > 2 ** 31 - 1 ||
    (expectedPid !== undefined && candidate.pid !== expectedPid) ||
    typeof candidate.instance !== "string" ||
    !UUID_RE.test(candidate.instance)
  )
    throw new Error("Invalid lock owner record");
  if (
    candidate.bootId !== undefined &&
    (typeof candidate.bootId !== "string" || !UUID_RE.test(candidate.bootId))
  )
    throw new Error("Invalid lock owner record");
  if (
    candidate.startTicks !== undefined &&
    (typeof candidate.startTicks !== "string" || !START_TICKS_RE.test(candidate.startTicks))
  )
    throw new Error("Invalid lock owner record");
  if (
    candidate.pidNs !== undefined &&
    (typeof candidate.pidNs !== "string" || !PID_NS_RE.test(candidate.pidNs))
  )
    throw new Error("Invalid lock owner record");
  if (
    candidate.created !== undefined &&
    (typeof candidate.created !== "string" || !CREATED_RE.test(candidate.created))
  )
    throw new Error("Invalid lock owner record");
  if (
    candidate.socket !== undefined &&
    (typeof candidate.socket !== "string" || !SOCKET_NAME_RE.test(candidate.socket))
  )
    throw new Error("Invalid lock owner record");
  return {
    v: 1,
    pid: candidate.pid,
    instance: candidate.instance,
    ...(candidate.bootId !== undefined ? { bootId: candidate.bootId } : {}),
    ...(candidate.startTicks !== undefined ? { startTicks: candidate.startTicks } : {}),
    ...(candidate.pidNs !== undefined ? { pidNs: candidate.pidNs } : {}),
    ...(candidate.created !== undefined ? { created: candidate.created } : {}),
    ...(candidate.socket !== undefined ? { socket: candidate.socket } : {}),
  };
}

export async function readLockOwnerFile(
  path: string,
  expectedPid: number,
): Promise<{ stat: BigIntStats; record: LockOwnerRecord | null }> {
  const { stat, text } = await readVerifiedPrivateBytes(path, MAX_LOCK_OWNER_BYTES, {
    limit: "Lock owner metadata changed or exceeded its limit",
    changed: "Lock owner metadata changed while reading",
    encoding: "Invalid lock owner encoding",
  });
  if (stat.size === 0n) return { stat, record: null };
  const parsed = JSON.parse(text) as unknown;
  return { stat, record: parseLockOwnerRecord(parsed, expectedPid) };
}

/**
 * Unix socket addresses are limited to ~104-108 bytes, while private state can live under long
 * checkout paths (for example a development container's retained volume). On Linux, address the
 * socket through a pinned, identity-verified handle of the .live directory instead, so liveness
 * remains provable across PID namespaces. Other platforms keep the direct path or skip the socket.
 */
/** Exported for tests. */
export async function liveSocketAddress(
  liveDir: string,
  name: string,
  expected: BigIntStats,
): Promise<LiveSocketAddress | null> {
  const socketPath = join(liveDir, name);
  if (Buffer.byteLength(socketPath) <= MAX_LIVE_SOCKET_PATH_BYTES) return { address: socketPath };
  if (process.platform !== "linux") return null;
  const directory = await open(
    liveDir,
    constants.O_RDONLY | constants.O_DIRECTORY | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const pinned = await directory.stat({ bigint: true });
    if (pinned.dev !== expected.dev || pinned.ino !== expected.ino)
      throw new Error("Unsafe private storage");
    const alias = `/proc/self/fd/${directory.fd}`;
    const address = `${alias}/${name}`;
    // Without a usable procfs descriptor alias (for example procfs not mounted), treat the socket
    // as an unavailable capability, exactly like other long-path platforms. Existing owners then
    // stay unverifiable rather than presumed dead.
    const resolved = await stat(alias, { bigint: true }).catch(() => null);
    if (
      Buffer.byteLength(address) > MAX_LIVE_SOCKET_PATH_BYTES ||
      !resolved ||
      resolved.dev !== pinned.dev ||
      resolved.ino !== pinned.ino
    ) {
      await directory.close();
      return null;
    }
    return { address, directory };
  } catch (error) {
    await directory.close().catch(() => {});
    throw error;
  }
}

/**
 * Listens on an endpoint that exists only while it is listened on, as a Windows named pipe does,
 * for this process's lifetime; connecting proves the owner is alive. Exported for tests, which
 * listen on a socket path instead of a pipe.
 */
export async function openLiveEndpoint(
  name: string,
  address: string,
): Promise<LiveSocketState | null> {
  const peers = new Set<Socket>();
  const server = createServer((socket) => {
    peers.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => peers.delete(socket));
    socket.destroy();
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(address, () => {
        server.off("error", reject);
        resolve();
      });
    });
    server.unref();
    return { name, path: address, server, peers };
  } catch (error) {
    // Close only this server: the address may belong to another listener, which must keep it.
    await new Promise<void>((resolve) => {
      try {
        server.close(() => resolve());
      } catch {
        resolve();
      }
    });
    // A pipe name already taken cannot be this process's; without an endpoint, owners stay
    // unverifiable rather than presumed dead.
    if (fileCode(error) === "EADDRINUSE" || fileCode(error) === "EACCES") return null;
    throw error;
  }
}

async function openLiveSocket(parentDir: string): Promise<LiveSocketState | null> {
  const liveDir = join(parentDir, ".live");
  const name = `${randomBytes(8).toString("hex")}.sock`;
  if (pipeEndpoints()) return openLiveEndpoint(name, `${PIPE_PREFIX}${name}`);
  const socketPath = join(liveDir, name);
  if (Buffer.byteLength(socketPath) > MAX_LIVE_SOCKET_PATH_BYTES && process.platform !== "linux")
    return null;

  for (let attempt = 0; attempt < 2; attempt++) {
    await privateDirectory(liveDir);
    let liveInfo: BigIntStats;
    try {
      liveInfo = await verifyPrivatePath(liveDir, true);
    } catch (error) {
      if (fileCode(error) === "ENOENT" && attempt === 0) continue;
      throw error;
    }
    const target = await liveSocketAddress(liveDir, name, liveInfo);
    if (!target) return null;
    const peers = new Set<Socket>();
    const server = createServer((socket) => {
      peers.add(socket);
      socket.on("error", () => {});
      socket.once("close", () => peers.delete(socket));
      socket.destroy();
    });
    // libuv unlinks the bound address when the listener closes, so a /proc alias must keep its
    // directory handle (and therefore its descriptor number) until the listener has fully closed.
    // FileHandle.close() is idempotent, so the close event and failed-listen cleanup may both call it.
    const closeDirectory = () => void target.directory?.close().catch(() => {});
    server.once("close", closeDirectory);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(target.address, () => {
          server.off("error", reject);
          resolve();
        });
      });
      await chmod(socketPath, 0o600);
      server.unref();
      return { name, path: socketPath, server, peers };
    } catch (error) {
      await closeLiveSocket({ name, path: socketPath, server, peers });
      if (!server.listening) closeDirectory();
      const code = fileCode(error);
      if (code === "ENOENT" && attempt === 0) continue;
      if (
        code === "EOPNOTSUPP" ||
        code === "ENOTSUP" ||
        code === "EPERM" ||
        code === "ENAMETOOLONG" ||
        code === "EINVAL" ||
        code === "EROFS"
      )
        return null;
      throw error;
    }
  }
  return null;
}

async function closeLiveSocket(state: LiveSocketState | null): Promise<void> {
  if (!state) return;
  for (const peer of state.peers) peer.destroy();
  state.peers.clear();
  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, LIVE_SOCKET_CLOSE_TIMEOUT_MS);
    timer.unref();
    try {
      state.server.close(done);
    } catch {
      done();
    }
  });
  // A named pipe disappears with its listener; only a socket file is left behind.
  if (!state.path.startsWith(PIPE_PREFIX)) await unlink(state.path).catch(() => {});
}

export async function acquireLockOwnerLease(
  parentDir: string,
  options: { createSocket?: boolean } = {},
): Promise<LockOwnerLease> {
  const createSocket = options.createSocket ?? true;
  const parentInfo = await verifyPrivatePath(parentDir, true);
  const key = directoryKey(parentInfo);
  let socketName: string | undefined;
  let releaseSocket = async () => {};

  if (createSocket) {
    let entry = liveSockets.get(key);
    if (!entry) {
      const promise = openLiveSocket(parentDir);
      entry = { refs: 0, promise };
      liveSockets.set(key, entry);
    }
    entry.refs++;
    const currentEntry = entry;
    let released = false;
    releaseSocket = async () => {
      if (released) return;
      released = true;
      currentEntry.refs--;
      if (currentEntry.refs > 0) return;
      if (liveSockets.get(key) === currentEntry) liveSockets.delete(key);
      const state = await currentEntry.promise.catch(() => null);
      await closeLiveSocket(state);
    };
    try {
      const state = await currentEntry.promise;
      socketName = state?.name;
    } catch (error) {
      await releaseSocket();
      throw error;
    }
  } else {
    const existing = liveSockets.get(key);
    if (existing) {
      const state = await existing.promise.catch(() => null);
      socketName = state?.name;
    }
  }

  const linux = await currentLinuxSelfIdentity();
  const created = await selfCreated();
  const record: LockOwnerRecord = {
    v: 1,
    pid: process.pid,
    instance: PROCESS_INSTANCE,
    ...(linux?.bootId ? { bootId: linux.bootId } : {}),
    ...(linux?.startTicks ? { startTicks: linux.startTicks } : {}),
    ...(linux?.pidNs ? { pidNs: linux.pidNs } : {}),
    ...(created ? { created } : {}),
    ...(socketName ? { socket: socketName } : {}),
  };
  return {
    record,
    serialized: `${JSON.stringify(record)}\n`,
    release: releaseSocket,
  };
}

export async function currentProcessLockOwner(parentDir: string): Promise<LockOwnerRecord> {
  const lease = await acquireLockOwnerLease(parentDir, { createSocket: false });
  return lease.record;
}

async function verifyPrivateSocket(
  parentDir: string,
  socketName: string,
): Promise<{ path: string; liveDir: string; live: BigIntStats } | null> {
  const liveDir = join(parentDir, ".live");
  let live: BigIntStats;
  try {
    live = await verifyPrivatePath(liveDir, true);
  } catch (error) {
    if (fileCode(error) === "ENOENT") return null;
    throw error;
  }
  const socketPath = join(liveDir, socketName);
  let info: BigIntStats;
  try {
    info = await lstat(socketPath, { bigint: true });
  } catch (error) {
    if (fileCode(error) === "ENOENT") return null;
    throw error;
  }
  if (info.isSymbolicLink() || !info.isSocket()) throw new Error("Unsafe private storage");
  const host = runningAdapter();
  if (!host.ownerOnly(socketPath, info) || !host.ownedByCurrentUser(socketPath, info))
    throw new Error("Unsafe private storage permissions");
  return { path: socketPath, liveDir, live };
}

/**
 * Connects to an address within the probe deadline and reports what the attempt proved. Exported
 * for tests.
 */
export function connectProbe(
  address: string,
  onSettled?: () => void,
): Promise<"alive" | "dead" | "missing" | "unverifiable"> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (status: "alive" | "dead" | "missing" | "unverifiable") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.destroy();
      onSettled?.();
      resolve(status);
    };
    const client = createConnection(address);
    const timer = setTimeout(() => finish("unverifiable"), LIVE_SOCKET_PROBE_TIMEOUT_MS);
    timer.unref();
    client.once("connect", () => finish("alive"));
    client.once("error", (error) => {
      const code = fileCode(error);
      if (code === "ECONNREFUSED") finish("dead");
      else if (code === "ENOENT") finish("missing");
      else finish("unverifiable");
    });
  });
}

async function probeLiveSocket(
  parentDir: string,
  socketName: string,
): Promise<"alive" | "dead" | "missing" | "unverifiable"> {
  // A pipe exists only while its owner listens, so it is either alive or missing.
  if (pipeEndpoints()) return connectProbe(`${PIPE_PREFIX}${socketName}`);
  const verified = await verifyPrivateSocket(parentDir, socketName);
  if (!verified) return "missing";
  let target: LiveSocketAddress | null;
  try {
    target = await liveSocketAddress(verified.liveDir, socketName, verified.live);
  } catch (error) {
    if (fileCode(error) === "ENOENT") return "missing";
    throw error;
  }
  if (!target) return "unverifiable";
  return connectProbe(target.address, () => void target.directory?.close().catch(() => {}));
}

async function referencedSocketNames(parentDir: string): Promise<Set<string>> {
  const referenced = new Set<string>();
  const children = await readdir(parentDir, { withFileTypes: true }).catch(() => []);
  for (const child of children) {
    if (!child.isDirectory() || child.name === ".live") continue;
    const subDir = join(parentDir, child.name);
    for (const lockName of [".writer", ".lock"]) {
      const lockDir = join(subDir, lockName);
      const entries = await readdir(lockDir).catch(() => []);
      for (const entry of entries) {
        const match = /^owner-([1-9]\d{0,9})-[a-f0-9-]{36}$/.exec(entry);
        if (!match) continue;
        const owner = await readLockOwnerFile(join(lockDir, entry), Number(match[1])).catch(
          () => null,
        );
        if (owner?.record?.socket) referenced.add(owner.record.socket);
      }
    }
    if (child.name === "gateway") {
      const raw = (await readPrivateJson(join(subDir, "connection.json"), 4096).catch(
        () => null,
      )) as { owner?: unknown; pid?: unknown } | null;
      if (raw?.owner && typeof raw.pid === "number") {
        try {
          const owner = parseLockOwnerRecord(raw.owner, raw.pid);
          if (owner.socket) referenced.add(owner.socket);
        } catch {
          /* Ignore invalid connection metadata during dead-socket pruning. */
        }
      }
    }
  }
  return referenced;
}

/** Removes confirmed-dead .live sockets only after no lock or connection metadata references them. */
export async function pruneDeadLiveSockets(parentDir: string): Promise<void> {
  const parentInfo = await verifyPrivatePath(parentDir, true).catch(() => null);
  if (!parentInfo) return;
  const liveDir = join(parentDir, ".live");
  const liveInfo = await verifyPrivatePath(liveDir, true).catch(() => null);
  if (!liveInfo) return;
  const activeEntry = liveSockets.get(directoryKey(parentInfo));
  const ownSocket = activeEntry ? (await activeEntry.promise.catch(() => null))?.name : undefined;
  const referenced = await referencedSocketNames(parentDir);
  const entries = await readdir(liveDir).catch(() => []);
  for (const name of entries) {
    if (!SOCKET_NAME_RE.test(name) || name === ownSocket || referenced.has(name)) continue;
    const status = await probeLiveSocket(parentDir, name).catch(() => "unverifiable" as const);
    if (status !== "dead") continue;
    const verified = await verifyPrivateSocket(parentDir, name).catch(() => null);
    if (verified) await unlink(verified.path).catch(() => {});
  }
}

export async function isLockOwnerDead(
  parentDir: string,
  recordedPid: number,
  record: LockOwnerRecord | null,
  fileStat: BigIntStats,
  options: { lockKey?: string } = {},
): Promise<boolean> {
  if (options.lockKey && activeLegacyLockOwners.has(options.lockKey)) return false;

  if (record !== null) {
    if (record.instance === PROCESS_INSTANCE) return false;
    if (confirmedDeadInstances.has(record.instance)) return true;

    let endpoint: Awaited<ReturnType<typeof probeLiveSocket>> | undefined;
    if (record.socket) {
      const status = await probeLiveSocket(parentDir, record.socket);
      endpoint = status;
      if (status === "alive") return false;
      if (status === "dead") {
        recordConfirmedDeadInstance(record.instance);
        // Preserve the dead socket file on disk so sibling locks or a fresh recovery process
        // (after an interrupted startup) can also observe kernel ECONNREFUSED; pruneDeadLiveSockets
        // removes unreferenced dead sockets once startup completes.
        return true;
      }
      if (status === "unverifiable") return false;
    }

    const self = await currentLinuxSelfIdentity();
    if (record.bootId && self?.bootId && record.bootId !== self.bootId) {
      recordConfirmedDeadInstance(record.instance);
      return true;
    }
    if (process.platform === "linux") {
      // On Linux, local kill(pid, 0) and /proc/<pid>/stat are only meaningful when both
      // processes are verified to share the same PID namespace.
      if (!record.pidNs || !self?.pidNs || record.pidNs !== self.pidNs) return false;
    }
    if (processAbsent(recordedPid)) {
      recordConfirmedDeadInstance(record.instance);
      return true;
    }
    if (await createdShowsGone(record, recordedPid)) {
      recordConfirmedDeadInstance(record.instance);
      return true;
    }
    // Windows can hand a dead owner's process identifier to a process this account may not
    // inspect, which hides whether the owner still runs. An owner listens on its pipe for as long
    // as it holds the lock, and no process outlives a restart: a gone pipe and a creation stamp
    // from before the last start together prove the owner ended. Either alone proves nothing.
    if (endpoint === "missing" && createdBeforeBoot(record)) {
      recordConfirmedDeadInstance(record.instance);
      return true;
    }
    if (record.startTicks && self?.bootId) {
      const liveTicks = await readLinuxProcessStartTicks(recordedPid);
      if (liveTicks === null || (liveTicks !== undefined && liveTicks !== record.startTicks)) {
        recordConfirmedDeadInstance(record.instance);
        return true;
      }
    }
    return false;
  }

  if (processAbsent(recordedPid)) return true;
  // A legacy owner records only a PID, and its lock predates this process. A task that holds the
  // PID now but started after this process cannot be that owner: the PID was reused.
  if (fileStat.mtimeNs >= PROCESS_START_NS) return false;
  if (recordedPid === process.pid) return true;
  return legacyPidReusedSinceStart(recordedPid);
}

/**
 * Whether the live task holding `pid` is one of this process's own threads, or started after
 * this process. Thread IDs share the PID space and answer kill(id, 0), so a stale lock whose PID
 * equals one of the gateway's own thread IDs (PID 8 under a gateway with PID 7) otherwise looks
 * held by another live process forever. Unreadable evidence fails closed.
 */
async function legacyPidReusedSinceStart(pid: number): Promise<boolean> {
  const self = await currentLinuxSelfIdentity();
  if (!self?.startTicks) return false;
  const status = await readBoundedProcText(`/proc/${pid}/status`, 16_384);
  const group = status ? /^Tgid:\s+(\d+)$/m.exec(status)?.[1] : undefined;
  if (group === String(process.pid)) return true;
  const ticks = await readLinuxProcessStartTicks(pid);
  if (ticks === null) return true; // Exited between the liveness probe and this read.
  if (ticks === undefined) return false;
  // Strictly later: a process that started in the same clock tick might predate this one.
  return BigInt(ticks) > BigInt(self.startTicks);
}

/**
 * Whether the creation stamp in an owner record proves its process is gone: no process has the
 * recorded identifier now, or the one that has it was created at another time and so is a
 * different process. Without a stamp, or when the host cannot tell, it proves nothing. Exported
 * for tests, which supply `created`.
 */
export async function createdShowsGone(
  record: Pick<LockOwnerRecord, "created">,
  pid: number,
  created: (pid: number) => Promise<string | null | undefined> = (id) =>
    runningAdapter().processCreated(id),
): Promise<boolean> {
  if (!record.created) return false;
  const live = await created(pid).catch(() => undefined);
  return live === null || (live !== undefined && live !== record.created);
}

/** Conservative ownership: live or inaccessible owners never authorize takeover. */
export async function lockPrivateState(
  root: string,
  options: { reclaimStale?: boolean } = {},
): Promise<() => Promise<void>> {
  const parentDir = dirname(root);
  for (const path of [parentDir, root]) {
    await privateDirectory(path);
    await verifyPrivatePath(path, true);
  }
  const lock = join(root, ".writer");
  const owner = `owner-${process.pid}-${randomUUID()}`;
  const lease =
    options.reclaimStale === false
      ? null
      : await acquireLockOwnerLease(parentDir, { createSocket: true });
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        await createPrivateDirectory(lock);
        break;
      } catch (error) {
        if (fileCode(error) !== "EEXIST") throw error;
        if (options.reclaimStale === false)
          throw new Error(
            `Service operation lock exists at ${lock}; inspect ownership before retrying. No lock was reclaimed.`,
          );
        let directory: Awaited<ReturnType<typeof verifyPrivatePath>>;
        try {
          directory = await verifyPrivatePath(lock, true);
        } catch (verifyError) {
          if (fileCode(verifyError) === "ENOENT") throw new Error("Service is already running");
          throw verifyError;
        }
        let entries = await readdir(lock).catch((readError) => {
          if (fileCode(readError) === "ENOENT") throw new Error("Service is already running");
          throw readError;
        });
        if (entries.length === 0 && attempt === 0) {
          // A crash between mkdir(.writer) and creating the owner file leaves an empty directory.
          // Wait a bounded grace window so a live concurrent writer can finish creating its owner
          // file or release the lock; only reclaim if the exact same directory stays empty.
          const ageMs = Date.now() - Number(directory.mtimeNs / 1_000_000n);
          if (ageMs < EMPTY_LOCK_GRACE_MS) {
            await new Promise<void>((resolve) =>
              setTimeout(resolve, Math.max(1, EMPTY_LOCK_GRACE_MS - ageMs)),
            );
          }
          let rechecked: Awaited<ReturnType<typeof verifyPrivatePath>>;
          try {
            rechecked = await verifyPrivatePath(lock, true);
            entries = await readdir(lock);
          } catch (recheckError) {
            if (fileCode(recheckError) === "ENOENT") throw new Error("Service is already running");
            throw recheckError;
          }
          if (
            entries.length === 0 &&
            rechecked.dev === directory.dev &&
            rechecked.ino === directory.ino &&
            rechecked.mtimeNs === directory.mtimeNs
          ) {
            try {
              await rmdir(lock);
            } catch (removeError) {
              const code = fileCode(removeError);
              if (code === "ENOENT" || code === "ENOTEMPTY")
                throw new Error("Service is already running");
              throw removeError;
            }
            continue;
          }
        }
        const name = entries[0];
        const match = name && /^owner-([1-9]\d{0,9})-[a-f0-9-]{36}$/.exec(name);
        if (attempt > 1 || entries.length !== 1 || !match)
          throw new Error("Service writer ownership cannot be verified");
        const ownerPath = join(lock, name);
        let ownerInfo: Awaited<ReturnType<typeof readLockOwnerFile>>;
        try {
          ownerInfo = await readLockOwnerFile(ownerPath, Number(match[1]));
        } catch (readError) {
          if (fileCode(readError) === "ENOENT") throw new Error("Service is already running");
          if (readError instanceof Error && readError.message.startsWith("Unsafe private storage"))
            throw readError;
          throw new Error("Service writer ownership cannot be verified");
        }
        const dead = await isLockOwnerDead(
          parentDir,
          Number(match[1]),
          ownerInfo.record,
          ownerInfo.stat,
          { lockKey: lockOwnerKey(directory, name) },
        );
        if (!dead) throw new Error("Service is already running");
        await unlink(ownerPath);
        await rmdir(lock);
      }
    }
    const directoryIdentity = await verifyPrivatePath(lock, true);
    const ownerPath = join(lock, owner);
    try {
      await writePrivateFile(ownerPath, lease?.serialized ?? "", {
        mode: 0o600,
        flag: "wx",
      });
    } catch (error) {
      await unlink(ownerPath).catch(() => {});
      await rmdir(lock).catch(() => {});
      throw error;
    }
    const ownerIdentity = await verifyPrivatePath(ownerPath, false);
    // mkdir and the owner write address the lock by path, so a concurrent empty-directory
    // reclaim can swap the directory between them and leave two owner files in one directory.
    // Hold the lock only as the sole owner of the directory verified above; otherwise remove
    // only our own file. Modeled as PostWriteCheck in architecture/tla/WriterLock.tla.
    let soleOwner = false;
    try {
      const current = await verifyPrivatePath(lock, true);
      soleOwner =
        current.dev === directoryIdentity.dev &&
        current.ino === directoryIdentity.ino &&
        (await readdir(lock)).join(",") === owner;
    } catch (error) {
      await unlink(ownerPath).catch(() => {});
      throw error;
    }
    if (!soleOwner) {
      await unlink(ownerPath).catch(() => {});
      throw new Error("Service is already running");
    }
    const activeLegacyKey = lease ? undefined : lockOwnerKey(directoryIdentity, owner);
    if (activeLegacyKey) activeLegacyLockOwners.add(activeLegacyKey);
    let released = false;
    return async () => {
      if (released) return;
      try {
        const directory = await verifyPrivatePath(lock, true);
        const file = await verifyPrivatePath(ownerPath, false);
        if (
          directory.dev !== directoryIdentity.dev ||
          directory.ino !== directoryIdentity.ino ||
          file.dev !== ownerIdentity.dev ||
          file.ino !== ownerIdentity.ino ||
          file.ctimeNs !== ownerIdentity.ctimeNs ||
          file.size !== ownerIdentity.size ||
          (await readdir(lock)).join(",") !== owner
        )
          throw new Error("Service operation lock ownership changed; preserved the lock");
        await unlink(ownerPath);
        await rmdir(lock);
        released = true;
        if (activeLegacyKey) activeLegacyLockOwners.delete(activeLegacyKey);
      } finally {
        if (released) await lease?.release();
      }
    };
  } catch (error) {
    await lease?.release().catch(() => {});
    throw error;
  }
}
