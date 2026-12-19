import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hostPlatform } from "../platform/index.js";
import { runGit } from "./exec.js";
import { exportTree } from "./export-tree.js";
import { createGit } from "./index.js";

const dirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

async function git(args: string[], cwd: string): Promise<string> {
  return runGit(args, cwd, {
    env: {
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
}

/** Every path under `dir`, relative and sorted. */
async function listed(dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await listed(join(dir, entry.name), path)));
    else out.push(path);
  }
  return out.sort();
}

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("the reviewer's copy of a commit (exportTree)", () => {
  it("writes only the committed plain text files, never a link, a binary or an unfinished edit", async () => {
    const repo = await makeTempDir("c60-export-repo-");
    await git(["init", "-b", "main"], repo);
    await mkdir(join(repo, "src", "deep"), { recursive: true });
    await writeFile(join(repo, "src", "inbox.ts"), "export const unread = 1;\n");
    await writeFile(join(repo, "src", "deep", "empty.txt"), "");
    await writeFile(join(repo, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
    await writeFile(join(repo, "big.txt"), "x".repeat(1024 * 1024 + 1));
    // A filter in the repository's own config must never run while the copy is written.
    const marker = join(repo, "filter-ran");
    await git(["config", "filter.mark.smudge", `touch '${marker}'; cat`], repo);
    await writeFile(join(repo, ".gitattributes"), "*.ts filter=mark\n");
    if (hostPlatform().os !== "win32") await symlink("/etc/hosts", join(repo, "hosts-link"));
    await git(["add", "."], repo);
    await git(["commit", "-m", "init"], repo);
    const commit = (await git(["rev-parse", "HEAD"], repo)).trim();
    // Uncommitted work is not part of the commit.
    await writeFile(join(repo, "src", "inbox.ts"), "export const unread = 2;\n");
    await writeFile(join(repo, "untracked.ts"), "secret\n");

    const dest = join(await makeTempDir("c60-export-dest-"), "repo");
    const result = await createGit().exportTree?.(repo, commit, dest);
    expect(result).toEqual({ files: 3, skipped: 2 });
    expect(await listed(dest)).toEqual([".gitattributes", "src/deep/empty.txt", "src/inbox.ts"]);
    expect(await readFile(join(dest, "src", "inbox.ts"), "utf8")).toBe(
      "export const unread = 1;\n",
    );
    await expect(lstat(marker)).rejects.toThrow();
    if (hostPlatform().permissionModes)
      expect((await lstat(join(dest, "src", "inbox.ts"))).mode & 0o777).toBe(0o600);
    // The repository is as it was.
    expect(await git(["status", "--porcelain"], repo)).toBe(" M src/inbox.ts\n?? untracked.ts\n");
  });

  it("refuses a commit that is not a full hash, and writes nothing", async () => {
    const repo = await makeTempDir("c60-export-repo-");
    await git(["init", "-b", "main"], repo);
    const dest = join(await makeTempDir("c60-export-dest-"), "repo");
    await expect(exportTree(repo, "HEAD", dest)).rejects.toThrow("Invalid Git commit hash");
    await expect(lstat(dest)).rejects.toThrow();
  });
});
