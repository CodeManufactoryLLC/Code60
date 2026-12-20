import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { hostPlatform } from "./host.js";
import { PRIVATE_FILE_MODE } from "./modes.js";
import { privateDirectorySync } from "./storage.js";

const limit = 512 * 1024;
const invalid = () => new Error("Use an ordinary file or folder inside the capability.");
const key = (p: string) => hostPlatform().pathKey(p);
export const textDigest = (s: string) => createHash("sha256").update(s).digest("hex");
export function safeFilePart(part: string) {
  if (
    !part ||
    part === "." ||
    part === ".." ||
    part.length > 220 ||
    /[\\/:*?"<>|]|[. ]$/.test(part) ||
    Array.from(part).some((c) => c.charCodeAt(0) < 32) ||
    /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part)
  )
    throw invalid();
  return part;
}

function checkedDirectory(directory: string) {
  const st = lstatSync(directory);
  if (
    !st.isDirectory() ||
    !hostPlatform().ownedByCurrentUser(directory, st) ||
    key(realpathSync(directory)) !== key(resolve(directory))
  )
    throw invalid();
  return directory;
}

export function ensureCapabilityRoot(path: string) {
  checkedDirectory(dirname(path));
  if (!lstatSync(path, { throwIfNoEntry: false })) privateDirectorySync(path);
  checkedDirectory(path);
}

/** Resolve one component at a time. No link traversal, including at the root. */
export function capabilityDirectory(root: string, relative = "", create = false) {
  let path = checkedDirectory(root);
  for (const part of relative ? relative.split("/") : []) {
    path = join(path, safeFilePart(part));
    if (create && !lstatSync(path, { throwIfNoEntry: false })) privateDirectorySync(path);
    checkedDirectory(path);
  }
  return path;
}

function target(root: string, name: string) {
  const parts = name.split("/").map(safeFilePart);
  const leaf = safeFilePart(parts.pop() ?? "");
  return join(capabilityDirectory(root, parts.join("/")), leaf);
}

export function readCapabilityText(root: string, name: string) {
  const path = target(root, name);
  // Check the open descriptor against the directory entry before reading any bytes.
  // On Windows O_NOFOLLOW is unavailable, so reject links even if their target opened.
  let handle: number;
  try {
    handle = openSync(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" && !lstatSync(path, { throwIfNoEntry: false })) return null;
    if (code === "ENOENT" || code === "ELOOP" || code === "EISDIR") throw invalid();
    throw error;
  }
  try {
    const current = fstatSync(handle, { bigint: true });
    const entry = lstatSync(path, { bigint: true });
    if (
      !current.isFile() ||
      !entry.isFile() ||
      entry.ino !== current.ino ||
      entry.dev !== current.dev ||
      entry.nlink !== 1n ||
      current.nlink !== 1n ||
      !hostPlatform().ownedByCurrentUser(path, current) ||
      target(root, name) !== path ||
      key(realpathSync(path)) !== key(path)
    )
      throw invalid();
    if (current.size > limit) throw new Error("Open this large file in your editor.");
    const bytes = Buffer.alloc(Number(current.size));
    let used = 0;
    while (used < bytes.length) {
      const n = readSync(handle, bytes, used, bytes.length - used, null);
      if (!n) throw new Error("The file changed. Reopen it.");
      used += n;
    }
    const end = fstatSync(handle, { bigint: true });
    if (end.size !== current.size || end.ctimeNs !== current.ctimeNs)
      throw new Error("The file changed. Reopen it.");
    if (bytes.includes(0)) throw new Error("Open this file in its own application.");
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return { text, digest: textDigest(text), modified: current.mtime.toISOString() };
  } finally {
    closeSync(handle);
  }
}

export function writeCapabilityText(
  root: string,
  name: string,
  text: string,
  expected: string | null,
) {
  if (Buffer.byteLength(text) > limit || text.includes("\0"))
    throw new Error("Choose a smaller text file.");
  const path = target(root, name);
  const scratch = join(dirname(path), ".code60-" + randomUUID() + ".tmp");
  const fd = openSync(scratch, "wx", PRIVATE_FILE_MODE);
  try {
    try {
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if ((readCapabilityText(root, name)?.digest ?? null) !== expected)
      throw new Error("This file changed on disk. Compare it with your draft before saving.");
    if (expected === null) linkSync(scratch, path);
    else renameSync(scratch, path);
  } finally {
    rmSync(scratch, { force: true });
  }
}

export function listCapabilityFiles(root: string, relative: string) {
  const path = capabilityDirectory(root, relative);
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    if (!(entry.isFile() || entry.isDirectory()) || /^\.code60-.*\.tmp$/.test(entry.name))
      return [];
    try {
      const filename = join(path, safeFilePart(entry.name));
      const st = lstatSync(filename);
      if (
        !hostPlatform().ownedByCurrentUser(filename, st) ||
        !(st.isDirectory() || (st.isFile() && st.nlink === 1))
      )
        return [];
      return [
        {
          path: [relative, entry.name].filter(Boolean).join("/"),
          directory: st.isDirectory(),
          modified: st.mtime.toISOString(),
        },
      ];
    } catch {
      return [];
    }
  });
}

export function revealCapability(root: string, relative: string): Promise<void> {
  const path = capabilityDirectory(root, relative);
  const { file, args } = hostPlatform().openCommand(path);
  return new Promise((resolve, reject) =>
    execFile(file, [...args], { timeout: 10000, windowsHide: true }, (error) =>
      error ? reject(new Error("Could not open the folder in your file manager.")) : resolve(),
    ),
  );
}
export function capabilityFolderLabel() {
  const os = hostPlatform().os;
  return os === "darwin"
    ? "Open in Finder"
    : os === "win32"
      ? "Open in File Explorer"
      : "Open in file manager";
}

export function moveCapabilityFile(
  from: string,
  name: string,
  to: string,
  destination: string,
  expected: string,
) {
  const source = target(from, name),
    next = target(to, destination);
  if (readCapabilityText(from, name)?.digest !== expected)
    throw new Error("This file changed. Reopen it before moving.");
  // Exclusive link creation prevents clobbering another writer's destination.
  linkSync(source, next);
  unlinkSync(source);
}
