import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HTML_PREVIEW_LIMIT, HtmlPreviews } from "./html-previews.js";

let base: string;
let root: string;
const put = async (path: string, text = path) => {
  const target = join(root, path);
  await mkdir(join(target, ".."), { recursive: true });
  await writeFile(target, text);
};
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "code60-html-previews-")));
  root = join(base, "project");
  await mkdir(root);
  await writeFile(join(base, "secret.txt"), "secret");
  await put("dist/index.html");
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("HtmlPreviews", () => {
  it("finds a page, the files beside it and the rest of its tree", async () => {
    await put("dist/assets/app.js");
    await put("shared/site.css");
    const previews = new HtmlPreviews();
    const { id } = await previews.open(root, "dist/index.html");
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(previews.has(id)).toBe(true);
    const file = (path: string) => ({ kind: "file", path: join(root, path) });
    expect(await previews.find(id, "dist/index.html")).toEqual(file("dist/index.html"));
    expect(await previews.find(id, "shared/site.css")).toEqual(file("shared/site.css"));
    // A built page asks for its assets from the root of its own site.
    expect(await previews.find(id, "assets/app.js")).toEqual(file("dist/assets/app.js"));
    // A folder shows its index; without the slash its own address is needed first.
    expect(await previews.find(id, "dist/")).toEqual(file("dist/index.html"));
    expect(await previews.find(id, "")).toEqual(file("dist/index.html"));
    expect(await previews.find(id, "dist")).toEqual({ kind: "folder" });
    expect(await previews.find(id, "missing.js")).toBeUndefined();
    expect(await previews.find("0".repeat(32), "dist/index.html")).toBeUndefined();
  });

  it("never leaves the tree, follows a link or finds a name that starts with a dot", async () => {
    await put(".env");
    await put(".git/config");
    await put("dist/.env");
    await symlink(join(base, "secret.txt"), join(root, "link.txt"));
    await symlink(base, join(root, "up"));
    const previews = new HtmlPreviews();
    const { id } = await previews.open(root, "dist/index.html");
    for (const path of [
      "../secret.txt",
      "dist/../../secret.txt",
      "dist\\..\\..\\secret.txt",
      "//etc/passwd",
      "link.txt",
      "up/secret.txt",
      ".env",
      ".git/config",
      "dist/.env",
      "dist/\0",
    ])
      expect(await previews.find(id, path), path).toBeUndefined();
  });

  it("serves a folder below a dot when the opened file is in it", async () => {
    await put(".reports/week/index.html");
    await put(".reports/week/data.json");
    await put(".reports/other.json");
    const previews = new HtmlPreviews();
    const { id } = await previews.open(root, ".reports/week/index.html");
    expect(await previews.find(id, ".reports/week/data.json")).toMatchObject({ kind: "file" });
    expect(await previews.find(id, ".reports/other.json")).toBeUndefined();
  });

  it("opens only HTML files that are there", async () => {
    await put("notes.txt");
    await put(".hidden.html");
    const previews = new HtmlPreviews();
    for (const path of ["notes.txt", ".hidden.html", "../x.html", "/x.html"])
      await expect(previews.open(root, path), path).rejects.toThrow();
    await expect(previews.open(root, "gone.html")).rejects.toThrow("moved or deleted");
    await symlink(join(root, "dist/index.html"), join(root, "link.html"));
    await expect(previews.open(root, "link.html")).rejects.toThrow("Symbolic links");
  });

  it("shares a preview within a folder, and ends the one unused the longest", async () => {
    await put("dist/about.HTM");
    const previews = new HtmlPreviews();
    const first = await previews.open(root, "dist/index.html");
    expect(await previews.open(root, "dist/about.HTM")).toEqual(first);
    const ids: string[] = [];
    for (let n = 0; n < HTML_PREVIEW_LIMIT; n++) {
      await put(`p${n}/index.html`);
      // Reading from the first keeps it in use.
      await previews.find(first.id, "dist/index.html");
      ids.push((await previews.open(root, `p${n}/index.html`)).id);
    }
    expect(previews.has(first.id)).toBe(true);
    expect(previews.has(ids[0] ?? "")).toBe(false);
    expect(previews.has(ids.at(-1) ?? "")).toBe(true);
  });

  it("reads regular files only", async () => {
    const previews = new HtmlPreviews();
    const { file, size } = await previews.read(join(root, "dist/index.html"));
    expect(size).toBe("dist/index.html".length);
    await file.close();
    await expect(previews.read(join(root, "dist"))).rejects.toThrow();
  });
});
