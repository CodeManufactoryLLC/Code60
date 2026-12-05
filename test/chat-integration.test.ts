import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createIntegrationWorktree,
  DEFAULT_CONFIG,
  defaultDeps,
  type IntegrationWorktree,
  TaskLoop,
} from "../src/core/index.js";
import { PROCESS_CONDITION_WAIT_MS } from "./support/budgets.js";

// Two conversations orchestrate at once against one project, with real Git and real journals.
vi.setConfig({
  testTimeout: PROCESS_CONDITION_WAIT_MS,
  hookTimeout: PROCESS_CONDITION_WAIT_MS,
});

let root: string;
let project: string;
let deps: ReturnType<typeof defaultDeps>;
const env = () => ({ XDG_STATE_HOME: join(root, "state"), HOME: join(root, "home") });
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", `core.hooksPath=${join(root, "no-hooks")}`, ...args], {
    cwd,
    encoding: "utf8",
  }).trim();
const tasks = () => {
  const value = deps.git.tasks;
  if (!value) throw new Error("Missing task Git");
  return value;
};
const text = (directory: string, path: string) => readFile(join(directory, path), "utf8");

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "code60-chat-integration-")));
  project = join(root, "project");
  deps = defaultDeps();
  await mkdir(project);
  git(project, "init", "-q");
  git(project, "config", "core.autocrlf", "false");
  git(project, "config", "user.name", "Integration fixture");
  git(project, "config", "user.email", "integration@example.invalid");
  git(project, "config", "commit.gpgsign", "false");
  await writeFile(join(project, "shared.txt"), "one\ntwo\nthree\n");
  await writeFile(join(project, "other.txt"), "other\n");
  git(project, "add", ".");
  git(project, "commit", "-qm", "baseline");
  // Saved but uncommitted work is part of what a conversation starts from.
  await writeFile(join(project, "untracked.txt"), "saved\n");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** One orchestrator: its own working tree, the journals for it, and a way to merge a worker. */
async function conversation() {
  const id = randomUUID();
  const created = await createIntegrationWorktree(
    deps,
    { cwd: project, env: env(), id },
    DEFAULT_CONFIG,
  );
  const integration: IntegrationWorktree = { ...created, path: await realpath(created.path) };
  const loop = new TaskLoop(integration.path, join(root, "journals", id), tasks());
  return {
    id,
    integration,
    /** A worker edits its own checkout of this conversation's tree; Code60 merges the result. */
    async worker(path: string, content: string) {
      const taskId = randomUUID();
      const base = await loop.baseline(taskId);
      const runId = randomUUID().slice(0, 8);
      const checkout = join(root, "workers", runId);
      await deps.git.addWorktree({
        repoDir: project,
        path: checkout,
        branch: `code60/${runId}`,
        base,
      });
      await writeFile(join(checkout, path), content);
      const commit = await tasks().snapshot(checkout);
      const proposal = await loop.prepare(taskId, randomUUID(), [{ runId, base, commit }]);
      expect(proposal.conflicts).toEqual([]);
      await loop.execute(taskId, proposal.id, "apply");
    },
  };
}
/** The user's Apply to project: the whole working tree, as one journaled operation. */
async function apply(target: Awaited<ReturnType<typeof conversation>>) {
  const loop = new TaskLoop(project, join(root, "journals", "project"), tasks());
  const commit = await tasks().snapshot(target.integration.path);
  const proposal = await loop.prepare(target.id, randomUUID(), [
    { runId: target.id, base: target.integration.base, commit },
  ]);
  if (!proposal.conflicts.length && proposal.changes.length)
    await loop.execute(target.id, proposal.id, "apply");
  return { loop, proposal };
}

