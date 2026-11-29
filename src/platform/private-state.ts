import { isUtf8 } from "node:buffer";
import { randomUUID } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { lstat, open, readdir, rmdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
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
  if ((info.mode & 0o077n) !== 0n)
    throw new Error(
      directory
        ? "Unsafe private storage permissions: directory must be private to the owner (run chmod 700)."
        : "Unsafe private storage permissions: file must be private to the owner (run chmod 600).",
    );
  if (info.uid !== BigInt(process.getuid?.() ?? -1))
    throw new Error("Unsafe private storage permissions: path must be owned by the current user.");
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

/** Conservative ownership: PID reuse or inaccessible ownership never authorizes takeover. */
export async function lockPrivateState(
  root: string,
  options: { reclaimStale?: boolean } = {},
): Promise<() => Promise<void>> {
  for (const path of [dirname(root), root]) {
    await privateDirectory(path);
    await verifyPrivatePath(path, true);
  }
  const lock = join(root, ".writer");
  const owner = `owner-${process.pid}-${randomUUID()}`;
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
      await verifyPrivatePath(join(lock, name), false);
      try {
        process.kill(Number(match[1]), 0);
        throw new Error("Service is already running");
      } catch (probe) {
        if (fileCode(probe) !== "ESRCH") throw probe;
      }
      await unlink(join(lock, name));
      await rmdir(lock);
    }
  }
  const directoryIdentity = await verifyPrivatePath(lock, true);
  try {
    await writePrivateFile(join(lock, owner), "", { mode: 0o600, flag: "wx" });
  } catch (error) {
    await rmdir(lock);
    throw error;
  }
  const ownerIdentity = await verifyPrivatePath(join(lock, owner), false);
  let released = false;
  return async () => {
    if (released) return;
    const directory = await verifyPrivatePath(lock, true);
    const file = await verifyPrivatePath(join(lock, owner), false);
    if (
      directory.dev !== directoryIdentity.dev ||
      directory.ino !== directoryIdentity.ino ||
      file.dev !== ownerIdentity.dev ||
      file.ino !== ownerIdentity.ino ||
      file.ctimeNs !== ownerIdentity.ctimeNs ||
      file.size !== 0n ||
      (await readdir(lock)).join(",") !== owner
    )
      throw new Error("Service operation lock ownership changed; preserved the lock");
    await unlink(join(lock, owner));
    await rmdir(lock);
    released = true;
  };
}
