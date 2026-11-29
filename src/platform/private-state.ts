import { isUtf8 } from "node:buffer";
import { randomBytes, randomUUID } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { chmod, lstat, open, readdir, readlink, rmdir, unlink } from "node:fs/promises";
import { createConnection, createServer, type Server } from "node:net";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { isDeepStrictEqual } from "node:util";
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
  if ((info.mode & 0o077n) !== 0n || info.uid !== BigInt(process.getuid?.() ?? -1))
    throw new Error("Unsafe private storage permissions");
  return info;
}

export async function readPrivateJson(path: string, maximumBytes: number): Promise<unknown> {
  const before = await verifyPrivatePath(path, false);
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const start = await file.stat({ bigint: true });
    if (start.dev !== before.dev || start.ino !== before.ino || start.size > BigInt(maximumBytes))
      throw new Error("Private state changed or exceeded its limit");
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
      throw new Error("Private state changed while reading");
    const source = bytes.subarray(0, count);
    if (!isUtf8(source)) throw new Error("Invalid private state encoding");
    return JSON.parse(source.toString("utf8"));
  } finally {
    await file.close();
  }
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
  const handle = await open(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
    0o600,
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
        (staged.mode & 0o077n) !== 0n ||
        staged.uid !== BigInt(process.getuid?.() ?? -1)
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
    {
      const dir = await open(dirname(path), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        await dir.sync();
      } finally {
        await dir.close();
      }
    }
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
const MAX_CONFIRMED_DEAD_INSTANCES = 1024;
const UUID_RE = /^[a-f0-9-]{36}$/;
const SOCKET_NAME_RE = /^[a-f0-9]{16}\.sock$/;
const PID_NS_RE = /^pid:\[\d{1,30}\]$/;
const START_TICKS_RE = /^\d{1,30}$/;

const PROCESS_INSTANCE = randomUUID();
const PROCESS_STARTED_AT_MS = Math.floor(performance.timeOrigin);
const PROCESS_START_NS = BigInt(PROCESS_STARTED_AT_MS) * 1_000_000n;

export interface LockOwnerRecord {
  v: 1;
  pid: number;
  instance: string;
  startedAtMs: number;
  bootId?: string;
  startTicks?: string;
  pidNs?: string;
  socket?: string;
}

export interface LockOwnerLease {
  record: LockOwnerRecord;
  serialized: string;
  release: () => Promise<void>;
}

interface LinuxSelfIdentity {
  bootId?: string;
  startTicks?: string;
  pidNs?: string;
}

interface LiveSocketEntry {
  refs: number;
  name?: string;
  promise: Promise<{ name: string; path: string; server: Server } | null>;
}

const activeLockOwners = new Set<string>();
const confirmedDeadInstances = new Set<string>();
const liveSockets = new Map<string, LiveSocketEntry>();
let linuxSelfIdentityPromise: Promise<LinuxSelfIdentity | undefined> | undefined;

function recordConfirmedDeadInstance(instance: string): void {
  if (confirmedDeadInstances.size >= MAX_CONFIRMED_DEAD_INSTANCES) {
    const oldest = confirmedDeadInstances.values().next().value;
    if (oldest !== undefined) confirmedDeadInstances.delete(oldest);
  }
  confirmedDeadInstances.add(instance);
}

async function readBoundedProcText(path: string, maximumBytes: number): Promise<string | null> {
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
  ).catch((error) => {
    const code = fileCode(error);
    if (code === "ENOENT" || code === "ESRCH" || code === "EACCES" || code === "EPERM") return null;
    return null;
  });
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

export function lockOwnerKey(directory: BigIntStats, ownerName: string): string {
  return `${directory.dev}:${directory.ino}:${ownerName}`;
}

export function registerActiveLockOwner(key: string): void {
  activeLockOwners.add(key);
}

export function unregisterActiveLockOwner(key: string): void {
  activeLockOwners.delete(key);
}

export function parseLockOwnerRecord(value: unknown, expectedPid?: number): LockOwnerRecord {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid lock owner record");
  const candidate = value as Record<string, unknown>;
  const allowedKeys = new Set([
    "v",
    "pid",
    "instance",
    "startedAtMs",
    "bootId",
    "startTicks",
    "pidNs",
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
    !UUID_RE.test(candidate.instance) ||
    typeof candidate.startedAtMs !== "number" ||
    !Number.isFinite(candidate.startedAtMs) ||
    candidate.startedAtMs <= 0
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
    candidate.socket !== undefined &&
    (typeof candidate.socket !== "string" || !SOCKET_NAME_RE.test(candidate.socket))
  )
    throw new Error("Invalid lock owner record");
  return {
    v: 1,
    pid: candidate.pid,
    instance: candidate.instance,
    startedAtMs: candidate.startedAtMs,
    ...(candidate.bootId !== undefined ? { bootId: candidate.bootId } : {}),
    ...(candidate.startTicks !== undefined ? { startTicks: candidate.startTicks } : {}),
    ...(candidate.pidNs !== undefined ? { pidNs: candidate.pidNs } : {}),
    ...(candidate.socket !== undefined ? { socket: candidate.socket } : {}),
  };
}

export async function readLockOwnerFile(
  path: string,
  expectedPid: number,
): Promise<{ stat: BigIntStats; record: LockOwnerRecord | null }> {
  const before = await verifyPrivatePath(path, false);
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const start = await file.stat({ bigint: true });
    if (
      start.dev !== before.dev ||
      start.ino !== before.ino ||
      start.size > BigInt(MAX_LOCK_OWNER_BYTES)
    )
      throw new Error("Lock owner metadata changed or exceeded its limit");
    if (start.size === 0n) {
      const end = await file.stat({ bigint: true });
      const entry = await verifyPrivatePath(path, false);
      if (
        end.size !== 0n ||
        start.ctimeNs !== end.ctimeNs ||
        start.mtimeNs !== end.mtimeNs ||
        start.dev !== entry.dev ||
        start.ino !== entry.ino
      )
        throw new Error("Lock owner metadata changed while reading");
      return { stat: end, record: null };
    }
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
      throw new Error("Lock owner metadata changed while reading");
    const source = bytes.subarray(0, count);
    if (!isUtf8(source)) throw new Error("Invalid lock owner encoding");
    const parsed = JSON.parse(source.toString("utf8")) as unknown;
    return { stat: end, record: parseLockOwnerRecord(parsed, expectedPid) };
  } finally {
    await file.close();
  }
}

async function openLiveSocket(
  parentDir: string,
): Promise<{ name: string; path: string; server: Server } | null> {
  const liveDir = join(parentDir, ".live");
  await privateDirectory(liveDir);
  await verifyPrivatePath(liveDir, true);
  const name = `${randomBytes(8).toString("hex")}.sock`;
  const socketPath = join(liveDir, name);
  if (Buffer.byteLength(socketPath) > MAX_LIVE_SOCKET_PATH_BYTES) {
    await rmdir(liveDir).catch(() => {});
    return null;
  }
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.end();
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => {
        server.off("error", reject);
        resolve();
      });
    });
    await chmod(socketPath, 0o600);
    server.unref();
    return { name, path: socketPath, server };
  } catch (error) {
    await new Promise<void>((resolve) => {
      try {
        server.close(() => resolve());
      } catch {
        resolve();
      }
    });
    await unlink(socketPath).catch(() => {});
    await rmdir(liveDir).catch(() => {});
    const code = fileCode(error);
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

async function closeLiveSocket(
  parentDir: string,
  state: { path: string; server: Server } | null,
): Promise<void> {
  if (!state) return;
  await new Promise<void>((resolve) => {
    try {
      state.server.close(() => resolve());
    } catch {
      resolve();
    }
  });
  await unlink(state.path).catch(() => {});
  await rmdir(join(parentDir, ".live")).catch(() => {});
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
      await closeLiveSocket(parentDir, state);
    };
    try {
      const state = await currentEntry.promise;
      if (state) {
        currentEntry.name = state.name;
        socketName = state.name;
      }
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
  const record: LockOwnerRecord = {
    v: 1,
    pid: process.pid,
    instance: PROCESS_INSTANCE,
    startedAtMs: PROCESS_STARTED_AT_MS,
    ...(linux?.bootId ? { bootId: linux.bootId } : {}),
    ...(linux?.startTicks ? { startTicks: linux.startTicks } : {}),
    ...(linux?.pidNs ? { pidNs: linux.pidNs } : {}),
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

async function verifyPrivateSocket(parentDir: string, socketName: string): Promise<string | null> {
  const liveDir = join(parentDir, ".live");
  try {
    await verifyPrivatePath(liveDir, true);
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
  if ((info.mode & 0o077n) !== 0n || info.uid !== BigInt(process.getuid?.() ?? -1))
    throw new Error("Unsafe private storage permissions");
  return socketPath;
}

async function probeLiveSocket(
  parentDir: string,
  socketName: string,
): Promise<"alive" | "dead" | "missing" | "unverifiable"> {
  const socketPath = await verifyPrivateSocket(parentDir, socketName);
  if (!socketPath) return "missing";
  return await new Promise<"alive" | "dead" | "missing" | "unverifiable">((resolve) => {
    let settled = false;
    const finish = (status: "alive" | "dead" | "missing" | "unverifiable") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.destroy();
      resolve(status);
    };
    const client = createConnection(socketPath);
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

export async function isLockOwnerDead(
  parentDir: string,
  recordedPid: number,
  record: LockOwnerRecord | null,
  fileStat: BigIntStats,
  options: { lockKey?: string; processStartNs?: bigint } = {},
): Promise<boolean> {
  if (options.lockKey && activeLockOwners.has(options.lockKey)) return false;

  if (record !== null) {
    if (record.instance === PROCESS_INSTANCE) return false;
    if (confirmedDeadInstances.has(record.instance)) return true;

    if (record.socket) {
      const status = await probeLiveSocket(parentDir, record.socket);
      if (status === "alive") return false;
      if (status === "dead") {
        recordConfirmedDeadInstance(record.instance);
        const socketPath = await verifyPrivateSocket(parentDir, record.socket).catch(() => null);
        if (socketPath) {
          await unlink(socketPath).catch(() => {});
          await rmdir(join(parentDir, ".live")).catch(() => {});
        }
        return true;
      }
      if (status === "unverifiable") return false;
    }

    const self = await currentLinuxSelfIdentity();
    if (record.bootId && self?.bootId && record.bootId !== self.bootId) {
      recordConfirmedDeadInstance(record.instance);
      return true;
    }
    if (record.pidNs && self?.pidNs && record.pidNs !== self.pidNs) {
      // Another PID namespace cannot be probed safely via local /proc or kill(pid, 0)
      // without a live-socket ECONNREFUSED or a host reboot (different bootId).
      return false;
    }
    try {
      process.kill(recordedPid, 0);
    } catch (probe) {
      if (fileCode(probe) === "ESRCH") {
        recordConfirmedDeadInstance(record.instance);
        return true;
      }
      throw probe;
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

  try {
    process.kill(recordedPid, 0);
  } catch (probe) {
    if (fileCode(probe) === "ESRCH") return true;
    throw probe;
  }
  if (recordedPid === process.pid) {
    const startNs = options.processStartNs ?? PROCESS_START_NS;
    if (fileStat.mtimeNs < startNs) return true;
  }
  return false;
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
    try {
      await writePrivateFile(join(lock, owner), lease?.serialized ?? "", {
        mode: 0o600,
        flag: "wx",
      });
    } catch (error) {
      await rmdir(lock);
      throw error;
    }
    const ownerIdentity = await verifyPrivatePath(join(lock, owner), false);
    const activeKey = lockOwnerKey(directoryIdentity, owner);
    registerActiveLockOwner(activeKey);
    let released = false;
    return async () => {
      if (released) return;
      try {
        const directory = await verifyPrivatePath(lock, true);
        const file = await verifyPrivatePath(join(lock, owner), false);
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
        await unlink(join(lock, owner));
        await rmdir(lock);
        released = true;
        unregisterActiveLockOwner(activeKey);
      } finally {
        if (released) await lease?.release();
      }
    };
  } catch (error) {
    await lease?.release().catch(() => {});
    throw error;
  }
}
