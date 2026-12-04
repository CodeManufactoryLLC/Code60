import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { privateDirectory } from "../platform/index.js";

/**
 * The one empty private folder that background helper calls (chat titles, search overviews,
 * workflow drafts, memory extraction) run in, for the life of this process.
 *
 * It is the same folder for every call because a provider writes the working folder into its
 * system prompt: a fresh folder per call changes that prompt every time, so the provider's prompt
 * cache never matches. It stays under the temporary directory, with a random name created once,
 * so no ancestor holds instruction files a provider would load, and no other user can prepare it.
 */
export class HelperDirectory {
  private root: Promise<string> | undefined;

  /** The folder to run a helper in. Created on first use and emptied before every use. */
  async use(): Promise<string> {
    let root = await this.root?.catch(() => undefined);
    // A temporary-file cleaner can remove it while the application stays open.
    if (!root || !(await stat(root).catch(() => null))?.isDirectory()) {
      this.root = mkdtemp(join(tmpdir(), "code60-helper-"));
      root = await this.root;
    }
    const cwd = join(root, "private");
    await privateDirectory(cwd);
    // Helpers are denied every tool, so anything found here is unexpected; no call may read it.
    for (const name of await readdir(cwd))
      await rm(join(cwd, name), { recursive: true, force: true });
    return cwd;
  }

  /** Removes the folder. A later `use` creates a new one. */
  async remove(): Promise<void> {
    const root = await this.root?.catch(() => undefined);
    this.root = undefined;
    if (root) await rm(root, { recursive: true, force: true });
  }
}
