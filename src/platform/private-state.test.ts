import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  createPrivateDirectory,
  hostAdapterFor,
  lockPrivateState,
  privateDirectory,
  readPrivateJson,
  writePrivateJson,
} from "./index.js";
import {
  connectProbe,
  createdBeforeBoot,
  createdShowsGone,
  isLockOwnerDead,
  liveSocketAddress,
  openLiveEndpoint,
  parseLockOwnerRecord,
  systemBootStamp,
} from "./private-state.js";

/**
 * A new private directory in the system's temporary folder, by its real path. On Windows a
 * mkdtemp directory inherits the temporary folder's access list, so nothing made inside it is
 * owner-only; the port's private directory is 0700 on POSIX, as mkdtemp makes it. Six random
 * characters, as mkdtemp adds, keep socket paths made inside as short.
 */
async function privateTemporaryDirectory(prefix: string, parent: string = tmpdir()) {
  const path = join(parent, `${prefix}${randomBytes(3).toString("hex")}`);
  await createPrivateDirectory(path);
  return realpath(path);
}

/** A link to a directory without privileges: a junction on Windows, a symbolic link elsewhere. */
const DIRECTORY_LINK = process.platform === "win32" ? "junction" : "dir";

const onWindows = process.platform === "win32";
/** The address a Windows liveness endpoint listens on, for the name its owner record keeps. */
const windowsLivePipe = (socket: string) => `\\\\.\\pipe\\code60-live-${socket}`;

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
// Parents are private, as the lock requires of the directory holding its root: on Windows a
// directory made by mkdtemp inherits the temporary folder's access list.
async function fixture() {
  const parent = await privateTemporaryDirectory("code60 operation lock ");
  roots.push(parent);
  return join(parent, "operation");
}
it("fails promptly on any existing non-reclaiming operation lock and leaves stale evidence intact", async () => {
  const root = await fixture();
  await privateDirectory(root);
  const lock = join(root, ".writer");
  await mkdir(lock, { mode: 0o700 });
  const name = "owner-1000000000-00000000-0000-4000-8000-000000000001";
  await writeFile(join(lock, name), "", { mode: 0o600 });
  await expect(lockPrivateState(root, { reclaimStale: false })).rejects.toThrow(lock);
  expect(await readdir(lock)).toEqual([name]);
  expect(await readFile(join(lock, name), "utf8")).toBe("");
  const release = await lockPrivateState(root);
  await release();
  await release();
  await expect(readdir(lock)).rejects.toMatchObject({ code: "ENOENT" });
});
it.each(["owner", "directory", "extra-file"] as const)(
  "refuses to release a changed %s identity without removing evidence",
  async (change) => {
    const root = await fixture();
    const release = await lockPrivateState(root, { reclaimStale: false });
    const lock = join(root, ".writer");
    const [name] = await readdir(lock);
    expect(name).toBeTruthy();
    if (change === "directory") {
      await rename(lock, join(root, "original"));
      await mkdir(lock, { mode: 0o700 });
      await writeFile(join(lock, name as string), "", { mode: 0o600 });
    } else if (change === "owner") {
      await rename(join(lock, name as string), join(root, "original-owner"));
      await writeFile(join(lock, name as string), "", { mode: 0o600 });
    } else await writeFile(join(lock, "outside"), "preserve", { mode: 0o600 });
    await expect(release()).rejects.toThrow("ownership changed");
    expect(await readdir(lock)).toContain(name);
  },
);
it("does not allow concurrent callers to release another operation's lock", async () => {
  const root = await fixture();
  const first = await lockPrivateState(root, { reclaimStale: false });
  await expect(lockPrivateState(root, { reclaimStale: false })).rejects.toThrow(
    "No lock was reclaimed",
  );
  await first();
  const second = await lockPrivateState(root, { reclaimStale: false });
  await first();
  await expect(lockPrivateState(root, { reclaimStale: false })).rejects.toThrow(
    "No lock was reclaimed",
  );
  await second();
});
it("reclaims an orphaned empty .writer directory after the grace window while still failing closed for unknown files or non-reclaiming mode", async () => {
  const root = await fixture();
  await privateDirectory(root);
  const lock = join(root, ".writer");
  await mkdir(lock, { mode: 0o700 });
  // Non-reclaiming mode must never touch an empty lock directory.
  await expect(lockPrivateState(root, { reclaimStale: false })).rejects.toThrow(
    "No lock was reclaimed",
  );
  // Reclaiming mode recovers an empty lock left by a crash between mkdir and owner creation.
  const release = await lockPrivateState(root);
  const entries = await readdir(lock);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatch(/^owner-\d+-/);
  await release();
  await expect(readdir(lock)).rejects.toMatchObject({ code: "ENOENT" });
  // Follow-up lock acquisition succeeds cleanly after recovery.
  const followUp = await lockPrivateState(root);
  await followUp();
  // Unknown non-owner files inside .writer still fail closed.
  await mkdir(lock, { mode: 0o700 });
  await writeFile(join(lock, "stranger"), "keep", { mode: 0o600 });
  await expect(lockPrivateState(root)).rejects.toThrow(
    "Service writer ownership cannot be verified",
  );
  expect(await readdir(lock)).toEqual(["stranger"]);
});
it("writes private JSON atomically with 0600 permissions and rejects symlinked parent directories", async () => {
  const root = await fixture();
  await privateDirectory(root);
  const file = join(root, "state.json");
  await writePrivateJson(file, { version: 1 }, undefined, 4096);
  // Windows ignores the mode and keeps the file private by its directory's access list.
  if (!onWindows) expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect(hostAdapterFor(process.platform).ownerOnly(file, await lstat(file))).toBe(true);
  expect(await readPrivateJson(file, 4096)).toEqual({ version: 1 });
  await writePrivateJson(file, { version: 2 }, { version: 1 }, 4096);
  expect(await readPrivateJson(file, 4096)).toEqual({ version: 2 });
  const linkDir = join(root, "..", "symlink-dir");
  await symlink(root, linkDir, DIRECTORY_LINK);
  await expect(
    writePrivateJson(join(linkDir, "state.json"), { version: 3 }, { version: 2 }, 4096),
  ).rejects.toThrow("Unsafe private storage");
});
// A crashed owner leaves a socket file that refuses connections. A Windows pipe vanishes with its
// listener, so there a dead owner is proven by its creation stamp instead, which the owner record
// carries and test/host-platform.test.ts reclaims from a real ended process.
it.runIf(!onWindows)(
  "reclaims a crashed container lock via ECONNREFUSED even when PID equals process.pid, while refusing a live socket listener",
  async () => {
    const parent = await privateTemporaryDirectory("c60-lk-");
    roots.push(parent);
    const root = join(parent, "gateway");
    await privateDirectory(root);
    const liveDir = join(parent, ".live");
    await privateDirectory(liveDir);
    const socketName = `${randomBytes(8).toString("hex")}.sock`;
    const socketPath = join(liveDir, socketName);

    // Start a real separate process holding the Unix socket (simulating another live container
    // sharing the same volume with an identical PID namespace value).
    const holder = spawn(
      process.execPath,
      [
        "-e",
        `const net = require("node:net"); const fs = require("node:fs");
       const server = net.createServer((s) => s.end());
       server.listen(${JSON.stringify(socketPath)}, () => {
         fs.chmodSync(${JSON.stringify(socketPath)}, 0o600);
         process.stdout.write("READY\\n");
       });
       setInterval(() => {}, 60_000);`,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    try {
      await new Promise<void>((resolve, reject) => {
        holder.once("error", reject);
        holder.once("exit", (code) => reject(new Error(`Holder exited early (${code})`)));
        holder.stdout.on("data", (chunk) => {
          if (String(chunk).includes("READY")) resolve();
        });
      });

      const lock = join(root, ".writer");
      await mkdir(lock, { mode: 0o700 });
      const fakeOwnerName = `owner-${process.pid}-${randomUUID()}`;
      const ownerRecord = {
        v: 1,
        pid: process.pid,
        instance: randomUUID(),
        socket: socketName,
      };
      await writeFile(join(lock, fakeOwnerName), `${JSON.stringify(ownerRecord)}\n`, {
        mode: 0o600,
      });

      // While the holder socket is alive, lockPrivateState must refuse even though pid === process.pid.
      await expect(lockPrivateState(root)).rejects.toThrow("Service is already running");

      // SIGKILL the holder so its socket file remains on disk (ECONNREFUSED).
      holder.kill("SIGKILL");
      await new Promise<void>((resolve) => holder.once("exit", () => resolve()));

      // Now lockPrivateState reclaims the crashed lock and follow-up acquisition succeeds.
      const release = await lockPrivateState(root);
      // Double acquisition in the same process is refused while actively held.
      await expect(lockPrivateState(root)).rejects.toThrow("Service is already running");
      await release();

      const followUp = await lockPrivateState(root);
      await followUp();
      await expect(readdir(lock)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      if (holder.exitCode === null && holder.signalCode === null) holder.kill("SIGKILL");
    }
  },
);
it.runIf(process.platform === "linux")(
  "reclaims a legacy pre-start lock whose PID was reused by this process's own thread or a later process, and fails closed for an earlier process",
  async () => {
    const past = new Date(Date.now() - 3_600_000);
    const legacyLock = async (pid: number, mtime?: Date) => {
      const root = await fixture();
      await privateDirectory(root);
      const lock = join(root, ".writer");
      await mkdir(lock, { mode: 0o700 });
      const owner = join(lock, `owner-${pid}-${randomUUID()}`);
      await writeFile(owner, "", { mode: 0o600 });
      if (mtime) await utimes(owner, mtime, mtime);
      return root;
    };

    // Thread IDs share the PID space and answer kill(id, 0): PID 8 under a gateway with PID 7.
    const thread = (await readdir("/proc/self/task")).map(Number).find((id) => id !== process.pid);
    if (thread === undefined) throw new Error("This process has no other thread");
    expect(() => process.kill(thread, 0)).not.toThrow();
    await (await lockPrivateState(await legacyLock(thread, past)))();
    // The same thread ID on a lock written after this process started may be a real owner.
    await expect(lockPrivateState(await legacyLock(thread))).rejects.toThrow(
      "Service is already running",
    );

    // A process that started after this one cannot own a lock that predates this one.
    const later = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
    });
    try {
      await new Promise<void>((resolve, reject) => {
        later.once("spawn", resolve);
        later.once("error", reject);
      });
      if (later.pid === undefined) throw new Error("Child has no PID");
      // Start times have 10 ms resolution; "later" must be strictly later than this process.
      await (await lockPrivateState(await legacyLock(later.pid, past)))();
    } finally {
      later.kill("SIGKILL");
    }

    // A live process that predates this one may be the owner: never reclaimed.
    await expect(lockPrivateState(await legacyLock(process.ppid, past))).rejects.toThrow(
      "Service is already running",
    );
  },
);

it("reclaims a legacy pre-start self-PID lock (upgrading wedged alpha volumes) while preserving post-start self-PID locks and failing closed on tampered metadata", async () => {
  const root = await fixture();
  await privateDirectory(root);
  const lock = join(root, ".writer");

  // Post-start legacy 0-byte self-PID lock must NOT be reclaimed.
  await mkdir(lock, { mode: 0o700 });
  const postStart = `owner-${process.pid}-${randomUUID()}`;
  await writeFile(join(lock, postStart), "", { mode: 0o600 });
  await expect(lockPrivateState(root)).rejects.toThrow("Service is already running");

  // Pre-start legacy 0-byte self-PID lock (from a previous container run) IS reclaimed.
  const past = new Date(Date.now() - 3_600_000);
  await utimes(join(lock, postStart), past, past);
  const release = await lockPrivateState(root);
  await release();

  // Malformed JSON or mismatched PID in owner file fails closed.
  await mkdir(lock, { mode: 0o700 });
  const badOwner = `owner-${process.pid}-${randomUUID()}`;
  await writeFile(join(lock, badOwner), "{not-json", { mode: 0o600 });
  await expect(lockPrivateState(root)).rejects.toThrow("ownership cannot be verified");
  await rm(lock, { recursive: true, force: true });

  // Socket traversal name fails closed.
  await mkdir(lock, { mode: 0o700 });
  await writeFile(
    join(lock, badOwner),
    JSON.stringify({
      v: 1,
      pid: process.pid,
      instance: randomUUID(),
      socket: "../escape.sock",
    }),
    { mode: 0o600 },
  );
  await expect(lockPrivateState(root)).rejects.toThrow("ownership cannot be verified");
  await rm(lock, { recursive: true, force: true });

  // Non-reclaiming mode never creates a .live directory.
  const nonReclaimRoot = await fixture();
  await privateDirectory(nonReclaimRoot);
  const nrRelease = await lockPrivateState(nonReclaimRoot, { reclaimStale: false });
  await expect(readdir(join(dirname(nonReclaimRoot), ".live"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await nrRelease();

  // Unsafe socket permissions fail closed. Windows liveness endpoints are pipes, not files.
  if (onWindows) return;
  const shortParent = await privateTemporaryDirectory("c60-us-");
  roots.push(shortParent);
  const shortRoot = join(shortParent, "gw");
  await privateDirectory(shortRoot);
  const liveDir = join(shortParent, ".live");
  await privateDirectory(liveDir);
  const sockName = `${randomBytes(8).toString("hex")}.sock`;
  const sockPath = join(liveDir, sockName);
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(sockPath, resolve));
  await chmod(sockPath, 0o666);
  try {
    const shortLock = join(shortRoot, ".writer");
    await mkdir(shortLock, { mode: 0o700 });
    await writeFile(
      join(shortLock, badOwner),
      JSON.stringify({
        v: 1,
        pid: process.pid,
        instance: randomUUID(),
        socket: sockName,
      }),
      { mode: 0o600 },
    );
    await expect(lockPrivateState(shortRoot)).rejects.toThrow("Unsafe private storage");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
it("completes liveness socket teardown promptly even when a peer uses allowHalfOpen", async () => {
  // A short POSIX path keeps the socket within the platform's address limit.
  const parent = await privateTemporaryDirectory("c60-ho-", onWindows ? tmpdir() : "/tmp");
  roots.push(parent);
  const root = join(parent, "gw");
  const release = await lockPrivateState(root);
  let path: string;
  if (onWindows) {
    // The endpoint is a pipe, named by the socket name in this owner's record.
    const [owner] = await readdir(join(root, ".writer"));
    const record = JSON.parse(await readFile(join(root, ".writer", owner as string), "utf8")) as {
      socket: string;
    };
    path = windowsLivePipe(record.socket);
  } else {
    const liveEntries = await readdir(join(parent, ".live"));
    expect(liveEntries).toHaveLength(1);
    path = join(parent, ".live", liveEntries[0] as string);
  }
  const client = createConnection({ path, allowHalfOpen: true });
  client.on("error", () => {});
  await new Promise<void>((resolve) => client.once("connect", resolve));
  const started = performance.now();
  await release();
  expect(performance.now() - started).toBeLessThan(500);
  client.destroy();
});
it.runIf(process.platform === "linux")(
  "proves liveness for long state paths so a foreign PID namespace owner is reclaimed only once dead",
  async () => {
    // Development containers keep state under long checkout paths in a retained volume, and each
    // container has a new PID namespace, so the liveness socket is the only usable evidence.
    const base = await privateTemporaryDirectory("c60-long-");
    roots.push(base);
    const parent = join(base, "a".repeat(60), "b".repeat(40));
    const root = join(parent, "gateway");
    const liveDir = join(parent, ".live");
    const socketName = `${randomBytes(8).toString("hex")}.sock`;
    expect(Buffer.byteLength(join(liveDir, socketName))).toBeGreaterThan(108);

    // The current process records a socket even though the absolute path exceeds sun_path.
    const own = await lockPrivateState(root);
    const [ownerName] = await readdir(join(root, ".writer"));
    const ownRecord = JSON.parse(
      await readFile(join(root, ".writer", ownerName as string), "utf8"),
    ) as { socket?: string };
    expect(ownRecord.socket).toMatch(/^[a-f0-9]{16}\.sock$/);
    expect(await readdir(liveDir)).toEqual([ownRecord.socket]);
    await own();
    expect(await readdir(liveDir)).toEqual([]);

    // A separate process (standing in for an older container) binds through its own pinned
    // directory descriptor and records a PID namespace this process cannot inspect.
    const holder = spawn(
      process.execPath,
      [
        "-e",
        `const net = require("node:net"); const fs = require("node:fs");
         const fd = fs.openSync(${JSON.stringify(liveDir)}, "r");
         const server = net.createServer((s) => s.end());
         server.listen("/proc/self/fd/" + fd + "/" + ${JSON.stringify(socketName)}, () => {
           fs.chmodSync(${JSON.stringify(join(liveDir, socketName))}, 0o600);
           process.stdout.write("READY\\n");
         });`,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    try {
      await new Promise<void>((resolve, reject) => {
        holder.once("error", reject);
        holder.once("exit", (code) => reject(new Error(`Holder exited early (${code})`)));
        holder.stdout.on("data", (chunk) => {
          if (String(chunk).includes("READY")) resolve();
        });
      });
      const lock = join(root, ".writer");
      await mkdir(lock, { mode: 0o700 });
      const foreign = { v: 1, pid: 1995, instance: randomUUID(), pidNs: "pid:[1]" };
      const ownerPath = join(lock, `owner-1995-${randomUUID()}`);

      // Without socket evidence a foreign namespace owner is never presumed dead.
      await writeFile(ownerPath, `${JSON.stringify(foreign)}\n`, { mode: 0o600 });
      await expect(lockPrivateState(root)).rejects.toThrow("Service is already running");

      // A live socket in another namespace is still respected.
      await writeFile(ownerPath, `${JSON.stringify({ ...foreign, socket: socketName })}\n`, {
        mode: 0o600,
      });
      await expect(lockPrivateState(root)).rejects.toThrow("Service is already running");

      // Once that owner is gone (its socket file remains, refusing connections) it is reclaimed.
      holder.kill("SIGKILL");
      await new Promise<void>((resolve) => holder.once("exit", () => resolve()));
      const release = await lockPrivateState(root);
      await release();
      await expect(readdir(lock)).rejects.toMatchObject({ code: "ENOENT" });

      // Follow-up acquisition on the same long-path root records and tears down a fresh socket.
      const followUp = await lockPrivateState(root);
      const [followName] = await readdir(lock);
      const followRecord = JSON.parse(await readFile(join(lock, followName as string), "utf8")) as {
        socket?: string;
      };
      expect(followRecord.socket).toMatch(/^[a-f0-9]{16}\.sock$/);
      expect(await readdir(liveDir)).toContain(followRecord.socket);
      await followUp();
      expect(await readdir(liveDir)).not.toContain(followRecord.socket);
      await expect(readdir(lock)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      if (holder.exitCode === null && holder.signalCode === null) holder.kill("SIGKILL");
    }
  },
);
it.runIf(process.platform === "linux")(
  "pins a long .live path through /proc only while its identity matches the verified directory",
  async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), "c60-alias-")));
    roots.push(base);
    const liveDir = join(base, "a".repeat(60), "b".repeat(40), ".live");
    await privateDirectory(liveDir);
    const socketName = `${randomBytes(8).toString("hex")}.sock`;
    expect(Buffer.byteLength(join(liveDir, socketName))).toBeGreaterThan(108);
    const verified = await stat(liveDir, { bigint: true });

    // A directory replaced after verification is refused, and the pinned handle is released.
    const replaced = Object.assign(Object.create(verified), { ino: verified.ino + 1n });
    await expect(liveSocketAddress(liveDir, socketName, replaced)).rejects.toThrow(
      "Unsafe private storage",
    );

    // The verified directory gets a short alias through its pinned descriptor.
    const target = await liveSocketAddress(liveDir, socketName, verified);
    expect(target?.address).toMatch(/^\/proc\/self\/fd\/\d+\/[a-f0-9]{16}\.sock$/);
    await target?.directory?.close();
  },
);

it("listens on an endpoint that exists only while listened on, as a Windows pipe does", async () => {
  const directory = await mkdtemp(join(tmpdir(), "c60-endpoint-"));
  roots.push(directory);
  // A Windows named pipe, or a socket file elsewhere, which also disappears with its listener.
  const address =
    process.platform === "win32"
      ? `\\\\.\\pipe\\code60-test-${randomBytes(8).toString("hex")}`
      : join(directory, "e.sock");
  const endpoint = await openLiveEndpoint("e.sock", address);
  expect(endpoint?.name).toBe("e.sock");
  expect(await connectProbe(address)).toBe("alive");
  // An address someone else listens on is not taken over, and they keep it.
  expect(await openLiveEndpoint("e.sock", address)).toBeNull();
  expect(await connectProbe(address)).toBe("alive");
  await new Promise<void>((resolve) => endpoint?.server.close(() => resolve()));
  expect(await connectProbe(address)).toBe("missing");
  // A socket address that cannot exist yields no endpoint, reported or as an error: owners then
  // stay unverifiable, never presumed dead.
  if (process.platform !== "win32") {
    const impossible = await openLiveEndpoint("e.sock", join(directory, "missing", "e.sock")).catch(
      () => null,
    );
    expect(impossible).toBeNull();
  }
});

it("treats an owner as gone only when its creation stamp proves it", async () => {
  /** A recorded owner process identifier; nothing here runs as it. */
  const pid = 4321;
  const stamped = { created: "134406576533643195" };
  expect(await createdShowsGone({}, pid, async () => null)).toBe(false);
  expect(await createdShowsGone(stamped, pid, async () => null)).toBe(true);
  expect(await createdShowsGone(stamped, pid, async () => "134406576533643196")).toBe(true);
  expect(await createdShowsGone(stamped, pid, async () => stamped.created)).toBe(false);
  expect(await createdShowsGone(stamped, pid, async () => undefined)).toBe(false);
  expect(
    await createdShowsGone(stamped, pid, async () => {
      throw new Error("helper unavailable");
    }),
  ).toBe(false);
  const record = { v: 1, pid, instance: randomUUID(), ...stamped };
  expect(parseLockOwnerRecord(record, pid)).toEqual(record);
  for (const created of ["0", "12x", 12, ""])
    expect(() => parseLockOwnerRecord({ ...record, created }, pid), String(created)).toThrow(
      "Invalid lock owner record",
    );
});

it("works out the last start as a FILETIME and judges owner stamps against it", () => {
  // 2026-12-07T20:09:47Z, an hour of uptime before 21:09:47Z.
  const boot = systemBootStamp(Date.UTC(2026, 11, 7, 21, 9, 47), 3600);
  expect(boot).toBe(BigInt(Date.UTC(2026, 11, 7, 20, 9, 47)) * 10_000n + 116_444_736_000_000_000n);
  const minute = 60n * 10_000_000n;
  expect(createdBeforeBoot({}, boot)).toBe(false);
  expect(createdBeforeBoot({ created: String(boot - 2n * minute) }, boot)).toBe(true);
  // Within a minute of the start, rounding could hide which came first: the owner may be live.
  expect(createdBeforeBoot({ created: String(boot - minute / 2n) }, boot)).toBe(false);
  expect(createdBeforeBoot({ created: String(boot + minute) }, boot)).toBe(false);
  // By default a stamp is judged against this machine's own start; one a year older predates it.
  const year = 365n * 24n * 60n * minute;
  expect(createdBeforeBoot({ created: String(systemBootStamp() - year) })).toBe(true);
  expect(createdBeforeBoot({ created: String(systemBootStamp() + minute) })).toBe(false);
});

it("treats an owner whose process identifier refuses a signal as present, never as an error", async () => {
  const parent = await privateTemporaryDirectory("c60-denied-owner-");
  roots.push(parent);
  const evidence = join(parent, "evidence");
  await writeFile(evidence, "");
  const fileStat = await lstat(evidence, { bigint: true });
  // A process ID now held by a process this account may not signal, as Windows can reassign one.
  const pid = 0x7ffffff0;
  vi.spyOn(process, "kill").mockImplementation(() => {
    throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
  });
  const record = {
    v: 1 as const,
    pid,
    instance: randomUUID(),
    socket: `${randomBytes(8).toString("hex")}.sock`,
  };
  // No creation stamp: nothing proves the owner ended, so the lock stays held.
  await expect(isLockOwnerDead(parent, pid, record, fileStat)).resolves.toBe(false);
  await expect(isLockOwnerDead(parent, pid, null, fileStat)).resolves.toBe(false);
});
