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
  const before = lstatSync(path, { throwIfNoEntry: false });
  if (!before) return null;
  if (
    !before.isFile() ||
    before.nlink !== 1 ||
    !hostPlatform().ownedByCurrentUser(path, before) ||
    key(realpathSync(path)) !== key(path)
  )
    throw invalid();
  if (before.size > limit) throw new Error("Open this large file in your editor.");
  const handle = openSync(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const current = fstatSync(handle);
    if (
      !current.isFile() ||
      before.ino !== current.ino ||
      before.dev !== current.dev ||
      current.nlink !== 1 ||
      current.size > limit ||
      target(root, name) !== path
    )
      throw invalid();
    const bytes = Buffer.alloc(current.size);
    let used = 0;
    while (used < bytes.length) {
      const n = readSync(handle, bytes, used, bytes.length - used, null);
      if (!n) throw new Error("The file changed. Reopen it.");
      used += n;
    }
    const end = fstatSync(handle);
    if (end.size !== current.size || end.ctimeMs !== current.ctimeMs)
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
