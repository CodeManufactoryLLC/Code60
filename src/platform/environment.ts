import { homedir } from "node:os";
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
