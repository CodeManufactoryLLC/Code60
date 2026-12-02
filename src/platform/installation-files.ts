import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { runningAdapter } from "./host.js";
import { PRIVATE_FILE_MODE, SHARED_EXECUTABLE_MODE } from "./modes.js";

export const installationFileCode = (error: unknown) => (error as NodeJS.ErrnoException)?.code;
export interface FileIdentity {
  dev: string;
  ino: string;
  mode: number;
  size: number;
  hash: string;
}
/** The POSIX sticky bit: others may add entries to the directory but not replace anyone's. */
const STICKY = 0o1000;
/** POSIX set-user and set-group bits, which no installation file may carry. */
const SET_ID = 0o6000;
const has = (mode: number | bigint, bits: number) => (BigInt(mode) & BigInt(bits)) !== 0n;

export function absoluteInstallationPath(path: string) {
  if (!isAbsolute(path) || /[\0\r\n]/.test(path))
    throw new Error("Installation paths must be safe absolute paths");
  return resolve(path);
}
/**
 * Checks `path` and every directory above it: none may be changeable by someone other than its
 * owner and the system's administrators, except a sticky directory, where others can only add.
 * With `create`, a missing `path` is made inside a parent this user owns; with `privateMode` it
 * must be, or is made, private to this user.
 */
export async function installationDirectory(
  path: string,
  create = false,
  privateMode = false,
): Promise<void> {
  path = absoluteInstallationPath(path);
  if (dirname(path) === path) return;
  await installationDirectory(dirname(path), false);
  const host = runningAdapter();
  let info = await lstat(path).catch((error: unknown) => {
    if (installationFileCode(error) !== "ENOENT") throw error;
    return null;
  });
  if (!info && create) {
    const parent = await lstat(dirname(path));
    if (!host.ownedByCurrentUser(dirname(path), parent))
      throw new Error("Refusing to write a root-owned or foreign directory");
    const made = privateMode
      ? host.makePrivateDirectory(path, { exclusive: true })
      : mkdir(path, { mode: SHARED_EXECUTABLE_MODE });
    await made.catch((error: unknown) => {
      if (installationFileCode(error) !== "EEXIST") throw error;
    });
    info = await lstat(path);
  }
  if (
    !info?.isDirectory() ||
    info.isSymbolicLink() ||
    (host.othersCanWrite(path, info) && !has(info.mode, STICKY))
  )
    throw new Error("Unsafe installation directory");
  if (privateMode && (!host.ownedByCurrentUser(path, info) || !host.ownerOnly(path, info)))
    throw new Error("Unsafe private installation permissions");
}
export async function createInstallationParents(path: string, privateMode = false) {
  const full = absoluteInstallationPath(path);
  const missing: string[] = [];
  let current = full;
  while (
    !(await lstat(current).catch((error: unknown) => {
      if (installationFileCode(error) !== "ENOENT") throw error;
      return null;
    }))
  ) {
    missing.push(current);
    current = dirname(current);
  }
  await installationDirectory(current);
  for (const directory of missing.reverse())
    await installationDirectory(directory, true, privateMode);
  await installationDirectory(full, false, privateMode);
}
export async function installationSnapshot(
  path: string,
  maximum = 1024 * 1024,
  privateMode = false,
): Promise<{ text: string; identity: FileIdentity } | null> {
  await installationDirectory(dirname(path));
  const host = runningAdapter();
  const file = await host.openNoFollow(path, constants.O_RDONLY).catch((error: unknown) => {
    if (installationFileCode(error) === "ENOENT") return null;
    if (installationFileCode(error) === "ELOOP") throw new Error("Unsafe installation file link");
    throw error;
  });
  if (!file) return null;
  try {
    const start = await file.stat({ bigint: true });
    if (
      !start.isFile() ||
      start.nlink !== 1n ||
      !host.ownedByCurrentUser(path, start) ||
      start.size > BigInt(maximum) ||
      has(start.mode, SET_ID | STICKY) ||
      host.othersCanWrite(path, start) ||
      (privateMode && !host.ownerOnly(path, start))
    )
      throw new Error("Unsafe installation file ownership, size or permissions");
    const bytes = Buffer.alloc(Number(start.size) + 1);
    let size = 0;
    while (size < bytes.length) {
      const part = await file.read(bytes, size, bytes.length - size, size);
      if (!part.bytesRead) break;
      size += part.bytesRead;
    }
    const after = await file.stat({ bigint: true });
    const entry = await lstat(path, { bigint: true });
    if (
      size !== Number(start.size) ||
      after.ctimeNs !== start.ctimeNs ||
      after.mtimeNs !== start.mtimeNs ||
      entry.dev !== start.dev ||
      entry.ino !== start.ino
    )
      throw new Error("Installation file changed");
    const data = bytes.subarray(0, size);
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
    return {
      text,
      identity: {
        dev: String(start.dev),
        ino: String(start.ino),
        mode: Number(start.mode) & 0o777,
        size,
        hash: createHash("sha256").update(data).digest("hex"),
      },
    };
  } finally {
    await file.close();
  }
}
export async function writeInstallationFile(
  path: string,
  text: string,
  previous: FileIdentity | null,
  mode = PRIVATE_FILE_MODE,
  maximum = 1024 * 1024,
) {
  if (
    !Number.isSafeInteger(maximum) ||
    maximum < 1 ||
    maximum > 64 * 1024 ** 2 ||
    Buffer.byteLength(text) > maximum
  )
    throw new Error("Installation file exceeds its explicit size bound");
  await installationDirectory(dirname(path));
  const host = runningAdapter();
  if (!host.ownedByCurrentUser(dirname(path), await lstat(dirname(path))))
    throw new Error("Refusing to edit a foreign directory");
  const verify = async () => {
    const actual = await installationSnapshot(path, maximum);
    if (JSON.stringify(actual?.identity ?? null) !== JSON.stringify(previous))
      throw new Error("Installation file changed since preview");
  };
  await verify();
  const temporary = join(dirname(path), `.code60-${randomUUID()}.tmp`);
  try {
    const file = await host.openNoFollow(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
      { mode },
    );
    try {
      await file.chmod(mode);
      await file.writeFile(text);
      await file.sync();
    } finally {
      await file.close();
    }
    await verify();
    await host.replaceFile(temporary, path);
    await syncInstallationDirectory(dirname(path));
  } finally {
    await unlink(temporary).catch((error: unknown) => {
      if (installationFileCode(error) !== "ENOENT") throw error;
    });
  }
  return (await installationSnapshot(path, maximum))?.identity as FileIdentity;
}
export async function syncInstallationDirectory(path: string) {
  await runningAdapter().syncDirectory(path);
}

export async function removeOwnedInstallationFile(
  path: string,
  identity: { dev: bigint; ino: bigint },
) {
  const current = await lstat(path, { bigint: true });
  if (
    !current.isFile() ||
    !runningAdapter().ownedByCurrentUser(path, current) ||
    current.dev !== identity.dev ||
    current.ino !== identity.ino
  )
    throw Error("Staging ownership changed; preserved uncertain file");
  await unlink(path);
}
