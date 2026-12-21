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
import { isWindowsFileName } from "./host-win32.js";
import { PRIVATE_FILE_MODE } from "./modes.js";
import { privateDirectorySync } from "./storage.js";

const limit = 512 * 1024;
const invalid = () => new Error("Use an ordinary file or folder inside the capability.");
const key = (p: string) => hostPlatform().pathKey(p);
export const textDigest = (s: string) => createHash("sha256").update(s).digest("hex");
// Atomic writes use a UUID v4 in the destination directory. Reserve that
// exact shape for every operation, including folder creation and move targets.
const scratchName =
  /^\.code60-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.tmp$/i;
/** Code60-generated names must remain portable and fit the attachment contract. */
export function safeFilePart(part: string) {
  if (part.length > 220 || scratchName.test(part) || !isWindowsFileName(part)) throw invalid();
  return part;
}

/** Preserve native path components verbatim. The forward slash in the
 * wire format is always a separator, even on Windows. */
function nativeFilePart(part: string) {
  if (!hostPlatform().isFileName(part) || scratchName.test(part)) throw invalid();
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
    path = join(path, nativeFilePart(part));
    if (create && !lstatSync(path, { throwIfNoEntry: false })) privateDirectorySync(path);
    checkedDirectory(path);
  }
  return path;
}

function target(root: string, name: string) {
  const parts = name.split("/").map(nativeFilePart);
  const leaf = parts.pop();
  if (!leaf) throw invalid();
  return join(capabilityDirectory(root, parts.join("/")), leaf);
}

function withCapabilityFile<T>(
  root: string,
  name: string,
  visit: (handle: number, size: number, modified: string) => T,
) {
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
    const result = visit(handle, Number(current.size), current.mtime.toISOString());
    const end = fstatSync(handle, { bigint: true });
    if (end.size !== current.size || end.ctimeNs !== current.ctimeNs)
      throw new Error("The file changed. Reopen it.");
    return result;
  } finally {
    closeSync(handle);
  }
}

/** Scan a single validated descriptor. Decode across page boundaries and
 * fingerprint every byte, even when the caller keeps just one page. */
export function scanCapabilityText(
  root: string,
  name: string,
  visit: (text: string, page: number) => void,
  bounded = false,
) {
  return withCapabilityFile(root, name, (handle, size, modified) => {
    if (bounded && size > limit) throw new Error("Open this large file in your editor.");
    const bytes = Buffer.alloc(Math.min(size, limit));
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const hash = createHash("sha256");
    let remaining = size;
    let pages = 0;
    do {
      const chunk = bytes.subarray(0, Math.min(remaining, limit));
      let used = 0;
      while (used < chunk.length) {
        const n = readSync(handle, chunk, used, chunk.length - used, null);
        if (!n) throw new Error("The file changed. Reopen it.");
        used += n;
      }
      if (chunk.includes(0)) throw new Error("Open this file in its own application.");
      hash.update(chunk);
      remaining -= chunk.length;
      visit(decoder.decode(chunk, { stream: remaining > 0 }), pages++);
    } while (remaining);
    return { digest: hash.digest("hex"), modified, pages };
  });
}

export function readCapabilityText(root: string, name: string) {
  let text = "";
  const info = scanCapabilityText(
    root,
    name,
    (body) => {
      text = body;
    },
    true,
  );
  return info && { text, digest: info.digest, modified: info.modified };
}

/** Stage a checked project descriptor beside the capability directories. It
 * stays outside every searchable folder until validation and commit. */
export function stageCapabilityFile(
  root: string,
  source: number,
  size: number,
  cleanup: DisposableStack,
) {
  ensureCapabilityRoot(root);
  const name = ".code60-import-" + randomUUID() + ".tmp";
  const path = target(root, name);
  const fd = openSync(path, "wx", PRIVATE_FILE_MODE);
  cleanup.defer(() => rmSync(path, { force: true }));
  try {
    const buffer = Buffer.alloc(Math.min(size, limit));
    for (let offset = 0; offset < size; ) {
      const n = readSync(source, buffer, 0, Math.min(size - offset, buffer.length), offset);
      if (!n) throw new Error("This project file changed. Try again.");
      writeFileSync(fd, buffer.subarray(0, n));
      offset += n;
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return {
    name,
    install(folder: string, filename: string, expected: string | null, digest: string) {
      if (scanCapabilityText(root, name, () => {})?.digest !== digest)
        throw new Error("This project copy changed. Try again.");
      installCopy(path, folder, filename, expected);
      if (expected === null) unlinkSync(path);
    },
  };
}

function installCopy(scratch: string, root: string, name: string, expected: string | null) {
  const path = target(root, name);
  if ((scanCapabilityText(root, name, () => {})?.digest ?? null) !== expected)
    throw new Error("This file changed on disk. Compare it with your draft before saving.");
  if (expected === null) linkSync(scratch, path);
  else renameSync(scratch, path);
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
    installCopy(scratch, root, name, expected);
  } finally {
    rmSync(scratch, { force: true });
  }
}

export function listCapabilityFiles(root: string, relative: string) {
  const path = capabilityDirectory(root, relative);
  let incomplete = false;
  const entries = readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    if (!(entry.isFile() || entry.isDirectory()) || scratchName.test(entry.name)) return [];
    try {
      const filename = join(path, nativeFilePart(entry.name));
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
      incomplete = true;
      return [];
    }
  });
  return { entries, incomplete };
}

export function revealCapability(
  root: string,
  relative: string,
  selectFile = false,
): Promise<void> {
  if (selectFile && !withCapabilityFile(root, relative, () => true)) throw invalid();
  const path = selectFile ? target(root, relative) : capabilityDirectory(root, relative);
  const select = selectFile && hostPlatform().os === "darwin";
  const command = hostPlatform().openCommand(selectFile && !select ? dirname(path) : path);
  const file = command.file;
  const args = select ? ["-R", ...command.args] : command.args;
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
  attachments: readonly string[],
) {
  const source = target(from, name),
    next = target(to, destination);
  if (readCapabilityText(from, name)?.digest !== expected)
    throw new Error("This file changed. Reopen it before moving.");
  // Let the volume resolve case, Unicode and other aliases. Equal content
  // alone does not make a separate copy an Intent attachment.
  const sourceStat = lstatSync(source, { bigint: true });
  for (const attachment of attachments) {
    const entry = lstatSync(target(from, attachment), { bigint: true, throwIfNoEntry: false });
    if (entry && entry.dev === sourceStat.dev && entry.ino === sourceStat.ino)
      throw new Error("Remove this attachment from Intent before moving it.");
  }
  // Exclusive link creation prevents clobbering another writer's destination.
  linkSync(source, next);
  unlinkSync(source);
}
