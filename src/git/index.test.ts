import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeHost, hostPlatform, userErrorMessage } from "../platform/index.js";
import * as gitExec from "./exec.js";
import { createGit, parseNameStatus, parseWorktrees, worktreeConfigCommands } from "./index.js";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

let dir: string;
let repo: string;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "code60-git-")));
  repo = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "commit.gpgsign", "false");
  await writeFile(join(repo, "a.txt"), "one\n");
  await writeFile(join(repo, "b.txt"), "bee\n");
  await writeFile(join(repo, ".gitignore"), "ignored.txt\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe("git", () => {
  const g = createGit();

  it("lists every path between two commits, with both names of a renamed file (KB-SUB-002)", async () => {
    const base = git(repo, "rev-parse", "HEAD").trim();
    await mkdir(join(repo, ".github"));
    git(repo, "mv", "a.txt", ".github/a.txt");
    await writeFile(join(repo, "b.txt"), "changed\n");
    await writeFile(join(repo, "new file.txt"), "new\n");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "Change");
    const head = git(repo, "rev-parse", "HEAD").trim();
    expect((await g.changedPaths?.(repo, base, head))?.sort()).toEqual([
      ".github/a.txt",
      "a.txt",
      "b.txt",
      "new file.txt",
    ]);
    expect(await g.changedPaths?.(repo, head, head)).toEqual([]);
    for (const revision of ["HEAD", "--output=/tmp/x", "main"])
      await expect(g.changedPaths?.(repo, base, revision)).rejects.toThrow(
        "A full commit hash is required",
      );
  });

  describe("the Factory's push", () => {
    const branch = "code60/factory-01900000-0000-4000-8000-000000000001";
    let origin: string;
    let tip: string;

    beforeEach(async () => {
      origin = join(dir, "origin.git");
      execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
      git(repo, "remote", "add", "origin", origin);
      git(repo, "push", "-q", "origin", "main");
      git(repo, "branch", branch);
      git(repo, "checkout", "-q", branch);
      await writeFile(join(repo, "built.txt"), "built\n");
      git(repo, "add", ".");
      git(repo, "commit", "-q", "-m", "Built");
      tip = git(repo, "rev-parse", "HEAD").trim();
      git(repo, "checkout", "-q", "main");
    });

    // Assembled at runtime so repository secret scanning does not flag the fixture.
    const token = ["ghu", "factory", "push", "fixture"].join("_");
    const to = { repository: { owner: "acme", name: "widgets" }, token };
    // Every push goes to the local `origin` instead of github.com.
    const pg = createGit({ pushUrl: () => origin });

    it("pushes the built commit to the same branch and nothing else", async () => {
      git(repo, "tag", "v1");
      await pg.pushFactoryBranch?.(repo, branch, tip, branch, to);
      expect(git(origin, "rev-parse", `refs/heads/${branch}`).trim()).toBe(tip);
      expect(git(origin, "for-each-ref", "--format=%(refname)").trim().split("\n")).toEqual([
        `refs/heads/${branch}`,
        "refs/heads/main",
      ]);
      // Pushing the same commit again changes nothing and is not an error.
      await pg.pushFactoryBranch?.(repo, branch, tip, branch, to);
    });

    it("pushes to the repository on github.com over HTTPS by default", async () => {
      const run = vi
        .spyOn(gitExec, "runGit")
        .mockImplementation(async (args) =>
          args[0] === "rev-parse" && args.includes("--git-common-dir")
            ? `${join(repo, ".git")}\n`
            : args[0] === "rev-parse"
              ? `${tip}\n`
              : "",
        );
      await g.pushFactoryBranch?.(repo, branch, tip, branch, to);
      expect(run.mock.calls.at(-1)?.[0]).toContain("https://github.com/acme/widgets.git");
    });

    it("gives the token only to the push, as a header for github.com, and never on its command line", async () => {
      const run = vi.spyOn(gitExec, "runGit");
      await pg.pushFactoryBranch?.(repo, branch, tip, branch, to);
      const push = run.mock.calls.at(-1);
      expect(push?.[0]).toEqual([
        "-c",
        `core.hooksPath=${hostPlatform().nullDevice}`,
        "push",
        "--quiet",
        "--no-verify",
        "--no-follow-tags",
        origin,
        `${tip}:refs/heads/${branch}`,
      ]);
      const env = push?.[2]?.env ?? {};
      expect(env).toMatchObject({
        GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_KEY_0: "http.https://github.com/.extraHeader",
        GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
        GIT_CONFIG_KEY_1: "http.followRedirects",
        GIT_CONFIG_VALUE_1: "false",
      });
      // It runs from an empty repository of its own, removed afterwards.
      const cwd = push?.[1] ?? "";
      expect(env.GIT_DIR?.startsWith(cwd)).toBe(true);
      expect(cwd.startsWith(repo)).toBe(false);
      expect(existsSync(cwd)).toBe(false);
      // No other Git command saw the token.
      for (const [args, , options] of run.mock.calls.slice(0, -1)) {
        expect(JSON.stringify(args)).not.toContain(token);
        expect(JSON.stringify(options?.env ?? {})).not.toContain("extraHeader");
      }
      expect(JSON.stringify(push?.[0])).not.toContain(token);
    });

    it("reads none of the project's hooks or configuration, which its agents can write", async () => {
      const seen = join(dir, "seen.txt");
      await writeFile(
        join(repo, ".git", "hooks", "pre-push"),
        `#!/bin/sh\nprintf '%s' "$GIT_CONFIG_VALUE_0" > "${seen}"\n`,
        { mode: 0o755 },
      );
      // Were the project's configuration read, these would send the push somewhere else.
      git(repo, "config", `url.${join(dir, "elsewhere.git")}.insteadOf`, origin);
      git(repo, "config", "core.hooksPath", join(repo, ".git", "hooks"));
      const global = join(dir, "global.gitconfig");
      await writeFile(global, `[url "${join(dir, "elsewhere.git")}"]\n\tinsteadOf = ${origin}\n`);
      vi.stubEnv("GIT_CONFIG_GLOBAL", global);
      try {
        await pg.pushFactoryBranch?.(repo, branch, tip, branch, to);
      } finally {
        vi.unstubAllEnvs();
      }
      expect(git(origin, "rev-parse", `refs/heads/${branch}`).trim()).toBe(tip);
      expect(existsSync(seen)).toBe(false);
      expect(existsSync(join(dir, "elsewhere.git"))).toBe(false);
    });

    it("fails with words that, once made the person's error text, carry no form of the token", async () => {
      // The remote branch moved on, so Git refuses a push that is not a fast-forward.
      git(repo, "checkout", "-q", "-b", "elsewhere", "main");
      await writeFile(join(repo, "other.txt"), "other\n");
      git(repo, "add", ".");
      git(repo, "commit", "-q", "-m", "Other");
      git(repo, "push", "-q", origin, `HEAD:refs/heads/${branch}`);
      git(repo, "checkout", "-q", "main");
      const failure = await pg
        .pushFactoryBranch?.(repo, branch, tip, branch, to)
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(gitExec.GitError);
      const shown = userErrorMessage(failure) ?? "";
      expect(shown).toMatch(/^git push failed: /);
      expect(shown).toContain("rejected");
      for (const form of [token, Buffer.from(`x-access-token:${token}`).toString("base64")])
        expect(shown).not.toContain(form);
    });

    it("pushes any branch Code60 made, and shows what a commit changes since its base", async () => {
      git(repo, "branch", "code60/claude-1", tip);
      await pg.pushFactoryBranch?.(repo, "code60/claude-1", tip, "code60/claude-1", to);
      expect(git(origin, "rev-parse", "refs/heads/code60/claude-1").trim()).toBe(tip);
      const from = git(repo, "rev-parse", "main").trim();
      expect(await g.commitDiff?.(repo, from, tip)).toContain("diff --git");
      expect(await g.commitDiff?.(repo, tip, tip)).toBe("");
      await expect(g.commitDiff?.(repo, "main", tip)).rejects.toThrow("full commit hash");
    });

    it("replaces the branch on GitHub only when forced", async () => {
      await pg.pushFactoryBranch?.(repo, branch, tip, branch, to);
      git(repo, "checkout", "-q", branch);
      git(repo, "commit", "-q", "--amend", "-m", "Rewritten");
      const rewritten = git(repo, "rev-parse", "HEAD").trim();
      git(repo, "checkout", "-q", "main");
      const push = (force?: boolean) =>
        pg.pushFactoryBranch?.(repo, branch, rewritten, branch, to, undefined, force);
      await expect(push()).rejects.toThrow();
      expect(git(origin, "rev-parse", `refs/heads/${branch}`).trim()).toBe(tip);
      await push(true);
      expect(git(origin, "rev-parse", `refs/heads/${branch}`).trim()).toBe(rewritten);
      await expect(
        pg.pushFactoryBranch?.(repo, "main", rewritten, "main", to, undefined, true),
      ).rejects.toThrow(/refusing to push/);
    });

    it("pushes from a linked worktree, whose objects live in the main repository", async () => {
      const tree = join(dir, "tree");
      git(repo, "worktree", "add", "-q", tree, branch);
      await pg.pushFactoryBranch?.(tree, branch, tip, branch, to);
      expect(git(origin, "rev-parse", `refs/heads/${branch}`).trim()).toBe(tip);
    });

    describe("the Factory's base update", () => {
      /** Someone else's work lands on `main` of the remote after the build started. */
      const land = async (file: string, text: string) => {
        const other = join(dir, "other");
        if (!existsSync(other)) execFileSync("git", ["clone", "-q", origin, other]);
        await writeFile(join(other, file), text);
        git(other, "add", ".");
        git(
          other,
          "-c",
          "user.name=O",
          "-c",
          "user.email=o@example.com",
          "commit",
          "-q",
          "-m",
          file,
        );
        git(other, "push", "-q", "origin", "main");
        return git(other, "rev-parse", "HEAD").trim();
      };

      it("fetches the tip of the base branch into the project's objects and changes no branch", async () => {
        const landed = await land("landed.txt", "landed\n");
        const before = git(repo, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads");
        expect(await pg.fetchFactoryBase?.(repo, "main", to)).toBe(landed);
        expect(git(repo, "cat-file", "-t", landed).trim()).toBe("commit");
        expect(git(repo, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads")).toBe(
          before,
        );
        expect(git(repo, "status", "--porcelain")).toBe("");
      });

      it("gives the token only to the fetch from GitHub, from a repository of its own", async () => {
        await land("landed.txt", "landed\n");
        const seen = join(dir, "seen.txt");
        await writeFile(
          join(repo, ".git", "hooks", "reference-transaction"),
          `#!/bin/sh\nprintf '%s' "$GIT_CONFIG_VALUE_0" >> "${seen}"\n`,
          { mode: 0o755 },
        );
        const run = vi.spyOn(gitExec, "runGit");
        await pg.fetchFactoryBase?.(repo, "main", to);
        const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
        const signed = run.mock.calls.filter(([, , options]) =>
          JSON.stringify(options?.env ?? {}).includes(basic),
        );
        expect(signed).toHaveLength(1);
        const [args, cwd, options] = signed[0] ?? [];
        expect(args).toContain("fetch");
        expect(args).toContain("+refs/heads/main:refs/heads/fetched");
        expect(options?.env?.GIT_CONFIG_VALUE_1).toBe("false");
        expect(String(cwd).startsWith(repo)).toBe(false);
        expect(existsSync(String(cwd))).toBe(false);
        for (const [each] of run.mock.calls) expect(JSON.stringify(each)).not.toContain(token);
        // The project's hooks, which its agents can write, never ran with it.
        expect(existsSync(seen)).toBe(false);
      });

      it("refuses anything that is not a plain branch name", async () => {
        for (const base of [
          "--upload-pack=x",
          "main..x",
          "a b",
          "refs/heads/main:refs/heads/x",
          "",
        ])
          await expect(pg.fetchFactoryBase?.(repo, base, to)).rejects.toThrow("not a branch name");
        await expect(pg.fetchFactoryBase?.(repo, "gone", to)).rejects.toThrow();
      });

      it("merges a base branch that does not conflict, once", async () => {
        const landed = await land("landed.txt", "landed\n");
        await pg.fetchFactoryBase?.(repo, "main", to);
        git(repo, "checkout", "-q", branch);
        const merged = await pg.mergeFactoryBase?.(repo, branch, landed);
        expect(merged).toEqual({
          commit: git(repo, "rev-parse", "HEAD").trim(),
          merged: true,
          conflicts: [],
        });
        expect(git(repo, "rev-list", "--parents", "-1", "HEAD").trim().split(" ")).toEqual([
          merged?.commit,
          tip,
          landed,
        ]);
        expect(existsSync(join(repo, "landed.txt"))).toBe(true);
        expect(await pg.mergeFactoryBase?.(repo, branch, landed)).toEqual({
          commit: merged?.commit,
          merged: false,
          conflicts: [],
        });
        // A merge, never a rewrite: the push is a plain fast-forward of the task's branch.
        git(repo, "push", "-q", "origin", `${tip}:refs/heads/${branch}`);
        await pg.pushFactoryBranch?.(repo, branch, merged?.commit ?? "", branch, to);
        expect(git(origin, "rev-parse", `refs/heads/${branch}`).trim()).toBe(merged?.commit);
      });

      it("takes a commit someone pushed to the task's branch, and names the base it holds", async () => {
        const landed = await land("landed.txt", "landed\n");
        await pg.fetchFactoryBase?.(repo, "main", to);
        // Someone merged the base branch in on GitHub and added a commit.
        git(repo, "checkout", "-q", "-b", "elsewhere", branch);
        git(repo, "merge", "-q", "--no-edit", landed);
        await writeFile(join(repo, "added.txt"), "added\n");
        git(repo, "add", "added.txt");
        git(repo, "commit", "-q", "-m", "Added by a person");
        const pushed = git(repo, "rev-parse", "HEAD").trim();
        git(repo, "checkout", "-q", branch);
        expect(await pg.takeFactoryHead?.(repo, branch, pushed, landed)).toBe(landed);
        expect(git(repo, "rev-parse", branch).trim()).toBe(pushed);
        expect(existsSync(join(repo, "added.txt"))).toBe(true);
        // Uncommitted work the move would overwrite stops it, and nothing changes.
        await writeFile(join(repo, "added.txt"), "local\n");
        await expect(pg.takeFactoryHead?.(repo, branch, tip, landed)).rejects.toThrow();
        expect(git(repo, "rev-parse", branch).trim()).toBe(pushed);
        expect(await readFile(join(repo, "added.txt"), "utf8")).toBe("local\n");
        await expect(pg.takeFactoryHead?.(repo, "main", pushed, landed)).rejects.toThrow(
          "refusing",
        );
        await expect(pg.takeFactoryHead?.(repo, branch, "HEAD", landed)).rejects.toThrow(
          "refusing",
        );
      });

      it("commits a conflict as Git left it and lists the files, also when it is asked again", async () => {
        const landed = await land("built.txt", "theirs\n");
        await pg.fetchFactoryBase?.(repo, "main", to);
        git(repo, "checkout", "-q", branch);
        const merged = await pg.mergeFactoryBase?.(repo, branch, landed);
        expect(merged?.conflicts).toEqual(["built.txt"]);
        expect(git(repo, "status", "--porcelain")).toBe("");
        const text = await readFile(join(repo, "built.txt"), "utf8");
        expect(text).toContain("<<<<<<< HEAD\nbuilt\n");
        expect(text).toContain(">>>>>>> ");
        // Code60 stopped before it saved the answer: the same files are named again.
        expect(await pg.mergeFactoryBase?.(repo, branch, landed)).toEqual({
          commit: merged?.commit,
          merged: false,
          conflicts: ["built.txt"],
        });
        // Once a repair resolved them, nothing is open.
        await writeFile(join(repo, "built.txt"), "built and theirs\n");
        git(repo, "commit", "-q", "-am", "Resolved");
        expect((await pg.mergeFactoryBase?.(repo, branch, landed))?.conflicts).toEqual([]);
      });

      it("merges only into a branch Code60 made that is checked out, and only a full commit", async () => {
        const landed = await land("landed.txt", "landed\n");
        await pg.fetchFactoryBase?.(repo, "main", to);
        await expect(pg.mergeFactoryBase?.(repo, "main", landed)).rejects.toThrow("refusing");
        await expect(pg.mergeFactoryBase?.(repo, branch, landed)).rejects.toThrow("refusing");
        git(repo, "checkout", "-q", branch);
        await expect(pg.mergeFactoryBase?.(repo, branch, "main")).rejects.toThrow("refusing");
      });
    });

    it("refuses every other branch, a moved branch and anything that is not a commit", async () => {
      const head = git(repo, "rev-parse", "main").trim();
      for (const other of [
        "main",
        "feature",
        "code60/",
        "code60/../main",
        `+${branch}`,
        `${branch}:main`,
      ])
        await expect(pg.pushFactoryBranch?.(repo, other, head, other, to)).rejects.toThrow(
          /refusing to push/,
        );
      await expect(pg.pushFactoryBranch?.(repo, branch, "main", branch, to)).rejects.toThrow(
        /not a full commit hash/,
      );
      await expect(pg.pushFactoryBranch?.(repo, branch, head, branch, to)).rejects.toThrow(
        /is not at that commit/,
      );
      expect(git(origin, "for-each-ref", "--format=%(refname)").trim()).toBe("refs/heads/main");
    });

    it("refuses a repository name GitHub would not have, and a token that is not one", async () => {
      for (const repository of [
        { owner: "-acme", name: "widgets" },
        { owner: "acme/x", name: "widgets" },
        { owner: "acme", name: ".." },
        { owner: "acme", name: "a b" },
      ])
        await expect(
          pg.pushFactoryBranch?.(repo, branch, tip, branch, { repository, token }),
        ).rejects.toThrow(/not a GitHub repository/);
      for (const bad of ["", "has space", "x".repeat(256), "line\nbreak"])
        await expect(
          pg.pushFactoryBranch?.(repo, branch, tip, branch, { ...to, token: bad }),
        ).rejects.toThrow(/not a GitHub token/);
      expect(git(origin, "for-each-ref", "--format=%(refname)").trim()).toBe("refs/heads/main");
    });

    it("sends a repair branch to its task's branch, only forward and only under the prefix", async () => {
      await pg.pushFactoryBranch?.(repo, branch, tip, branch, to);
      const repair = "code60/factory-01900000-0000-4000-8000-000000000002";
      git(repo, "checkout", "-q", "-b", repair, branch);
      git(repo, "commit", "-q", "--allow-empty", "-m", "Repair");
      const fixed = git(repo, "rev-parse", "HEAD").trim();
      git(repo, "checkout", "-q", "main");
      for (const target of ["main", "feature", `+${branch}`])
        await expect(pg.pushFactoryBranch?.(repo, repair, fixed, target, to)).rejects.toThrow(
          /refusing to push/,
        );
      await pg.pushFactoryBranch?.(repo, repair, fixed, branch, to);
      expect(git(origin, "rev-parse", `refs/heads/${branch}`).trim()).toBe(fixed);
      expect(git(origin, "for-each-ref", "--format=%(refname)").trim().split("\n")).toEqual([
        `refs/heads/${branch}`,
        "refs/heads/main",
      ]);
    });

    it("does not overwrite a remote branch that moved: there is no force push", async () => {
      await pg.pushFactoryBranch?.(repo, branch, tip, branch, to);
      // Someone else pushed to the branch; the local branch is rebuilt from main.
      const other = join(dir, "other");
      execFileSync("git", ["clone", "-q", "-b", branch, origin, other]);
      git(other, "config", "user.email", "test@example.com");
      git(other, "config", "user.name", "Test");
      git(other, "commit", "-q", "--allow-empty", "-m", "Theirs");
      git(other, "push", "-q", "origin", branch);
      const theirs = git(other, "rev-parse", "HEAD").trim();
      git(repo, "branch", "-f", branch, "main");
      const rebuilt = git(repo, "rev-parse", "main").trim();
      await expect(pg.pushFactoryBranch?.(repo, branch, rebuilt, branch, to)).rejects.toThrow();
      expect(git(origin, "rev-parse", `refs/heads/${branch}`).trim()).toBe(theirs);
    });
  });

  it("reports the repository's top level and common directory", async () => {
    expect(await g.repoInfo(repo)).toEqual({ topLevel: repo, commonDir: join(repo, ".git") });
    await expect(g.repoInfo(dir)).rejects.toThrow(/not inside a Git working tree/);
  });

  it("reads the origin URL without contacting it, and null without an origin or a repository", async () => {
    expect(await g.originUrl?.(repo)).toBeNull();
    git(repo, "remote", "add", "origin", "https://github.com/acme/widgets.git");
    expect(await g.originUrl?.(repo)).toBe("https://github.com/acme/widgets.git");
    expect(await g.originUrl?.(dir)).toBeNull();
    const aborted = AbortSignal.abort();
    await expect(g.originUrl?.(repo, aborted)).rejects.toThrow();
  });

  it("resolves revisions to commits and rejects bad ones", async () => {
    const head = git(repo, "rev-parse", "HEAD").trim();
    expect(await g.resolveCommit(repo, "HEAD")).toBe(head);
    await expect(g.resolveCommit(repo, "nope")).rejects.toThrow(/unknown revision 'nope'/);
    await expect(g.resolveCommit(repo, "--all")).rejects.toThrow(/invalid revision/);
  });

  it("configures long paths for new worktrees on Windows only", () => {
    expect(worktreeConfigCommands(createFakeHost({ os: "win32" }))).toEqual([
      ["config", "--local", "core.longpaths", "true"],
    ]);
    expect(worktreeConfigCommands(createFakeHost({ os: "linux" }))).toEqual([]);
    expect(worktreeConfigCommands(createFakeHost({ os: "darwin" }))).toEqual([]);
  });

  it.runIf(hostPlatform().os === "win32")(
    "checks out a tracked file whose full path exceeds 260 characters",
    async () => {
      const segments = ["a", "b", "c", "d"].map((letter) => letter.repeat(60));
      const relative = join(...segments, "long-path-file.txt");
      await mkdir(join(repo, ...segments), { recursive: true });
      // No newline, so the check holds whatever the machine's line-ending settings are.
      await writeFile(join(repo, relative), "deep");
      git(repo, "-c", "core.longpaths=true", "add", ".");
      git(repo, "-c", "core.longpaths=true", "commit", "-q", "-m", "deep");
      const base = await g.resolveCommit(repo, "HEAD");
      const wt = join(dir, "wt");
      expect(join(wt, relative).length).toBeGreaterThan(260);

      await g.addWorktree({ repoDir: repo, path: wt, branch: "code60/long", base });

      expect(await readFile(join(wt, relative), "utf8")).toBe("deep");
      expect(git(wt, "config", "core.longpaths").trim()).toBe("true");
      expect(git(wt, "status", "--porcelain")).toBe("");
    },
  );

  it("lists worktrees and measures regular files without Git metadata or symlinks", async () => {
    const base = await g.resolveCommit(repo, "HEAD");
    const parent = join(dir, "worktrees with spaces");
    const wt = join(parent, "r1");
    await mkdir(parent);
    await g.addWorktree({ repoDir: repo, path: wt, branch: "code60/r1", base });
    await mkdir(join(wt, "nested"));
    await writeFile(join(wt, "nested", "data.txt"), "nested data");
    const external = join(dir, "external.txt");
    await writeFile(external, "outside");
    await symlink(external, join(wt, "external-link"));
    await symlink(parent, join(wt, "directory-link"), "dir");
    await writeFile(join(wt, "ignored.txt"), "ignored content");

    const worktrees = await g.listWorktrees(repo);
    expect(worktrees).toHaveLength(2);
    const linked = worktrees.find((worktree) => worktree.path === wt);
    expect(linked).toMatchObject({
      path: wt,
      branch: "code60/r1",
      sizeBytes:
        (await readFile(join(wt, "a.txt"))).length +
        (await readFile(join(wt, "b.txt"))).length +
        (await readFile(join(wt, ".gitignore"))).length +
        Buffer.byteLength("ignored content") +
        Buffer.byteLength("nested data"),
    });
    expect(worktrees.find((worktree) => worktree.path === repo)?.sizeBytes).toBe(
      Buffer.byteLength("one\nbee\nignored.txt\n"),
    );
    expect(linked?.createdAt === null || Number.isFinite(Date.parse(linked?.createdAt ?? ""))).toBe(
      true,
    );
  });

  it("lists externally created detached worktrees and skips missing paths", async () => {
    // A line break in the name proves the NUL-delimited listing; Windows allows none in a name.
    const detached = join(
      dir,
      process.platform === "win32" ? "detached worktree" : "detached\nworktree",
    );
    const missing = join(dir, "missing");
    git(repo, "worktree", "add", "--detach", detached, "HEAD");
    git(repo, "worktree", "add", "--detach", missing, "HEAD");
    await rm(missing, { recursive: true });
    const worktrees = await g.listWorktrees(detached);
    expect(worktrees.map((worktree) => worktree.path)).toEqual([repo, detached]);
    expect(worktrees[1]?.branch).toBeNull();
  });

  it("omits unrequested sizes and stops a hidden scan without returning a partial total", async () => {
    const unrequested = vi.fn(() => true);
    const inventory = await g.listWorktrees(repo, { sizes: false, current: unrequested });
    expect(inventory).toMatchObject([{ path: repo, sizeBytes: null }]);
    expect(unrequested).not.toHaveBeenCalled();
    let checks = 0;
    const interrupted = await g.listWorktrees(repo, { current: () => ++checks < 3 });
    expect(checks).toBe(3);
    expect(interrupted).toMatchObject([{ path: repo, sizeBytes: null }]);
    expect((await g.listWorktrees(repo))[0]?.sizeBytes).toBeGreaterThan(0);
  });

  it("parses NUL-delimited worktree fields, ignoring bare entries", () => {
    expect(
      parseWorktrees(
        "worktree /bare\0bare\0\0worktree /tree with\nspaces\0HEAD abc\0branch refs/heads/topic\0locked reason\0\0worktree /detached\0HEAD def\0detached\0\0",
      ),
    ).toEqual([
      { path: "/tree with\nspaces", branch: "topic" },
      { path: "/detached", branch: null },
    ]);
  });

  it("adds a worktree, diffs it with untracked files and commits, then removes it", async () => {
    const base = await g.resolveCommit(repo, "HEAD");
    const wt = join(dir, "repo.worktrees", "r1");
    await g.addWorktree({ repoDir: repo, path: wt, branch: "code60/r1", base });
    expect(git(wt, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("code60/r1");
    expect((await g.repoInfo(wt)).commonDir).toBe(join(repo, ".git"));

    await writeFile(join(wt, "a.txt"), "two\n");
    await writeFile(join(wt, "new.txt"), "fresh\n");
    await writeFile(join(wt, "ignored.txt"), "skip\n");
    await writeFile(join(wt, "committed.txt"), "agent commit\n");
    git(wt, "add", "committed.txt");
    git(wt, "-c", "user.email=a@b", "-c", "user.name=A", "commit", "-q", "-m", "agent");
    git(wt, "rm", "-q", "b.txt");
    const indexBefore = await readFile(join(repo, ".git", "worktrees", "r1", "index"));

    const diff = await g.diff(wt, base);
    expect(diff).toMatch(/^\+two$/m);
    expect(diff).toMatch(/^\+fresh$/m);
    expect(diff).toMatch(/^\+agent commit$/m);
    expect(diff).toMatch(/deleted file mode/);
    expect(diff).not.toMatch(/skip/);

    const files = await g.changedFiles(wt, base);
    expect(files.sort((x, y) => x.path.localeCompare(y.path))).toEqual([
      { path: "a.txt", status: "modified" },
      { path: "b.txt", status: "deleted" },
      { path: "committed.txt", status: "added" },
      { path: "new.txt", status: "untracked" },
    ]);
    expect(await readFile(join(repo, ".git", "worktrees", "r1", "index"))).toEqual(indexBefore);
    expect(git(wt, "status", "--porcelain")).toMatch(/^\?\? new.txt$/m);

    await g.removeWorktree(repo, wt, "code60/r1");
    expect(existsSync(wt)).toBe(false);
    expect(git(repo, "branch", "--list", "code60/r1").trim()).toBe("");
    await expect(g.removeWorktree(repo, wt, "code60/r1")).resolves.toBeUndefined();
  });

  it("removes a worktree whose directory the user already deleted", async () => {
    const base = await g.resolveCommit(repo, "HEAD");
    const wt = join(dir, "repo.worktrees", "r2");
    await g.addWorktree({ repoDir: repo, path: wt, branch: "code60/r2", base });
    await rm(wt, { recursive: true, force: true });
    await g.removeWorktree(repo, wt, "code60/r2");
    expect(
      parseWorktrees(git(repo, "worktree", "list", "--porcelain", "-z")).map((entry) => entry.path),
    ).not.toContain(wt);
    expect(git(repo, "branch", "--list", "code60/r2").trim()).toBe("");
  });

  describe("staged workflow commits and merges", () => {
    const lane = async (name: string) => {
      const path = join(dir, name);
      await g.addWorktree({ repoDir: repo, path, branch: `code60/${name}`, base: "HEAD" });
      return path;
    };

    it("commits a worktree to its own branch and merges it into another", async () => {
      const [target, work] = [await lane("target"), await lane("work")];
      const before = git(work, "rev-parse", "HEAD").trim();
      expect(await g.commitWorktree?.(work, "code60/work", "nothing")).toBe(before);
      await writeFile(join(work, "new.txt"), "new\n");
      await writeFile(join(work, "a.txt"), "changed\n");
      const tip = await g.commitWorktree?.(work, "code60/work", "Task T1");
      expect(tip).not.toBe(before);
      expect(git(work, "status", "--porcelain")).toBe("");

      const merged = await g.mergeBranch?.(target, "code60/target", "code60/work", "Merge T1");
      expect(merged).toEqual({ commit: git(target, "rev-parse", "HEAD").trim() });
      expect(await readFile(join(target, "new.txt"), "utf8")).toBe("new\n");
      expect(git(target, "log", "-1", "--format=%s").trim()).toBe("Merge T1");
      // The project's own branch is untouched.
      expect(await readFile(join(repo, "a.txt"), "utf8")).toBe("one\n");
    });

    it("writes Code60's own file in place of the build's before it commits (KB-SUB-002)", async () => {
      const work = await lane("work");
      const file = { path: ".code60/specs/s.md", text: "# Spec\n" };
      await mkdir(join(work, ".code60", "specs"), { recursive: true });
      await writeFile(join(work, ".code60", "specs", "s.md"), "an agent's edit\n");
      const tip = await g.commitWorktree?.(work, "code60/work", "Build", file);
      expect(git(work, "show", `${tip}:.code60/specs/s.md`)).toBe("# Spec\n");
      expect(git(work, "status", "--porcelain")).toBe("");
      expect(await readdir(join(work, ".code60", "specs"))).toEqual(["s.md"]);
      // The same file again changes nothing, and the tip stays.
      expect(await g.commitWorktree?.(work, "code60/work", "Again", file)).toBe(tip);
    });

    it("replaces a link at the file's path instead of writing through it (KB-SUB-002)", async () => {
      const work = await lane("work");
      const outside = join(dir, "outside.md");
      await writeFile(outside, "outside\n");
      await symlink(outside, join(work, "spec.md"));
      const tip = await g.commitWorktree?.(work, "code60/work", "Build", {
        path: "spec.md",
        text: "# Spec\n",
      });
      expect(await readFile(outside, "utf8")).toBe("outside\n");
      expect((await lstat(join(work, "spec.md"))).isFile()).toBe(true);
      expect(git(work, "show", `${tip}:spec.md`)).toBe("# Spec\n");
    });

    it("refuses a file Git ignores, a folder that is a link and a path that leaves the worktree (KB-SUB-002)", async () => {
      const work = await lane("work");
      expect(await g.ignored?.(repo, "ignored.txt")).toBe(true);
      expect(await g.ignored?.(repo, ".code60/specs/s.md")).toBe(false);
      await expect(
        g.commitWorktree?.(work, "code60/work", "Build", { path: "ignored.txt", text: "x" }),
      ).rejects.toThrow("Git ignores ignored.txt");
      const outside = join(dir, "outside");
      await mkdir(outside);
      await symlink(outside, join(work, ".code60"));
      await expect(
        g.commitWorktree?.(work, "code60/work", "Build", { path: ".code60/specs/s.md", text: "x" }),
      ).rejects.toThrow(".code60 is not a folder");
      expect(await readdir(outside)).toEqual([]);
      for (const path of ["../x.md", ".git/x", "a//b.md", "a\\b.md", "", "a/"])
        await expect(
          g.commitWorktree?.(work, "code60/work", "Build", { path, text: "x" }),
        ).rejects.toThrow("not a plain path");
      await mkdir(join(work, "folder.md"));
      await expect(
        g.commitWorktree?.(work, "code60/work", "Build", { path: "folder.md", text: "x" }),
      ).rejects.toThrow("a folder is in its place");
    });

    it("leaves the paths it is given out of a diff", async () => {
      const work = await lane("work");
      const base = git(work, "rev-parse", "HEAD").trim();
      await writeFile(join(work, "a.txt"), "changed\n");
      await mkdir(join(work, ".code60", "specs"), { recursive: true });
      await writeFile(join(work, ".code60", "specs", "s.md"), "# Spec\n");
      const left = await g.diff(work, base, undefined, [".code60/specs/s.md"]);
      expect(left).toContain("a.txt");
      expect(left).not.toContain("s.md");
      expect(await g.diff(work, base)).toContain("s.md");
    });

    it("leaves a conflict in place, then commits its resolution or aborts it", async () => {
      const [target, work] = [await lane("target"), await lane("work")];
      await writeFile(join(target, "a.txt"), "theirs\n");
      await g.commitWorktree?.(target, "code60/target", "theirs");
      await writeFile(join(work, "a.txt"), "ours\n");
      await g.commitWorktree?.(work, "code60/work", "ours");

      expect(await g.mergeBranch?.(work, "code60/work", "code60/target", "sync")).toEqual({
        conflicts: ["a.txt"],
      });
      expect(await readFile(join(work, "a.txt"), "utf8")).toContain("<<<<<<<");
      await g.abortMerge?.(work, "code60/work");
      expect(await readFile(join(work, "a.txt"), "utf8")).toBe("ours\n");
      await g.abortMerge?.(work, "code60/work");

      await g.mergeBranch?.(work, "code60/work", "code60/target", "sync");
      await writeFile(join(work, "a.txt"), "both\n");
      await g.commitWorktree?.(work, "code60/work", "resolved");
      expect(git(work, "log", "-1", "--format=%P").trim().split(" ")).toHaveLength(2);
      expect(await g.mergeBranch?.(target, "code60/target", "code60/work", "Merge")).toHaveProperty(
        "commit",
      );
      expect(await readFile(join(target, "a.txt"), "utf8")).toBe("both\n");
    });

    it("refuses the project's branches and uses a Code60 author when none is set", async () => {
      await expect(g.commitWorktree?.(repo, "main", "no")).rejects.toThrow("refusing to touch");
      const work = await lane("work");
      await expect(g.commitWorktree?.(work, "code60/other", "no")).rejects.toThrow(
        "refusing to touch branch 'code60/work'",
      );
      await expect(g.mergeBranch?.(work, "code60/work", "main", "no")).rejects.toThrow(
        "refusing to touch branch 'main'",
      );
      await expect(g.abortMerge?.(repo, "main")).rejects.toThrow("refusing to touch");

      git(repo, "config", "--unset", "user.email");
      git(repo, "config", "--unset", "user.name");
      await writeFile(join(work, "new.txt"), "new\n");
      await g.commitWorktree?.(work, "code60/work", "anonymous");
      expect(git(work, "log", "-1", "--format=%an <%ae>").trim()).toMatch(
        /^(Code60 <workflow@code60\.invalid>|.+ <.+>)$/,
      );
    });
  });

  it("refuses branches the tool did not create", async () => {
    await expect(g.removeWorktree(repo, join(dir, "x"), "main")).rejects.toThrow(/refusing/);
  });
});

describe("parseNameStatus", () => {
  it("parses renames and marks untracked additions", () => {
    const out = ["M", "a", "R100", "old", "new", "A", "u", "A", "c", ""].join("\0");
    expect(parseNameStatus(out, new Set(["u"]))).toEqual([
      { path: "a", status: "modified" },
      { path: "new", status: "renamed" },
      { path: "u", status: "untracked" },
      { path: "c", status: "added" },
    ]);
  });
});

describe("cancelled snapshot indexes", () => {
  it.each([
    ["diff", "add"],
    ["diff", "diff"],
    ["reviewSnapshot", "add"],
    ["reviewSnapshot", "write-tree"],
    ["reviewSnapshot", "cat-file"],
  ] as const)("removes the temporary index after cancelling %s in %s", async (operation, stage) => {
    const g = createGit();
    const base = await g.resolveCommit(repo, "HEAD");
    await writeFile(join(repo, "a.txt"), "changed\n");
    const originalIndex = await readFile(join(repo, ".git", "index"));
    const abort = new AbortController();
    const execute = gitExec.runGit;
    let temporary = "";
    let stalled = false;
    vi.spyOn(gitExec, "runGit").mockImplementation(async (args, cwd, options) => {
      temporary = options?.env?.GIT_INDEX_FILE ?? temporary;
      if (args[0] === stage) {
        stalled = true;
        expect(existsSync(temporary)).toBe(true);
        // Hold this phase in flight until the test cancels it.
        return new Promise<string>((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), {
            once: true,
          });
        });
      }
      return execute(args, cwd, options);
    });
    const pending = g[operation]?.(repo, base, abort.signal);
    const rejected = expect(pending).rejects.toThrow("cancelled");
    await vi.waitFor(() => expect(stalled).toBe(true));
    abort.abort(new Error("cancelled"));
    await rejected;
    expect(existsSync(dirname(temporary))).toBe(false);
    expect(await readFile(join(repo, ".git", "index"))).toEqual(originalIndex);
    expect(await readFile(join(repo, "a.txt"), "utf8")).toBe("changed\n");
  });
});

