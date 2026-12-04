import { readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HelperDirectory } from "./helper-directory.js";

const helpers = new HelperDirectory();
afterEach(() => helpers.remove());

describe("helper directory", () => {
  it("gives every call the same private folder under the temporary directory", async () => {
    const first = await helpers.use();
    expect(await helpers.use()).toBe(first);
    expect(await Promise.all([helpers.use(), helpers.use()])).toEqual([first, first]);
    expect(first.endsWith(join("", "private"))).toBe(true);
    expect(dirname(dirname(first))).toBe(tmpdir());
    expect((await stat(first)).isDirectory()).toBe(true);
  });

  it("empties the folder before each use", async () => {
    const cwd = await helpers.use();
    await writeFile(join(cwd, "left-behind.txt"), "from an earlier call");
    expect(await helpers.use()).toBe(cwd);
    expect(await readdir(cwd)).toEqual([]);
  });

  it("makes a new folder after a cleaner removed it, and after remove", async () => {
    const first = await helpers.use();
    await rm(dirname(first), { recursive: true, force: true });
    const second = await helpers.use();
    expect(second).not.toBe(first);
    expect(await readdir(second)).toEqual([]);
    await helpers.remove();
    await expect(stat(second)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await helpers.use()).not.toBe(second);
  });
});
