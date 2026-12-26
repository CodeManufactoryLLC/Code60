import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatSession } from "../src/application/conversation-coordinator.js";
import {
  HostChatChanges,
  type HostChatChangesPorts,
} from "../src/application/host-chat-changes.js";
import type { Projects } from "../src/application/host-project-state.js";
import type { ReviewStore } from "../src/application/reviews.js";
import { defaultDeps, TaskLoop, type Workspace } from "../src/core/index.js";
import { PROCESS_CONDITION_WAIT_MS } from "./support/budgets.js";

// Two conversations orchestrate at once against one project folder, with real Git and journals.
vi.setConfig({
  testTimeout: PROCESS_CONDITION_WAIT_MS,
  hookTimeout: PROCESS_CONDITION_WAIT_MS,
});

let root: string;
let project: string;
let deps: ReturnType<typeof defaultDeps>;
let loop: TaskLoop;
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
const index = (entries: { id: string; bytes: number }[], generatedAt = "2026-12-09") =>
  `${JSON.stringify({ generatedAt, docs: entries }, null, 2)}\n`;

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
  await writeFile(
    join(project, "index.json"),
    index([
      { id: "a", bytes: 1 },
      { id: "b", bytes: 2 },
    ]),
  );
  git(project, "add", ".");
  git(project, "commit", "-qm", "baseline");
  // Saved but uncommitted work is part of what a worker starts from.
  await writeFile(join(project, "untracked.txt"), "saved\n");
  // The one set of journals the app keeps for the project folder.
  loop = new TaskLoop(project, join(root, "journals"), tasks());
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/**
 * One worker of one conversation: it starts from the project's saved files in its own checkout,
 * edits there, and Code60 merges the settled turn straight into the project, as the app does.
 */
async function worker(taskId: string, edits: Record<string, string>) {
  const base = await TaskLoop.coordinate([project], () => loop.baseline(taskId));
  const runId = randomUUID().slice(0, 8);
  const checkout = join(root, "workers", runId);
  await deps.git.addWorktree({ repoDir: project, path: checkout, branch: `code60/${runId}`, base });
  const edit = async (files: Record<string, string>) => {
    for (const [path, content] of Object.entries(files))
      await writeFile(join(checkout, path), content);
  };
  await edit(edits);
  return {
    /** A later turn of the same worker, in the same checkout. */
    edit,
    async merge() {
      const commit = await tasks().snapshot(checkout);
      return TaskLoop.coordinate([project], async () => {
        const proposal = await loop.prepare(taskId, randomUUID(), [{ runId, base, commit }]);
        if (!proposal.conflicts.length && proposal.changes.length)
          await loop.execute(taskId, proposal.id, "apply");
        return proposal;
      });
    },
  };
}

it("merges two conversations' workers into the project folder at the same time", async () => {
  const [first, second] = await Promise.all([
    worker(randomUUID(), { "shared.txt": "one\nFIRST\nthree\n" }),
    worker(randomUUID(), { "other.txt": "second\n" }),
  ]);
  const proposals = await Promise.all([first.merge(), second.merge()]);
  expect(proposals.flatMap((proposal) => proposal.conflicts)).toEqual([]);
  expect(await text(project, "shared.txt")).toBe("one\nFIRST\nthree\n");
  expect(await text(project, "other.txt")).toBe("second\n");
  // Nothing went to a separate tree or branch; the project's own branch is untouched.
  expect(git(project, "branch", "--list", "code60/chat-*")).toBe("");
  expect(git(project, "rev-list", "--count", "HEAD")).toBe("1");
});

