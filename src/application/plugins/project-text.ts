import { constants, type Stats } from "node:fs";
import { type FileHandle, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { hostPlatform } from "../../platform/index.js";

/** Shown when a file is not UTF-8 text, or holds a NUL byte. */
const NOT_TEXT = "Only text files can be attached";
const UNREADABLE = "This file cannot be read";

const inside = (root: string, target: string): boolean => {
  const path = relative(root, target);
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
};

const sameFile = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;

/** The real path of `relativePath`, refused unless it is a regular file inside `root`. */
async function containedFile(
  root: string,
  relativePath: string,
): Promise<{ path: string; stats: Stats }> {
  let path: string;
  try {
    path = await realpath(resolve(root, relativePath));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new Error(`There is no file at ${relativePath} in the project folder`);
    throw new Error(UNREADABLE);
  }
  if (!inside(root, path)) throw new Error("Choose a file inside the project folder");
  let stats: Stats;
  try {
    stats = await stat(path);
  } catch {
    throw new Error(UNREADABLE);
  }
  if (stats.isDirectory()) throw new Error("Choose a file, not a folder");
  if (!stats.isFile()) throw new Error(NOT_TEXT);
  return { path, stats };
}

async function readUpTo(file: FileHandle, maxBytes: number): Promise<Buffer> {
  // Read one byte more than allowed, in case the file grew after `stat`.
  const buffer = Buffer.alloc(maxBytes + 1);
  let length = 0;
  while (length < buffer.length) {
    const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
    if (bytesRead === 0) break;
    length += bytesRead;
  }
  if (length > maxBytes)
    throw new Error(
      `This file is larger than ${maxBytes.toLocaleString("en-US")} bytes, the most a file can be`,
    );
  return buffer.subarray(0, length);
}

/**
 * The UTF-8 text of `relativePath` inside the `project` folder. Both are resolved to real paths,
 * so a symlink that leads out of the project is refused like a path that does. Only a regular
 * file is opened, and the opened file must be the one that was checked: a folder swapped for a
 * symlink in between is refused. Larger inputs require a streaming capture on the same checked descriptor.
 */
export async function readProjectText(
  project: string,
  relativePath: string,
  maxBytes: number,
  captureLarge?: (descriptor: number, size: number) => string,
): Promise<string> {
  let root: string;
  try {
    root = await realpath(project);
  } catch {
    throw new Error("The project folder cannot be read");
  }
  // Reject non-native components before resolution. In particular Win32
  // may silently strip a trailing space or dot and open a different file.
  const parts = relativePath.replaceAll(sep, "/").split("/");
  if (
    parts.at(-1) === "." ||
    parts.some((part) => part !== "." && !hostPlatform().isFileName(part))
  )
    throw new Error("Choose a file inside the project folder");
  const checked = await containedFile(root, relativePath);
  let file: FileHandle;
  try {
    // Never waits on a named pipe or device, and refuses a link swapped in at the last step.
    file = await hostPlatform().openNoFollow(checked.path, constants.O_RDONLY);
  } catch {
    throw new Error(UNREADABLE);
  }
  try {
    const opened = await file.stat();
    // The path is checked again after opening, so the open file is the contained one.
    const again = await containedFile(root, relativePath);
    if (!opened.isFile() || !sameFile(opened, checked.stats) || !sameFile(opened, again.stats))
      throw new Error("This file changed while it was read. Try again.");
    if (opened.size > maxBytes && captureLarge) {
      const text = captureLarge(file.fd, opened.size);
      const end = await file.stat();
      if (end.size !== opened.size || end.ctimeMs !== opened.ctimeMs)
        throw new Error("This file changed while it was read. Try again.");
      return text;
    }
    if (opened.size > maxBytes)
      throw new Error(
        `This file is ${opened.size.toLocaleString("en-US")} bytes; a file can be at most ${maxBytes.toLocaleString("en-US")} bytes`,
      );
    const bytes = await readUpTo(file, maxBytes);
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      throw new Error(NOT_TEXT);
    }
    if (text.includes("\0")) throw new Error(NOT_TEXT);
    return text;
  } finally {
    await file.close();
  }
}
