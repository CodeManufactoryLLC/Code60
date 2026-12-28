import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { containedPath } from "../platform/index.js";

/** Thrown when an item named by the browser is not inside the tree's root any longer. */
export class MissingItem extends Error {}

const missingCodes = new Set(["ENOENT", "ENOTDIR"]);

/**
 * The item at `path` inside `root`, a root `realpath` already resolved. Every part is checked
 * without following links, so a link can never lead out of the root; the result is the item's
 * real path, inside the root. A missing item is a {@link MissingItem}.
 */
export async function treeItem(root: string, path: string): Promise<string> {
  let target = root;
  try {
    for (const part of path.split("/")) {
      target = join(target, part);
      if ((await lstat(target)).isSymbolicLink()) throw new Error("Symbolic links are not opened.");
    }
    const resolved = await realpath(target);
    if (!containedPath(root, resolved)) throw new Error("This item is outside the tree.");
    return resolved;
  } catch (error) {
    if (missingCodes.has((error as NodeJS.ErrnoException).code ?? "")) throw new MissingItem();
    throw error;
  }
}

/** A tree's root as the system names it. A root that became a link is refused. */
export async function treeRoot(root: string): Promise<string> {
  if ((await lstat(root)).isSymbolicLink())
    throw new Error("The folder has moved or become a symbolic link.");
  return realpath(root);
}