it("captures immutable structured review files with rename, binary and size limits without changing the index", async () => {
  const g = createGit();
  const base = await g.resolveCommit(repo, "HEAD");
  const index = await readFile(join(repo, ".git", "index"));
  git(repo, "mv", "b.txt", "renamed.txt");
  const staged = await readFile(join(repo, ".git", "index"));
  await writeFile(join(repo, "a.txt"), "after\n");
  await writeFile(join(repo, "binary.bin"), Buffer.from([0, 1, 2]));
  await writeFile(join(repo, "large.txt"), "x".repeat(1_048_577));
  const snapshot = await g.reviewSnapshot?.(repo, base);
  expect(snapshot?.files).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        path: "a.txt",
        original: "one\n",
        modified: "after\n",
        status: "modified",
      }),
      expect.objectContaining({ path: "renamed.txt", oldPath: "b.txt", status: "renamed" }),
      expect.objectContaining({ path: "binary.bin", limitation: "Binary or non-UTF-8 file" }),
      expect.objectContaining({ path: "large.txt", limitation: "File exceeds 1 MiB" }),
    ]),
  );
  expect(await readFile(join(repo, ".git", "index"))).toEqual(staged);
  expect(staged).not.toEqual(index);
  await writeFile(join(repo, "a.txt"), "later\n");
  expect(snapshot?.files.find((file) => file.path === "a.txt")?.modified).toBe("after\n");
});

