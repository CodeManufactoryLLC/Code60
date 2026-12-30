import { lstat, readdir } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { code60DataChain, hostPlatform, verifyPrivatePath } from "../platform/index.js";

/**
 * A previous private install is the opt-in to keeping a provider up to date. Never infer it
 * from PATH, a saved connection, an empty directory or an abandoned staging area. Nothing
 * found here is executed. Only a release pinned in this build can be installed.
 */
export async function hasEarlierRelease(
  env: NodeJS.ProcessEnv,
  id: string,
  version: string,
  installed: (directory: string, version: string) => Promise<boolean>,
): Promise<boolean> {
  // A partial environment must not fall back to the running user's home for automatic writes.
  const chain = code60DataChain(env, "providers", id);
  if (
    ![env.XDG_DATA_HOME, env.HOME, env.LOCALAPPDATA].some(
      (path) => path && isAbsolute(path) && resolve(path) === resolve(chain.anchor),
    )
  )
    return false;
  let parent = chain.anchor;
  try {
    if (!(await lstat(parent)).isDirectory()) return false;
    for (const component of chain.components) {
      parent = join(parent, component);
      const info = await lstat(parent);
      if (
        !info.isDirectory() ||
        info.isSymbolicLink() ||
        !hostPlatform().ownedByCurrentUser(parent, info)
      )
        return false;
    }
    await verifyPrivatePath(parent, true);
    for (const entry of await readdir(parent, { withFileTypes: true })) {
      const previous = entry.name;
      if (
        !entry.isDirectory() ||
        !/^\d+\.\d+\.\d+$/.test(previous) ||
        previous.localeCompare(version, "en", { numeric: true }) >= 0
      )
        continue;
      const directory = join(parent, previous);
      try {
        await verifyPrivatePath(directory, true);
        if (await installed(directory, previous)) return true;
      } catch {
        // An incomplete or unsafe leftover is not evidence of a managed installation.
      }
    }
  } catch {
    // No accessible private installation. Leave external provider resolution alone.
  }
  return false;
}