it("starts each conversation from the project's saved files in its own checkout and branch", async () => {
  const [first, second] = await Promise.all([conversation(), conversation()]);
  expect(first.integration.path).not.toBe(second.integration.path);
  expect(first.integration.branch).toBe(`code60/chat-${first.id}`);
  expect(git(first.integration.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe(
    first.integration.branch,
  );
  for (const { integration } of [first, second]) {
    expect(await text(integration.path, "shared.txt")).toBe("one\ntwo\nthree\n");
    expect(await text(integration.path, "untracked.txt")).toBe("saved\n");
  }
  // The project's own branch, index and files are untouched.
  expect(git(project, "status", "--porcelain")).toBe("?? untracked.txt");
  await expect(
    createIntegrationWorktree(deps, { cwd: project, env: env(), id: "not-a-uuid" }, DEFAULT_CONFIG),
  ).rejects.toThrow("Invalid conversation working tree identity");
  await mkdir(join(project, "nested"));
  await expect(
    createIntegrationWorktree(
      deps,
      { cwd: join(project, "nested"), env: env(), id: randomUUID() },
      DEFAULT_CONFIG,
    ),
  ).rejects.toThrow("Open the repository root");
});

it("lets two orchestrators merge workers at the same time without touching each other or the project", async () => {
  const [first, second] = await Promise.all([conversation(), conversation()]);
  // Both change the same line of the same file, concurrently: the case that used to collide.
  await Promise.all([
    first.worker("shared.txt", "one\nFIRST\nthree\n"),
    second.worker("shared.txt", "one\nSECOND\nthree\n"),
  ]);
  expect(await text(first.integration.path, "shared.txt")).toBe("one\nFIRST\nthree\n");
  expect(await text(second.integration.path, "shared.txt")).toBe("one\nSECOND\nthree\n");
  expect(await text(project, "shared.txt")).toBe("one\ntwo\nthree\n");
  // A later worker of the same conversation builds on what that conversation already merged.
  await first.worker("other.txt", "first other\n");
  expect(await text(first.integration.path, "shared.txt")).toBe("one\nFIRST\nthree\n");
  expect(await text(second.integration.path, "other.txt")).toBe("other\n");
  expect(git(project, "status", "--porcelain")).toBe("?? untracked.txt");
});

it("applies one conversation to the project, reports the other's conflict and writes nothing for it", async () => {
  const [first, second] = await Promise.all([conversation(), conversation()]);
  await first.worker("shared.txt", "one\nFIRST\nthree\n");
  await second.worker("shared.txt", "one\nSECOND\nthree\n");
  await second.worker("other.txt", "second other\n");

  const applied = await apply(first);
  expect(applied.proposal.changes.map((change) => change.path)).toEqual(["shared.txt"]);
  expect(await text(project, "shared.txt")).toBe("one\nFIRST\nthree\n");

  const conflicted = await apply(second);
  expect(conflicted.proposal.conflicts.map((conflict) => conflict.path)).toEqual(["shared.txt"]);
  // All or nothing: the clean file is not written while another one conflicts.
  expect(await text(project, "shared.txt")).toBe("one\nFIRST\nthree\n");
  expect(await text(project, "other.txt")).toBe("other\n");

  // The user asks for a revision; a worker rewrites the file against the project's current text.
  await conflicted.loop.requestRevision(second.id, conflicted.proposal.id);
  await second.worker("shared.txt", "one\nFIRST and SECOND\nthree\n");
  const revised = await apply(second);
  expect(revised.proposal.conflicts).toEqual([]);
  expect(await text(project, "shared.txt")).toBe("one\nFIRST and SECOND\nthree\n");
  expect(await text(project, "other.txt")).toBe("second other\n");

  // Undo takes back only the latest application of that conversation.
  await revised.loop.execute(second.id, revised.proposal.id, "undo");
  expect(await text(project, "shared.txt")).toBe("one\nFIRST\nthree\n");
  expect(await text(project, "other.txt")).toBe("other\n");
});

it("applies only what changed since the conversation's last application", async () => {
  const chat = await conversation();
  await chat.worker("shared.txt", "one\nFIRST\nthree\n");
  await apply(chat);
  await writeFile(join(project, "shared.txt"), "one\nFIRST\nthree\nuser line\n");
  await chat.worker("other.txt", "later\n");
  const next = await apply(chat);
  expect(next.proposal.changes.map((change) => change.path)).toEqual(["other.txt"]);
  expect(await text(project, "shared.txt")).toBe("one\nFIRST\nthree\nuser line\n");
  expect(await text(project, "other.txt")).toBe("later\n");
});
