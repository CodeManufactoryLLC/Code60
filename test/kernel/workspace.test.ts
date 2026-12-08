import { describe, expect, it } from "vitest";
import {
  bindBaseline,
  checkWorkspaceRequest,
  createCheckoutLocks,
  createWorktree,
  diff,
  diffTarget,
  prepareWorkspace,
  WorkspaceError,
} from "../../src/core/kernel/index.js";
import { kernelHarness } from "../support/kernel-harness.js";

const repo = { topLevel: "/repo" };

describe("kernel contract: workspace (K7)", () => {
  it("gives runs a worktree from the resolved base when the repository has a commit", async () => {
    const { git } = kernelHarness();
    expect(await prepareWorkspace(git, { dir: "/repo", repo })).toEqual({
      kind: "worktree",
      base: "c0ffee",
    });
    expect(await prepareWorkspace(git, { dir: "/repo", repo, mode: "worktree" })).toEqual({
      kind: "worktree",
      base: "c0ffee",
    });
  });

  it("falls back to the directory outside Git or before the first commit, and says why", async () => {
    const { git } = kernelHarness();
    expect(await prepareWorkspace(git, { dir: "/plain", repo: null })).toEqual({
      kind: "direct",
      reason: "not_a_repository",
    });
    git.resolveCommit = async () => {
      throw new Error("no commits");
    };
    expect(await prepareWorkspace(git, { dir: "/repo", repo })).toEqual({
      kind: "direct",
      reason: "no_commits",
    });
  });

  it("keeps explicit direct execution direct, even inside a committed repository", async () => {
    const { git } = kernelHarness();
    expect(await prepareWorkspace(git, { dir: "/repo", repo, mode: "direct" })).toEqual({
      kind: "direct",
    });
  });

  it("never falls back when isolation or a worktree is required", async () => {
    const { git } = kernelHarness();
    for (const wanted of [{ requireIsolation: true }, { mode: "worktree" as const }]) {
      const failure = await prepareWorkspace(git, { dir: "/plain", repo: null, ...wanted }).catch(
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(WorkspaceError);
      expect((failure as WorkspaceError).kind).toBe("refused");
    }
  });

  it("rejects direct execution combined with isolation or a base before reading anything", () => {
    expect(() => checkWorkspaceRequest({ mode: "direct", requireIsolation: true })).toThrow(
      "Direct execution cannot use isolation or a Git base.",
    );
    expect(() => checkWorkspaceRequest({ mode: "direct", base: "main" })).toThrow(WorkspaceError);
    expect(() => checkWorkspaceRequest({ mode: "worktree", base: "main" })).not.toThrow();
  });

  it("reports an explicit base it cannot use as invalid input", async () => {
    const { git } = kernelHarness();
    const outside = await prepareWorkspace(git, { dir: "/plain", repo: null, base: "main" }).catch(
      (error: unknown) => error,
    );
    expect((outside as WorkspaceError).kind).toBe("usage");
    expect((outside as WorkspaceError).message).toBe(
      "--base needs a Git repository, and /plain is not in one",
    );
    const unknown = await prepareWorkspace(git, { dir: "/repo", repo, base: "bad" }).catch(
      (error: unknown) => error,
    );
    expect((unknown as WorkspaceError).kind).toBe("usage");
    expect((unknown as WorkspaceError).message).toBe("unknown revision 'bad'");
  });

  it("creates the worktree and diffs it against its base", async () => {
    const { git } = kernelHarness();
    const spec = { repoDir: "/repo", path: "/worktrees/r1", branch: "code60/r1", base: "c0ffee" };
    await createWorktree(git, spec, new AbortController().signal);
    await createWorktree(git, spec);
    expect(git.worktrees).toEqual([spec, spec]);
    const target = diffTarget({ id: "r1", worktree: "/worktrees/r1", base: "c0ffee" });
    expect(target).toEqual({ worktree: "/worktrees/r1", base: "c0ffee" });
    expect(await diff(git, target)).toContain("diff --git");
  });

  it("refuses a diff for a discarded run or one without its own checkout", () => {
    expect(() =>
      diffTarget({ id: "r1", worktree: "/w", base: "c0ffee", discardedAt: "2026-11-02" }),
    ).toThrow("run r1 was discarded");
    expect(() => diffTarget({ id: "r1", worktree: "/plain", base: null })).toThrow(
      /ran directly in \/plain without a worktree/,
    );
  });

  it("binds a baseline once and never captures again for that binding", async () => {
    let captures = 0;
    const capture = async () => {
      captures += 1;
      return "a".repeat(40);
    };
    expect(await bindBaseline({ capture })).toEqual({ baseline: "a".repeat(40), bound: true });
    expect(await bindBaseline({ bound: "b".repeat(40), capture })).toEqual({
      baseline: "b".repeat(40),
      bound: false,
    });
    expect(await bindBaseline({ captured: "c".repeat(40), capture })).toEqual({
      baseline: "c".repeat(40),
      bound: true,
    });
    expect(captures).toBe(1);
    await expect(
      bindBaseline({ bound: "b".repeat(40), captured: "c".repeat(40), capture }),
    ).rejects.toThrow("already bound to another capture");
  });
});

describe("kernel contract: checkout writer lock (K6)", () => {
  it("lets one writer at a time into a checkout, in arrival order", async () => {
    const locks = createCheckoutLocks();
    const order: string[] = [];
    const release = await locks.acquire(["/repo"]);
    const second = locks.run(["/repo"], async () => {
      order.push("second");
    });
    const third = locks.run(["/repo"], async () => {
      order.push("third");
    });
    await Promise.resolve();
    expect(order).toEqual([]);
    order.push("first");
    release();
    await Promise.all([second, third]);
    expect(order).toEqual(["first", "second", "third"]);
  });

  it("treats nested checkouts as one and leaves unrelated ones alone", async () => {
    const locks = createCheckoutLocks();
    const release = await locks.acquire(["/repo"]);
    let nested = false;
    const inside = locks.run(["/repo/packages/app"], async () => {
      nested = true;
    });
    let other = false;
    await locks.run(["/elsewhere"], async () => {
      other = true;
    });
    expect(other).toBe(true);
    expect(nested).toBe(false);
    release();
    await inside;
    expect(nested).toBe(true);
  });

  it("does not let a failed writer block the next one", async () => {
    const locks = createCheckoutLocks();
    const failed = locks.run(["/repo"], async () => {
      throw new Error("write failed");
    });
    const next = locks.run(["/repo"], async () => "done");
    await expect(failed).rejects.toThrow("write failed");
    expect(await next).toBe("done");
  });
});
