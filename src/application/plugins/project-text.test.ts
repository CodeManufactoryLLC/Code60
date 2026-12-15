import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readProjectText } from "./project-text.js";

const onWindows = process.platform === "win32";
let base: string;
let root: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "code60-project-text-")));
  root = join(base, "project");
  await mkdir(join(root, "docs"), { recursive: true });
  await writeFile(join(root, "docs", "a.md"), "alpha");
  await writeFile(join(base, "secret.txt"), "secret");
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("readProjectText", () => {
  it("reads a text file, a symlink to a file inside, and through a symlinked project path", async () => {
    expect(await readProjectText(root, "docs/a.md", 100)).toBe("alpha");
    await symlink(join(root, "docs"), join(root, "alias"), "junction");
    expect(await readProjectText(root, "alias/a.md", 100)).toBe("alpha");
    await symlink(root, join(base, "project-link"), "junction");
    expect(await readProjectText(join(base, "project-link"), "docs/a.md", 100)).toBe("alpha");
  });

  it("refuses a file symlink out of the project and a missing project", async () => {
    // Windows needs extra rights for file symlinks; folder junctions are covered by the host tests.
    if (!onWindows) {
      await symlink(join(base, "secret.txt"), join(root, "leak.txt"));
      await expect(readProjectText(root, "leak.txt", 100)).rejects.toThrow(
        "Choose a file inside the project folder",
      );
    }
    await expect(readProjectText(join(base, "gone"), "docs/a.md", 100)).rejects.toThrow(
      "The project folder cannot be read",
    );
    await expect(readProjectText(root, ".", 100)).rejects.toThrow(
      "Choose a file inside the project folder",
    );
  });

  it("refuses a named pipe without waiting for a writer", async () => {
    // Windows has no FIFOs to create in a folder, so the special-file case is POSIX-only.
    if (onWindows) return;
    execFileSync("mkfifo", [join(root, "pipe")]);
    await expect(readProjectText(root, "pipe", 100)).rejects.toThrow(
      "Only text files can be attached",
    );
  });

  it("refuses an unreadable file without naming its absolute path", async () => {
    if (onWindows || process.getuid?.() === 0) return;
    await writeFile(join(root, "locked.md"), "locked", { mode: 0o000 });
    await expect(readProjectText(root, "locked.md", 100)).rejects.toThrow(
      "This file cannot be read",
    );
  });
});
