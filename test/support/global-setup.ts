import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostPlatform, privateDirectory } from "../../src/platform/index.js";

/**
 * Windows only: gives the whole run a temporary folder that is private to the current user.
 *
 * On POSIX a folder from `mkdtemp` is private by its mode. On Windows it inherits the access list
 * of the profile's temporary folder, which also names the system and the administrators group, so
 * Code60 rightly refuses it as private storage. Every test's temporary folder is created under
 * this one and inherits its owner-only access list instead, exactly as Code60's own data folders
 * do. The folder's name is short, because Windows cannot start a program in a long one.
 */
export default async function setup(): Promise<(() => Promise<void>) | undefined> {
  if (hostPlatform().os !== "win32") return undefined;
  const parent = await mkdtemp(join(tmpdir(), "c60t-"));
  const root = join(parent, "t");
  await privateDirectory(root);
  const previous = { TEMP: process.env.TEMP, TMP: process.env.TMP };
  process.env.TEMP = root;
  process.env.TMP = root;
  return async () => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    // A process that has just ended can hold a file for a moment on Windows.
    await rm(parent, { recursive: true, force: true, maxRetries: 10 });
  };
}
