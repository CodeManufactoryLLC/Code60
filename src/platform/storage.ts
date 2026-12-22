import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { appendFile, rename, writeFile } from "node:fs/promises";
import { hostPlatform, runningAdapter } from "./host.js";
import { PRIVATE_DIRECTORY_MODE } from "./modes.js";

// Private storage is private by its directory. A directory made here lets only this user (and the
// operating system) in, and files created inside it inherit that: POSIX through the 0700 mode of
// the directory and the 0600 mode each file asks for, Windows through the directory's protected,
// inheritable access list.

export async function privateDirectory(path: string): Promise<void> {
  await runningAdapter().makePrivateDirectory(path);
}

/** Create exclusively; never replace an existing directory. */
export async function createPrivateDirectory(path: string): Promise<void> {
  await runningAdapter().makePrivateDirectory(path, { exclusive: true });
}

export function privateDirectorySync(path: string): void {
  runningAdapter().makePrivateDirectorySync(path);
}

/**
 * Makes a private directory in a folder other users may write to, such as `/tmp`. It is created
 * new, never through a link, and one already there is used only when it is a real directory of
 * this user that no one else can enter: another user could have put anything else in its place.
 */
export function claimPrivateDirectorySync(path: string): void {
  const host = runningAdapter();
  if (hostPlatform().os === "win32") {
    host.makePrivateDirectorySync(path);
    return;
  }
  try {
    mkdirSync(path, { mode: PRIVATE_DIRECTORY_MODE });
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const info = lstatSync(path);
  if (!info.isDirectory() || !host.ownedByCurrentUser(path, info) || !host.ownerOnly(path, info))
    throw new Error("Unsafe private storage permissions");
}

export function createPrivateFileSync(path: string): void {
  writeFileSync(path, "", { mode: 0o600, flag: "wx" });
}

export function verifyPrivateSync(path: string): void {
  const info = lstatSync(path);
  const host = runningAdapter();
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    info.nlink !== 1 ||
    !host.ownerOnly(path, info) ||
    !host.ownedByCurrentUser(path, info)
  )
    throw new Error("Unsafe private storage permissions");
}

export async function writePrivateFile(
  path: string,
  data: string,
  options: { mode: number; flag: "wx" },
): Promise<void> {
  await writeFile(path, data, options);
}

export async function appendPrivateFile(
  path: string,
  data: string,
  options: { mode: number },
): Promise<void> {
  await appendFile(path, data, options);
}

export async function renameFile(from: string, to: string): Promise<void> {
  await rename(from, to);
}

/**
 * Replace atomically; never delete the destination before renaming. A caller that injects its
 * file system passes its own rename, and the host still does the replacing with it: on Windows
 * a rename is refused while anything has either file open, this process's own reads included,
 * and only the host waits that out.
 */
export async function atomicReplace(
  from: string,
  to: string,
  replace?: (from: string, to: string, timeoutMs?: number) => Promise<void>,
): Promise<void> {
  await runningAdapter().replaceFile(
    from,
    to,
    replace ? { rename: (source, target) => replace(source, target) } : {},
  );
}
