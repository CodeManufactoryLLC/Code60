import { statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import paths from "node:path";

import { hostPlatform } from "./host.js";

type PlatformPath = typeof paths;

/** The variables programs read to find the temporary folder: `TMPDIR` on POSIX, the others on Windows. */
const TEMPORARY_FOLDER_VARIABLES = ["TMPDIR", "TMP", "TEMP"] as const;

/**
 * A copy of `env` whose temporary folder is `folder`, for a process that must not be handed the
 * machine's own: every variable a program reads for it is set, so a command that empties or
 * removes its temporary folder reaches only `folder`. Windows matches variable names without
 * regard to case, so a differently cased spelling is dropped there instead of kept beside ours.
 */
export function withTemporaryFolder(
  env: Readonly<NodeJS.ProcessEnv>,
  folder: string,
  os: string = hostPlatform().os,
): Record<string, string> {
  const names = new Set<string>(TEMPORARY_FOLDER_VARIABLES);
  const ours = (name: string) => names.has(os === "win32" ? name.toUpperCase() : name);
  return {
    ...Object.fromEntries(
      Object.entries(env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined && !ours(entry[0]),
      ),
    ),
    ...Object.fromEntries(TEMPORARY_FOLDER_VARIABLES.map((name) => [name, folder])),
  };
}

/**
 * Longest temporary folder that still leaves a program room for a Unix socket of its own below
 * it. A socket path holds about 100 bytes, and tools add names such as `tsx-501/12345.pipe`.
 */
const SHORT_TEMPORARY_ROOT_BYTES = 24;

/**
 * Where a private temporary folder for agents goes so that sockets made inside it fit: the
 * machine's own temporary folder when that is short, else `/tmp` on POSIX. The folder a user gets
 * on macOS (`/var/folders/...`) and a folder deep in the home directory are both too long. Other
 * users may write to `/tmp`, so a folder put there is made with `claimPrivateDirectorySync`.
 */
export function shortTemporaryRoot(
  env: Readonly<NodeJS.ProcessEnv> = process.env,
  os: string = hostPlatform().os,
  isDirectory: (path: string) => boolean = (path) =>
    statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false,
): string {
  const machine = (os === "win32" ? (env.TEMP ?? env.TMP) : env.TMPDIR) || tmpdir();
  if (os === "win32" || Buffer.byteLength(machine) <= SHORT_TEMPORARY_ROOT_BYTES) return machine;
  return isDirectory("/tmp") ? "/tmp" : machine;
}

export function environmentValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  return env[name];
}

export function setEnvironmentPath(env: NodeJS.ProcessEnv, path: string): void {
  env.PATH = path;
}

export function userHome(env: NodeJS.ProcessEnv): string {
  return env.HOME || homedir();
}

/**
 * Joins search-path entries for the running system (or `flavor`'s): absolute entries only, each
 * once, separated as that system separates them (`:` on POSIX, `;` on Windows).
 */
export function mergeSearchPath(entries: readonly string[], flavor: PlatformPath = paths): string {
  const seen = new Set<string>();
  return entries
    .filter((entry) => {
      if (!entry || entry.includes("\0") || !flavor.isAbsolute(entry)) return false;
      const key = flavor.normalize(entry);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((entry) => flavor.normalize(entry))
    .join(flavor.delimiter);
}
