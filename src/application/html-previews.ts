import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, stat } from "node:fs/promises";
import { relative, sep } from "node:path";
import { type HtmlPreview, htmlPreviewPathSchema, parseValue } from "../bridge/index.js";
import { type HostPlatform, hostPlatform } from "../platform/index.js";
import { MissingItem, treeItem, treeRoot } from "./tree-item.js";

/** Previews kept at once; the one unused the longest ends first. */
export const HTML_PREVIEW_LIMIT = 64;

interface Preview {
  id: string;
  root: string;
  /** The folder of the opened file, as a tree path; empty at the root. */
  folder: string;
}

/** What a preview's address names: a file to send, or a folder asked for without its slash. */
export type PreviewItem = { kind: "file"; path: string } | { kind: "folder" };

/** Whether a tree path has a part that starts with a dot, below the folder the person opened. */
function hidden(path: string, folder: string): boolean {
  const own = folder && path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : path;
  return own.split("/").some((part) => part.startsWith("."));
}

/**
 * HTML files of a file tree shown as pages. Each preview has an unguessable id, which names an
 * origin of its own, and reads files inside the tree's root only: no links are followed, and
 * names that start with a dot (`.env`, `.git`) are never served. Previews last until the backend
 * stops or newer ones replace them, so a page opened in the browser keeps working.
 */
export class HtmlPreviews {
  private readonly previews = new Map<string, Preview>();

  constructor(private readonly host: () => HostPlatform = hostPlatform) {}

  /** The preview of an HTML file. Files of one folder share it, so links between them work. */
  async open(root: string, path: string): Promise<HtmlPreview> {
    path = parseValue(htmlPreviewPathSchema, path);
    const base = await treeRoot(root);
    try {
      await treeItem(base, path);
    } catch (error) {
      if (error instanceof MissingItem) throw new Error(`“${path}” was moved or deleted.`);
      throw error;
    }
    const folder = path.split("/").slice(0, -1).join("/");
    const known = [...this.previews.values()].find(
      (preview) => preview.root === base && preview.folder === folder,
    );
    const preview = known ?? { id: randomBytes(16).toString("hex"), root: base, folder };
    this.keep(preview);
    for (const id of this.previews.keys()) {
      if (this.previews.size <= HTML_PREVIEW_LIMIT) break;
      this.previews.delete(id);
    }
    return { id: preview.id };
  }

  has(id: string): boolean {
    return this.previews.has(id);
  }

  /**
   * The item at `path` in the preview's tree, or undefined. A path missing at the tree's root is
   * looked up in the opened file's folder, so a built page's `/assets/…` is found beside it.
   */
  async find(id: string, path: string): Promise<PreviewItem | undefined> {
    const preview = this.previews.get(id);
    if (!preview) return undefined;
    this.keep(preview);
    return (
      (await this.item(preview, path)) ??
      (preview.folder ? await this.item(preview, `${preview.folder}/${path}`) : undefined)
    );
  }

  /** Opens a found file without following a link swapped in since. */
  async read(path: string): Promise<{ file: FileHandle; size: number }> {
    const file = await this.host().openNoFollow(path, constants.O_RDONLY);
    try {
      const info = await file.stat();
      if (!info.isFile()) throw new Error("Only regular files can be previewed.");
      return { file, size: info.size };
    } catch (error) {
      await file.close();
      throw error;
    }
  }

  private keep(preview: Preview): void {
    this.previews.delete(preview.id);
    this.previews.set(preview.id, preview);
  }

  private async item(preview: Preview, path: string): Promise<PreviewItem | undefined> {
    const folder = path === "" || path.endsWith("/");
    const parts = `${path}${folder ? "index.html" : ""}`.split("/");
    if (parts.some((part) => part === "" || part === "." || part === ".." || /[\0\\]/.test(part)))
      return undefined;
    try {
      const target = await treeItem(preview.root, parts.join("/"));
      // The real name is checked: Windows can reach `.git` by a short name too.
      const real = relative(preview.root, target).split(sep).join("/");
      if (hidden(real, preview.folder)) return undefined;
      const info = await stat(target);
      if (info.isFile()) return { kind: "file", path: target };
      return info.isDirectory() ? { kind: "folder" } : undefined;
    } catch {
      return undefined;
    }
  }
}
