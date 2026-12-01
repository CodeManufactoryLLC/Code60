import { createHash } from "node:crypto";
import { join, resolve } from "node:path";

/** Longest single file name the common filesystems accept (APFS, ext4, NTFS), in bytes. */
const MAX_NAME_BYTES = 255;

/**
 * pi names a session directory after the whole working directory, so a long working directory
 * makes one file name longer than a filesystem allows and the session cannot be created. For such
 * a directory this returns a short, stable name derived from a hash of the path. For every other
 * directory it returns undefined, and pi keeps its own default, so existing sessions stay found.
 *
 * pi filters a non-default session directory by the recorded working directory, so two paths that
 * shared a hash would still never see each other's sessions.
 */
export function sessionDirectoryFor(cwd: string, agentDir: string): string | undefined {
  const resolved = resolve(cwd);
  // The same encoding pi applies to build its default directory name.
  const defaultName = `--${resolved.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  if (Buffer.byteLength(defaultName) <= MAX_NAME_BYTES) return undefined;
  const digest = createHash("sha256").update(resolved).digest("hex").slice(0, 48);
  return join(resolve(agentDir), "sessions", `--long-path-${digest}--`);
}