it("writes nothing for a worker whose lines another chat changed first, then lands its revision", async () => {
  const firstTask = randomUUID();
  const secondTask = randomUUID();
  const [first, second] = await Promise.all([
    worker(firstTask, { "shared.txt": "one\nFIRST\nthree\n" }),
    worker(secondTask, { "shared.txt": "one\nSECOND\nthree\n", "other.txt": "second other\n" }),
  ]);
  await first.merge();
  const conflicted = await second.merge();
  expect(conflicted.conflicts.map((conflict) => conflict.path)).toEqual(["shared.txt"]);
  // All or nothing: the clean file is not written while another one conflicts.
  expect(await text(project, "shared.txt")).toBe("one\nFIRST\nthree\n");
  expect(await text(project, "other.txt")).toBe("other\n");

  // Code60 hands the conflict back; the worker rewrites the file against the current text.
  await loop.requestRevision(secondTask, conflicted.id);
  expect((await second.merge()).conflicts[0]?.reason).toContain("Revise this conflicting");
  await second.edit({ "shared.txt": "one\nFIRST and SECOND\nthree\n" });
  const revised = await second.merge();
  expect(revised.conflicts).toEqual([]);
  expect(await text(project, "shared.txt")).toBe("one\nFIRST and SECOND\nthree\n");
  expect(await text(project, "other.txt")).toBe("second other\n");
});

it("merges different entries of a generated JSON index although their lines are neighbours", async () => {
  const [first, second] = await Promise.all([
    worker(randomUUID(), {
      "index.json": index(
        [
          { id: "a", bytes: 10 },
          { id: "b", bytes: 2 },
        ],
        "2026-12-10",
      ),
    }),
    worker(randomUUID(), {
      "index.json": index(
        [
          { id: "a", bytes: 1 },
          { id: "b", bytes: 20 },
          { id: "c", bytes: 3 },
        ],
        "2026-12-10",
      ),
    }),
  ]);
  expect((await first.merge()).conflicts).toEqual([]);
  expect((await second.merge()).conflicts).toEqual([]);
  expect(await text(project, "index.json")).toBe(
    index(
      [
        { id: "a", bytes: 10 },
        { id: "b", bytes: 20 },
        { id: "c", bytes: 3 },
      ],
      "2026-12-10",
    ),
  );
  // The same value changed two ways is still a conflict.
  const [third, fourth] = await Promise.all([
    worker(randomUUID(), { "index.json": index([{ id: "a", bytes: 30 }], "2026-12-11") }),
    worker(randomUUID(), { "index.json": index([{ id: "a", bytes: 40 }], "2026-12-11") }),
  ]);
  await third.merge();
  expect((await fourth.merge()).conflicts.map((conflict) => conflict.path)).toEqual(["index.json"]);
});

/** A chat working tree as earlier builds made it, holding changes nobody applied. */
async function legacyTree(
  edits: Record<string, string>,
  ports: Partial<Pick<HostChatChangesPorts, "closing" | "exclusive" | "saveChat">> = {},
) {
  const id = randomUUID();
  const base = await tasks().snapshot(project);
  const branch = `code60/chat-${id}`;
  const path = join(root, "trees", `chat-${id}`);
  await deps.git.addWorktree({ repoDir: project, path, branch, base });
  for (const [file, content] of Object.entries(edits)) await writeFile(join(path, file), content);
  const session = { integration: { id, path: await realpath(path), branch, base } } as ChatSession;
  const state = {
    workspace: { dir: project, repo: { topLevel: project } } as Workspace,
    reviews: { project, root: join(root, "journals") } as ReviewStore,
    tasks: loop,
    taskOperation: undefined,
    gitOperation: false,
    warnings: [] as string[],
  };
  const saveChat = vi.fn(ports.saveChat ?? (async () => {}));
  const changes = new HostChatChanges({
    deps,
    projects: { current: { state } } as unknown as Projects,
    poller: { invalidate: () => {} },
    closing: () => false,
    requireWorkspace: () => state.workspace,
    databasePath: () => undefined,
    exclusive: (operation) => operation(),
    changed: () => {},
    ...ports,
    saveChat,
  });
  return { session, state, saveChat, land: () => changes.landLegacy(session) };
}

it("lands a legacy chat working tree's unapplied changes in the project once", async () => {
  const legacy = await legacyTree({ "shared.txt": "one\nLEGACY\nthree\n" });
  await legacy.land();
  expect(await text(project, "shared.txt")).toBe("one\nLEGACY\nthree\n");
  expect(legacy.session.integration).toBeUndefined();
  expect(legacy.saveChat).toHaveBeenCalledTimes(1);
  expect(legacy.state.warnings).toEqual([]);
  expect(legacy.state.taskOperation).toBeUndefined();
});

