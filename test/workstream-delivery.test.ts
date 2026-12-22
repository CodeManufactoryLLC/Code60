import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { workstreamDelivery } from "../src/gateway/workstream-delivery.js";
import { createGit } from "../src/git/index.js";

let root: string;
let repo: string;
let tree: string;
const BRANCH = "code60/claude-1";
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "code60-workstream-delivery-")));
  repo = join(root, "shop");
  tree = join(root, "tree");
  git(root, "init", "-q", "-b", "main", repo);
  git(repo, "config", "user.name", "T");
  git(repo, "config", "user.email", "t@example.com");
  await writeFile(join(repo, "a.txt"), "one\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "Start");
  git(repo, "worktree", "add", "-q", "-b", BRANCH, tree);
});
afterEach(() => rm(root, { recursive: true, force: true }));

function delivery(service: object = {}) {
  const review = vi.fn(async () => ({ decision: "approve" as const, summary: "", findings: [] }));
  const push = vi.fn(async () => "");
  const made = workstreamDelivery({
    github: {
      forProject: (_directory, operation) => operation(service as never),
      pushFactoryBranch: push,
      fetchFactoryBase: async () => git(repo, "rev-parse", "main"),
    },
    git: createGit(),
    review,
    usage: { turnTime: () => 7 },
  });
  return { made, review, push };
}

it("tells uncommitted work from committed, and commits it only when given a message", async () => {
  const { made, review, push } = delivery();
  const start = git(repo, "rev-parse", "main");
  expect(await made.tip(repo, BRANCH)).toEqual({ commit: start, uncommitted: false });
  const nothing = { branch: BRANCH, commit: start, base: "main", title: "A", brief: "B" };
  await expect(made.review(repo, nothing, "chat")).rejects.toThrow("no committed changes");
  await writeFile(join(tree, "b.txt"), "two\n");
  expect(await made.tip(repo, BRANCH)).toEqual({ commit: start, uncommitted: true });
  await expect(made.update(repo, BRANCH, "main")).rejects.toThrow("uncommitted files");
  const { commit, uncommitted } = await made.tip(repo, BRANCH, "Add b");
  expect(uncommitted).toBe(false);
  expect(git(repo, "log", "-1", "--format=%s", commit)).toBe("Add b");
  await made.push(repo, BRANCH, commit);
  expect(push).toHaveBeenCalledWith(repo, BRANCH, BRANCH, commit, undefined);
  await made.review(repo, { ...nothing, commit }, "chat");
  expect(review).toHaveBeenCalledWith(
    expect.objectContaining({ title: "A", intent: "B", diff: expect.stringContaining("b.txt") }),
    undefined,
    "",
    expect.any(Function),
    "chat",
  );
  expect(made.turnTime([], 0)).toBe(7);
});

it("brings the branch up to date in its own worktree", async () => {
  const { made } = delivery();
  await writeFile(join(repo, "c.txt"), "three\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "Later");
  expect(await made.update(repo, BRANCH, "main")).toMatchObject({ merged: true, conflicts: [] });
  expect(git(tree, "ls-files")).toContain("c.txt");
  git(repo, "worktree", "remove", tree);
  await expect(made.update(repo, BRANCH, "main")).rejects.toThrow("no worktree");
  // The branch itself is still there to deliver.
  expect((await made.tip(repo, BRANCH)).uncommitted).toBe(false);
});

it("turns GitHub's refusals into errors that say whether the change may have happened", async () => {
  const refused = { done: false, problem: "network", uncertain: true, queued: false };
  const { made } = delivery({ mergePull: async () => refused, write: async () => refused });
  const merge = { number: 1, head: "1".repeat(40), method: "squash" as const };
  await expect(made.merge(repo, merge)).rejects.toMatchObject({ uncertain: true });
  await expect(
    made.write(repo, { action: "rerun-failed", number: 1, head: merge.head }),
  ).rejects.toMatchObject({ uncertain: true });
  const done = { done: true, problem: null, uncertain: false, queued: true };
  const queued = delivery({ mergePull: async () => done });
  expect(await queued.made.merge(repo, merge)).toEqual({ queued: true });
});
