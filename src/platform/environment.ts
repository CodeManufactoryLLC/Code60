import { homedir } from "node:os";
import paths from "node:path";

type PlatformPath = typeof paths;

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