it("shows valid UTF-8 containing U+FFFD or a BOM, and flags invalid UTF-8 as non-UTF-8", async () => {
  const g = createGit();
  const base = await g.resolveCommit(repo, "HEAD");
  await writeFile(join(repo, "replacement.txt"), "before � after\n");
  await writeFile(join(repo, "bom.txt"), "﻿bom\n");
  await writeFile(join(repo, "latin1.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
  const snapshot = await g.reviewSnapshot?.(repo, base);
  const file = (path: string) => snapshot?.files.find((entry) => entry.path === path);
  expect(file("replacement.txt")).toMatchObject({ modified: "before � after\n" });
  expect(file("replacement.txt")?.limitation).toBeUndefined();
  expect(file("bom.txt")).toMatchObject({ modified: "﻿bom\n" });
  expect(file("latin1.txt")).toMatchObject({
    modified: "",
    limitation: "Binary or non-UTF-8 file",
  });
});

it("detects same-second, same-byte-length edits without relying on the worktree index stat cache", async () => {
  const g = createGit();
  const base = await g.resolveCommit(repo, "HEAD");
  const filePath = join(repo, "a.txt");
  // "six\n" has the exact same byte length as "one\n"; restoring mtime/atime on the same fd mimics racy git.
  const handle = await open(filePath, "r+");
  try {
    const before = await handle.stat();
    await handle.write("six\n", 0, "utf8");
    await handle.utimes(before.atime, before.mtime);
  } finally {
    await handle.close();
  }

  const diff = await g.diff(repo, base);
  expect(diff).toMatch(/^-one$/m);
  expect(diff).toMatch(/^\+six$/m);

  const files = await g.changedFiles(repo, base);
  expect(files).toEqual([{ path: "a.txt", status: "modified" }]);

  const snapshot = await g.reviewSnapshot?.(repo, base);
  expect(snapshot?.files).toEqual([
    expect.objectContaining({
      path: "a.txt",
      status: "modified",
      original: "one\n",
      modified: "six\n",
    }),
  ]);
});
