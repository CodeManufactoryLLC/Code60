import type { Stats } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { OPENSPEC_FILE_BYTES, OPENSPEC_NAME } from "../../../bridge/index.js";

const missing = (error: unknown) =>
  error instanceof Error &&
  "code" in error &&
  (error.code === "ENOENT" || error.code === "ENOTDIR");

/**
 * Read-only view of a project's `openspec/` folder. Every path is built from fixed names and
 * single-segment item names the bridge has checked, and each segment is checked with `lstat`,
 * so a symbolic link anywhere below the project is treated as missing and reads never leave it.
 */
export class OpenSpecFolder {
  private constructor(private readonly root: string) {}

  /** The project's `openspec/` folder, or null when it has none. */
  static async open(project: string): Promise<OpenSpecFolder | null> {
    const folder = new OpenSpecFolder(join(project, "openspec"));
    return (await folder.entry([]))?.isDirectory() ? folder : null;
  }

  /** Stats of the entry at `segments`, or null when it, or any folder above it, is missing or a link. */
  private async entry(segments: readonly string[]): Promise<Stats | null> {
    let path = this.root;
    let stats: Stats;
    try {
      stats = await lstat(path);
      for (const segment of segments) {
        if (!stats.isDirectory()) return null;
        path = join(path, segment);
        stats = await lstat(path);
      }
    } catch (error) {
      if (missing(error)) return null;
      throw error;
    }
    return stats.isSymbolicLink() ? null : stats;
  }

  /** Names of the folders directly inside `segments` that are valid item names, sorted. */
  async folders(segments: readonly string[]): Promise<string[]> {
    if (!(await this.entry(segments))?.isDirectory()) return [];
    const entries = await readdir(join(this.root, ...segments), { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && OPENSPEC_NAME.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  }

  /** The file's text; null when missing, "too-large" when over `OPENSPEC_FILE_BYTES`. */
  async file(segments: readonly string[]): Promise<string | null | "too-large"> {
    const stats = await this.entry(segments);
    if (!stats?.isFile()) return null;
    if (stats.size > OPENSPEC_FILE_BYTES) return "too-large";
    const text = await readFile(join(this.root, ...segments), "utf8");
    // The file may have grown since `lstat`.
    return text.length > OPENSPEC_FILE_BYTES ? "too-large" : text;
  }

  /** When the entry last changed, as an ISO time; null when missing. */
  async modified(segments: readonly string[]): Promise<string | null> {
    return (await this.entry(segments))?.mtime.toISOString() ?? null;
  }
}