it("keeps a conflicting legacy tree's branch, writes nothing and says so", async () => {
  const legacy = await legacyTree({ "shared.txt": "one\nLEGACY\nthree\n", "other.txt": "x\n" });
  const branch = legacy.session.integration?.branch as string;
  await writeFile(join(project, "shared.txt"), "one\nNEWER\nthree\n");
  await legacy.land();
  expect(await text(project, "shared.txt")).toBe("one\nNEWER\nthree\n");
  expect(await text(project, "other.txt")).toBe("other\n");
  expect(legacy.state.warnings).toEqual([expect.stringContaining("shared.txt")]);
  expect(legacy.state.warnings[0]).toContain(branch);
  expect(git(project, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`)).not.toBe("");
  expect(legacy.session.integration).toBeUndefined();
});

it("forgets a legacy tree that was removed outside Code60, with a warning", async () => {
  const legacy = await legacyTree({});
  await rm(legacy.session.integration?.path ?? "", { recursive: true, force: true });
  await legacy.land();
  expect(legacy.session.integration).toBeUndefined();
  expect(legacy.state.warnings).toEqual([expect.stringContaining("is gone")]);
});

it("leaves a legacy tree for the next launch while another task operation runs", async () => {
  const legacy = await legacyTree({ "shared.txt": "one\nLEGACY\nthree\n" });
  const busy = { reviewId: "busy", abort: new AbortController(), done: Promise.resolve() };
  Object.assign(legacy.state, { taskOperation: busy });
  await legacy.land();
  expect(await text(project, "shared.txt")).toBe("one\ntwo\nthree\n");
  expect(legacy.session.integration).toBeDefined();
  expect(legacy.state.taskOperation).toBe(busy);
  expect(legacy.saveChat).not.toHaveBeenCalled();
});

it("keeps a legacy tree it cannot read and says why", async () => {
  const legacy = await legacyTree({});
  const path = legacy.session.integration?.path as string;
  // A plain folder where the checkout was: nothing to snapshot.
  await rm(path, { recursive: true, force: true });
  await mkdir(path);
  await legacy.land();
  expect(legacy.session.integration).toBeDefined();
  expect(legacy.state.warnings).toEqual([expect.stringContaining("could not be moved")]);
  expect(legacy.state.taskOperation).toBeUndefined();
});

it("stops quietly when the app starts stopping before a legacy tree can land", async () => {
  let closing = false;
  const legacy = await legacyTree(
    { "shared.txt": "one\nLEGACY\nthree\n" },
    {
      closing: () => closing,
      exclusive: async () => {
        closing = true;
        throw new Error("The app is stopping");
      },
    },
  );
  await expect(legacy.land()).resolves.toBeUndefined();
  expect(await text(project, "shared.txt")).toBe("one\ntwo\nthree\n");
  expect(legacy.session.integration).toBeDefined();
  expect(legacy.state.warnings).toEqual([]);
  expect(legacy.state.taskOperation).toBeUndefined();
});

it("keeps a legacy tree and says why when its project closed before the tree could land", async () => {
  const legacy = await legacyTree(
    { "shared.txt": "one\nLEGACY\nthree\n" },
    {
      exclusive: async () => {
        throw new Error("This project was closed.");
      },
    },
  );
  await expect(legacy.land()).resolves.toBeUndefined();
  expect(legacy.session.integration).toBeDefined();
  expect(legacy.state.warnings).toEqual([expect.stringContaining("This project was closed.")]);
});

it("says so when a removed legacy tree cannot be forgotten because the chat cannot be saved", async () => {
  const legacy = await legacyTree(
    {},
    {
      saveChat: async () => {
        throw new Error("ENOSPC: no space left on device");
      },
    },
  );
  const path = legacy.session.integration?.path as string;
  await rm(path, { recursive: true, force: true });
  await expect(legacy.land()).resolves.toBeUndefined();
  expect(legacy.state.warnings).toEqual([
    expect.stringContaining("is gone"),
    expect.stringContaining(`${path} could not be moved into the project: ENOSPC`),
  ]);
});
