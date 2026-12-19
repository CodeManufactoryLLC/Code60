import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PRIVATE_DIRECTORY_MODE, PRIVATE_FILE_MODE } from "../platform/index.js";
import { listTreeFiles, readBlobs } from "./codebase.js";

/** Largest file written, in bytes; a longer one is left out. */
const EXPORT_FILE_MAX_BYTES = 1024 * 1024;
/** Blobs read from Git in one `cat-file --batch`, so a large tree is never held whole. */
const EXPORT_BATCH = 500;

/** What `exportTree` wrote. */
export interface TreeExport {
  files: number;
  /** Text files left out: too long, binary or not UTF-8. Symlinks and submodules are not counted. */
  skipped: number;
}

/** A tree path that stays inside the folder it is written to. */
function safePath(path: string): boolean {
  const parts = path.split("/");
  return (
    path.length > 0 &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    parts.every((part) => part !== "" && part !== "." && part !== ".." && part !== ".git")
  );
}

/**
 * Writes the regular text files of `commit` in `repoDir` under `dest`, read as raw blobs: no
 * checkout, index, filter, hook or attribute runs, and nothing in `repoDir` changes. Symlinks,
 * submodules, binary and non-UTF-8 files, files over 1 MiB and any path that would leave `dest`
 * are left out, so the folder holds only plain files that were committed. Files are private to
 * the user.
 */
export async function exportTree(
  repoDir: string,
  commit: string,
  dest: string,
  signal?: AbortSignal,
): Promise<TreeExport> {
  const listed = (await listTreeFiles(repoDir, commit, signal)).filter((entry) =>
    safePath(entry.path),
  );
  const entries = listed.filter((entry) => entry.size <= EXPORT_FILE_MAX_BYTES);
  let skipped = listed.length - entries.length;
  let files = 0;
  for (let at = 0; at < entries.length; at += EXPORT_BATCH) {
    signal?.throwIfAborted();
    const batch = entries.slice(at, at + EXPORT_BATCH);
    const blobs = await readBlobs(
      repoDir,
      batch.map((entry) => entry.oid),
      { maxBytes: EXPORT_FILE_MAX_BYTES, ...(signal ? { signal } : {}) },
    );
    for (const entry of batch) {
      const text = blobs.get(entry.oid) ?? (entry.size === 0 ? "" : undefined);
      if (text === undefined) {
        skipped++;
        continue;
      }
      const target = join(dest, ...entry.path.split("/"));
      await mkdir(dirname(target), { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
      await writeFile(target, text, { mode: PRIVATE_FILE_MODE, flag: "wx" });
      files++;
    }
  }
  return { files, skipped };
}
