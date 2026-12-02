import { type BigIntStats, constants } from "node:fs";
import * as fs from "node:fs/promises";

export interface NoFollowOptions {
  /** Permissions for a file this call creates. */
  mode?: number;
  /**
   * The file system calls the open goes through. Callers that inject their own file system for
   * tests pass it here, so the operation runs through the same seam.
   */
  io?: {
    open(path: string, flags: number, mode?: number): Promise<fs.FileHandle>;
    lstat(path: string, options: { bigint: true }): Promise<BigIntStats>;
  };
}

const ACCESS = constants.O_RDONLY | constants.O_WRONLY | constants.O_RDWR;
const CREATE_EXCLUSIVE = constants.O_CREAT | constants.O_EXCL;

/**
 * Refuses flags that could change a file before the link check ends. Truncating, or creating
 * without `O_EXCL`, would act on whatever a final link points to. Only access flags, `O_APPEND`
 * and an exclusive create are accepted, on every operating system.
 */
function acceptedFlags(flags: number): number {
  if (!Number.isSafeInteger(flags) || flags < 0) throw new TypeError("Invalid open flags");
  let rest = flags & ~ACCESS & ~constants.O_APPEND;
  if ((rest & CREATE_EXCLUSIVE) === CREATE_EXCLUSIVE) rest &= ~CREATE_EXCLUSIVE;
  if (rest !== 0)
    throw new TypeError(
      "Only access flags, O_APPEND and O_CREAT | O_EXCL may be opened without following links",
    );
  return flags;
}

const loop = (path: string) =>
  Object.assign(new Error(`ELOOP: refusing to open a link: ${path}`), {
    code: "ELOOP",
    path,
  });

/** POSIX: the kernel refuses a final link and never waits on a FIFO or device. */
export async function posixOpenNoFollow(
  path: string,
  flags: number,
  { mode, io = fs }: NoFollowOptions = {},
): Promise<fs.FileHandle> {
  return await io.open(
    path,
    acceptedFlags(flags) | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    mode,
  );
}

/**
 * Windows has no flag that refuses a final link, and Node reports junctions as links. The entry
 * is checked before the open, and the opened handle is checked against the entry afterwards, so
 * a link swapped in at any point is refused. The accepted flags cannot change a file through a
 * link in the window between the two checks: an exclusive create fails on any existing entry.
 * Windows has no FIFOs or devices in the file system namespace that an open could wait on.
 */
export async function win32OpenNoFollow(
  path: string,
  flags: number,
  { mode, io = fs }: NoFollowOptions = {},
): Promise<fs.FileHandle> {
  acceptedFlags(flags);
  const before = await io.lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    // A missing entry is opened as usual: the open reports it, or an exclusive create makes it.
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (before?.isSymbolicLink()) throw loop(path);
  const handle = await io.open(path, flags, mode);
  try {
    const opened = await handle.stat({ bigint: true });
    const entry = await io.lstat(path, { bigint: true });
    if (
      entry.isSymbolicLink() ||
      entry.dev !== opened.dev ||
      entry.ino !== opened.ino ||
      (before !== null && (before.dev !== opened.dev || before.ino !== opened.ino))
    )
      throw loop(path);
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}
