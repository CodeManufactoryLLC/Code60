import { constants, mkdirSync } from "node:fs";
import { type FileHandle, mkdir, open, rename } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { PRIVATE_DIRECTORY_MODE } from "./modes.js";

/** POSIX: the mode keeps a directory private; the process creation mask can only narrow it. */
export async function posixMakePrivateDirectory(
  path: string,
  { exclusive = false }: { exclusive?: boolean } = {},
): Promise<void> {
  await mkdir(path, { recursive: !exclusive, mode: PRIVATE_DIRECTORY_MODE });
}

export function posixMakePrivateDirectorySync(path: string): void {
  mkdirSync(path, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
}

/** POSIX: flushes a directory's entries through a handle that refuses a final link. */
export async function posixSyncDirectory(
  path: string,
  { open: openFile = open }: { open?: (path: string, flags: number) => Promise<FileHandle> } = {},
): Promise<void> {
  const handle = await openFile(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Flushes one file's contents. Opened for writing too, since Windows refuses to flush a handle
 * that can only read; the file is never written through it.
 */
export async function syncFileContents(path: string): Promise<void> {
  const handle = await open(path, "r+");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Errors Windows reports while another process has the source or destination open. */
const TRANSIENT_REPLACE = new Set(["EBUSY", "EPERM", "EACCES"]);
/** How long a replace keeps retrying before it reports the last error. */
export const REPLACE_DEADLINE_MS = 2_000;

/**
 * Windows: rename replaces the destination in one step, but fails while either file is open in
 * another process, which virus scanners and indexers do briefly. Those failures are retried with
 * a growing pause until the deadline, then the last error is reported as it was, so a lasting
 * access denial reaches the caller unchanged.
 */
export async function replaceWithRetry(
  from: string,
  to: string,
  {
    replace = rename,
    pause = (ms: number) => delay(ms),
    deadlineMs = REPLACE_DEADLINE_MS,
    now = () => performance.now(),
  }: {
    replace?: (from: string, to: string) => Promise<void>;
    pause?: (ms: number) => Promise<unknown>;
    deadlineMs?: number;
    now?: () => number;
  } = {},
): Promise<void> {
  const deadline = now() + deadlineMs;
  for (let wait = 10; ; wait = Math.min(wait * 2, 200)) {
    try {
      await replace(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!code || !TRANSIENT_REPLACE.has(code) || now() + wait > deadline) throw error;
    }
    await pause(wait);
  }
}
