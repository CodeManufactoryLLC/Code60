import { lstatSync, writeFileSync } from "node:fs";
import { appendFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { runningAdapter } from "./host.js";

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
  options: { mode: number; flag: "wx"; durable?: boolean },
): Promise<void> {
  await writeFile(path, data, { mode: options.mode, flag: options.flag });
  if (options.durable) flushLater(path);
}

export async function appendPrivateFile(
  path: string,
  data: string,
  options: { mode: number; durable?: boolean },
): Promise<void> {
  await appendFile(path, data, { mode: options.mode });
  if (options.durable) flushLater(path);
}

export async function renameFile(from: string, to: string): Promise<void> {
  await rename(from, to);
  moved(from, to);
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
  moved(from, to);
}

// Durability. A flush to the drive is slow (on macOS each one empties the whole drive's cache,
// 4 to 5 ms against 0.17 ms for the write), so a file written with `durable` is not flushed when
// it is written. Its path waits here, once however often it is written, until the caller's unit
// of work ends (an agent turn) and `flushPrivateWrites` flushes every waiting file and the
// folders whose entries changed. A power loss in between loses at most that unit of work.
const waitingFiles = new Set<string>();
const waitingDirectories = new Set<string>();
/** Folders seen holding a durable file: their own names were flushed with their first file. */
const namedDirectories = new Set<string>();
let flushes: Promise<unknown> = Promise.resolve();

function flushLater(path: string): void {
  waitingFiles.add(path);
  const directory = dirname(path);
  // A new or renamed name lives in the folder, and a new folder's own name in its parent.
  waitingDirectories.add(directory);
  if (namedDirectories.has(directory)) return;
  namedDirectories.add(directory);
  waitingDirectories.add(dirname(directory));
}

/**
 * The files the latest flush that had any took, until the next such flush. A writer writes a
 * temporary file and then renames it, and a flush can start between the two steps: it takes the
 * temporary name out of `waitingFiles`, and without this set the rename would find nothing to
 * move, so the file would never wait under its real name.
 */
let takenFiles = new Set<string>();

/**
 * A durable file keeps waiting under its new name, wherever a rename takes it. That holds for a
 * file a flush has just taken too: the flush may have missed it under the old name, and even
 * when it did flush the contents, the new name is not durable until its folder is flushed.
 */
function moved(from: string, to: string): void {
  const waited = waitingFiles.delete(from);
  if (takenFiles.delete(from) || waited) flushLater(to);
}

/** What one `flushPrivateWrites` did. */
export interface PrivateFlush {
  /** The files flushed, each once. */
  files: string[];
  /**
   * The directories flushed, each once. On Windows the host's folder flush does nothing (NTFS
   * journals a rename itself), so every waiting folder is listed, a deleted one included.
   */
  directories: string[];
  /** What could not be flushed. A file or directory that is gone is not a failure. */
  failures: { path: string; error: unknown }[];
}

/** Deleted or replaced since it was written: there is nothing left to make durable. */
const gone = (error: unknown) =>
  ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException | null)?.code ?? "");

/**
 * Flushes every file written with `durable` since the last flush, each once, then the folders
 * that hold them (nothing on Windows, where NTFS journals a rename itself). Never rejects: what
 * could not be flushed is returned, and is not tried again. Flushes run one at a time, so one
 * that starts while another runs takes only what was written since. A file renamed while a flush
 * holds its old name, or after one, waits for the next flush under its new name.
 */
export function flushPrivateWrites(): Promise<PrivateFlush> {
  const flush = flushes.then(async () => {
    const result: PrivateFlush = { files: [], directories: [], failures: [] };
    const host = runningAdapter();
    const each = async (paths: string[], done: string[], sync: (path: string) => unknown) => {
      for (const path of paths)
        try {
          await sync(path);
          done.push(path);
        } catch (error) {
          if (!gone(error)) result.failures.push({ path, error });
        }
    };
    const files = [...waitingFiles];
    waitingFiles.clear();
    // A flush with nothing to take leaves the earlier one's files where a rename finds them.
    if (files.length) takenFiles = new Set(files);
    await each(files, result.files, (path) => host.syncFile(path));
    // Taken after the files, so a folder a rename named meanwhile is flushed by this flush.
    const directories = [...waitingDirectories];
    waitingDirectories.clear();
    await each(directories, result.directories, (path) => host.syncDirectory(path));
    return result;
  });
  flushes = flush;
  return flush;
}
