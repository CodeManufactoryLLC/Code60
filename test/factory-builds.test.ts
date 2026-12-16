import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopWorkflows, type FactoryBuilds } from "../src/application/index.js";
import { type CoreDeps, defaultDeps } from "../src/core/index.js";
import { factoryBuilds, startFactoryLoop } from "../src/gateway/factory-builds.js";
import { createGit } from "../src/git/index.js";
import { FakeAgents } from "./fakes.js";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A Factory build makes a worktree and runs two agent turns before it settles. */
const BUILD_WAIT_MS = 10_000;

async function setup(defaultProvider: string | null = "claude") {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "c60-factory-")));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  await fs.mkdir(repo);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { stdio: ["ignore", "pipe", "pipe"] })
      .toString()
      .trim();
  git("init", "-b", "main");
  git("config", "user.email", "test@code60.dev");
  git("config", "user.name", "Code60 Test");
  await fs.writeFile(join(repo, "README.md"), "# Base\n");
  git("add", ".");
  git("commit", "-m", "init");
  const env = {
    ...process.env,
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_STATE_HOME: join(root, "state"),
  };
  let hang = false;
  const agents = new FakeAgents((text, session) => {
    if (hang) return "hang";
    session.update({
      type: "message",
      text: JSON.stringify(
        text.includes("Independently verify")
          ? { kind: "verdict", decision: "accept", reason: "Verified" }
          : { kind: "result", summary: "Built" },
      ),
    });
    return "end_turn";
  });
  /** Check commands the engine ran itself, with the folder each ran in. */
  const checkCalls: { command: string; cwd: string }[] = [];
  const deps: CoreDeps = {
    ...defaultDeps(),
    agents,
    workflowChecks: async (command, { cwd }) => {
      checkCalls.push({ command, cwd });
      return { exitCode: 0, durationMs: 3, timedOut: false, cancelled: false, output: "" };
    },
  };
  const workflows = new DesktopWorkflows(
    env,
    deps,
    async () => null,
    async () => ({ message: "ok" }),
    {
      list: () => ({
        providers: [{ id: "claude", name: "Claude", ready: true }],
        defaultProvider: "claude",
      }),
      resolve: (providerId, cwd) => ({ name: providerId, command: ["fake-claude"], cwd }),
    },
  );
  cleanups.push(() => workflows.close());
  const delivery = {
    pushFactoryBranch: vi.fn(async () => "a".repeat(40)),
    // As GitHub would answer: the tip of the base branch, which the fetch brings into the project.
    fetchFactoryBase: vi.fn(async (_directory: string, base: string) =>
      git("rev-parse", `refs/heads/${base}`),
    ),
    openFactoryPullRequest: vi.fn(async () => ({ repository: "acme/widgets", number: 12 })),
    commentFactoryPullRequest: vi.fn(async () => ({ done: true, uncertain: false })),
    review: vi.fn(),
    factoryPull: vi.fn(),
    factoryCommitChecks: vi.fn(),
    factoryMerge: vi.fn(),
    factoryStageLabel: vi.fn(),
  };
  const builds = factoryBuilds(workflows, () => defaultProvider, delivery);
  const input = (workflowId = randomUUID()): Parameters<FactoryBuilds["start"]>[0] => ({
    workflowId,
    taskId: randomUUID(),
    specId: randomUUID(),
    specRevision: 7,
    name: "Inbox alerts",
    repository: repo,
    baseBranch: "main",
    // As the Factory's fetch of GitHub's base branch would return it.
    baseCommit: git("rev-parse", "refs/heads/main"),
    branch: `code60/factory-${workflowId}`,
    tasks: [{ name: "Add the store", instructions: "Add it", verify: "It exists", checks: [] }],
    autoApprove: false,
    maxMinutes: 90,
  });
  return {
    workflows,
    builds,
    input,
    git,
    repo,
    delivery,
    checkCalls,
    hold: () => {
      hang = true;
    },
  };
}

describe("Factory builds as workflows", () => {
  it("has the engine run only the check command saved in the Factory's settings", async () => {
    const { workflows, builds, input, checkCalls } = await setup();
    const plain = input();
    expect(await builds.start(plain)).toBe("started");
    await vi.waitFor(async () => expect(await builds.state(plain.workflowId)).toBe("completed"), {
      timeout: BUILD_WAIT_MS,
    });
    // Without a saved check command the engine runs nothing.
    expect(checkCalls).toEqual([]);

    const checked = { ...input(), checkCommand: "npm run check" };
    expect(await builds.start(checked)).toBe("started");
    await vi.waitFor(async () => expect(await builds.state(checked.workflowId)).toBe("completed"), {
      timeout: BUILD_WAIT_MS,
    });
    const record = await workflows.readScheduledState(checked.workflowId);
    expect(checkCalls).toEqual([{ command: "npm run check", cwd: record?.worktree }]);
    expect(record?.snapshot?.accepted[0]?.verdict.ran).toEqual([
      { command: "npm run check", exitCode: 0, durationMs: 3 },
    ]);
  });

  it("starts a build from exactly the commit fetched from GitHub, never the local branch (SEC-4.5.17)", async () => {
    const { workflows, builds, input, git, repo, delivery } = await setup();
    const local = git("rev-parse", "HEAD");
    await fs.writeFile(join(repo, "README.md"), "# Base, as GitHub has it\n");
    git("commit", "-am", "pushed from elsewhere");
    const fetched = git("rev-parse", "HEAD");
    // The person's main checkout never moved; only the fetch brought GitHub's commit in.
    git("reset", "--hard", local);
    delivery.fetchFactoryBase.mockResolvedValueOnce(fetched);

    expect(await builds.base(repo, "main")).toBe(fetched);
    expect(delivery.fetchFactoryBase).toHaveBeenCalledExactlyOnceWith(repo, "main");
    const build = { ...input(), baseCommit: fetched };
    expect(await builds.start(build)).toBe("started");
    await vi.waitFor(async () => expect(await builds.state(build.workflowId)).toBe("completed"), {
      timeout: BUILD_WAIT_MS,
    });
    const record = await workflows.readScheduledState(build.workflowId);
    expect(record?.baseline).toBe(fetched);
    expect(git("rev-parse", `refs/heads/${build.branch}`)).toBe(fetched);
    expect(git("rev-parse", "refs/heads/main")).toBe(local);
  });

  it("refuses a base commit that is not a full hash or not in the repository", async () => {
    const { builds, input } = await setup();
    await expect(builds.start({ ...input(), baseCommit: "main" })).rejects.toThrow(
      "The base commit is not a full hash.",
    );
    await expect(builds.start({ ...input(), baseCommit: "c".repeat(40) })).rejects.toThrow(
      "The base commit is not in this repository.",
    );
  });

  it("passes on the words of a fetch that failed", async () => {
    const { builds, repo, delivery } = await setup();
    delivery.fetchFactoryBase.mockRejectedValueOnce(
      new Error("Git could not read the branch main of acme/widgets on GitHub."),
    );
    await expect(builds.base(repo, "main")).rejects.toThrow(
      "Git could not read the branch main of acme/widgets on GitHub.",
    );
  });

  it("runs a build on the Factory's branch and reports how it ended", async () => {
    const { workflows, builds, input, git } = await setup();
    const build = input();
    const repo = build.repository;
    expect(await builds.state(build.workflowId)).toBe("missing");
    expect(await builds.start(build)).toBe("started");
    await vi.waitFor(async () => expect(await builds.state(build.workflowId)).toBe("completed"), {
      timeout: BUILD_WAIT_MS,
    });
    const record = await workflows.readScheduledState(build.workflowId);
    expect(record).toMatchObject({
      name: "Inbox alerts",
      branch: build.branch,
      baseBranch: "main",
      origin: {
        kind: "factory",
        taskId: build.taskId,
        specId: build.specId,
        specRevision: 7,
      },
      definition: { autoApprove: false, workflowTimeoutMinutes: 90, repairs: 2, retries: 2 },
    });
    expect(git("branch", "--list", build.branch)).toContain(build.branch);

    // A plain workflow leaves its changes uncommitted: the Factory commits them before it pushes.
    await expect(workflows.commitScheduled(randomUUID(), "x")).rejects.toThrow("has not ended");
    await fs.writeFile(join(record?.worktree ?? "", "inbox.ts"), "export const unread = 1;\n");
    const built = await workflows.commitScheduled(build.workflowId, "Inbox alerts");
    expect(git("rev-parse", `refs/heads/${build.branch}`)).toBe(built);
    expect(git("log", "-1", "--format=%s", built)).toBe("Inbox alerts");
    expect(git("show", "--stat", "--format=", built)).toContain("inbox.ts");
    // Nothing new to commit gives the same commit again.
    expect(await workflows.commitScheduled(build.workflowId, "Again")).toBe(built);
    const whole = await workflows.readScheduledDiffFrom(
      build.workflowId,
      build.workflowId,
      150_000,
    );
    expect(whole).toMatchObject({ truncated: false, head: built, branch: build.branch });
    expect(whole.text).toContain("+export const unread = 1;");
    expect(
      await workflows.readScheduledDiffFrom(build.workflowId, build.workflowId, 10),
    ).toMatchObject({
      truncated: true,
    });
    await expect(
      workflows.readScheduledDiffFrom(build.workflowId, randomUUID(), 10),
    ).rejects.toThrow("Unknown workflow");

    // A repair starts from the build's branch, and its diff is read against the build's start.
    const repair = {
      ...input(),
      baseBranch: build.branch,
      baseCommit: git("rev-parse", `refs/heads/${build.branch}`),
    };
    expect(await builds.start(repair)).toBe("started");
    await vi.waitFor(async () => expect(await builds.state(repair.workflowId)).toBe("completed"), {
      timeout: BUILD_WAIT_MS,
    });
    const repaired = await workflows.readScheduledState(repair.workflowId);
    await fs.writeFile(join(repaired?.worktree ?? "", "inbox.ts"), "export const unread = 2;\n");
    const fixed = await workflows.commitScheduled(repair.workflowId, "Repair after review 1");
    const both = await workflows.readScheduledDiffFrom(
      repair.workflowId,
      build.workflowId,
      150_000,
    );
    expect(both.head).toBe(fixed);
    expect(both.text).toContain("+export const unread = 2;");
    expect(both.text).not.toContain("unread = 1;");
    // The paths a merge is judged by come from Git, between the build's start and the commit.
    await fs.mkdir(join(repaired?.worktree ?? "", ".github"));
    await fs.writeFile(join(repaired?.worktree ?? "", ".github", "ci.yml"), "on: push\n");
    const guarded = await workflows.commitScheduled(repair.workflowId, "Repair after review 2");
    expect(await builds.paths(repair.workflowId, build.workflowId, fixed)).toEqual(["inbox.ts"]);
    expect((await builds.paths(repair.workflowId, build.workflowId, guarded)).sort()).toEqual([
      ".github/ci.yml",
      "inbox.ts",
    ]);
    await expect(builds.paths(repair.workflowId, randomUUID(), fixed)).rejects.toThrow(
      "Unknown workflow",
    );

    // After a merge the task's worktrees and local branches go; another task's stay.
    expect(await workflows.removeScheduled(randomUUID())).toBe(0);
    expect(git("worktree", "list")).toContain(record?.worktree ?? "?");

    // The branch a build leaves is one the Factory's push accepts (SEC-4.5.11).
    const origin = join(repo, "..", "origin.git");
    execFileSync("git", ["init", "-q", "--bare", origin]);
    git("remote", "add", "origin", origin);
    const tip = git("rev-parse", `refs/heads/${build.branch}`);
    await createGit({ pushUrl: () => origin }).pushFactoryBranch?.(
      repo,
      build.branch,
      tip,
      build.branch,
      { repository: { owner: "acme", name: "widgets" }, token: "ghu_factory_builds" },
    );
    expect(
      execFileSync("git", ["-C", origin, "rev-parse", `refs/heads/${build.branch}`])
        .toString()
        .trim(),
    ).toBe(tip);

    // Once merged, the task's own worktree and local branch go; the other task's stay.
    await builds.tidy(build.taskId);
    expect(git("worktree", "list")).not.toContain(record?.worktree ?? "?");
    expect(git("branch", "--list", build.branch)).toBe("");
    expect(git("worktree", "list")).toContain(repaired?.worktree ?? "?");
    // Nothing is left to remove, and nothing throws.
    await builds.tidy(build.taskId);
    expect(await workflows.removeScheduled(build.taskId)).toBe(0);
  });

  it("merges a moved base branch into the build's branch, and has a repair of the same run resolve it (SEC-4.5.17)", async () => {
    const { workflows, builds, input, git, repo, delivery } = await setup();
    const build = input();
    const done = () =>
      vi.waitFor(async () => expect(await builds.state(build.workflowId)).toBe("completed"), {
        timeout: BUILD_WAIT_MS,
      });
    await builds.start(build);
    await done();
    const worktree = (await workflows.readScheduledState(build.workflowId))?.worktree ?? "";
    await fs.writeFile(join(worktree, "README.md"), "# Built\n");
    await fs.writeFile(join(worktree, "inbox.ts"), "export const unread = 1;\n");
    const built = await workflows.commitScheduled(build.workflowId, "Inbox alerts");

    // The base branch moved under the pull request: the same line, and a file of its own.
    await fs.writeFile(join(repo, "README.md"), "# Moved\n");
    await fs.writeFile(join(repo, "other.ts"), "export const other = 1;\n");
    git("add", ".");
    git("commit", "-m", "Landed meanwhile");
    const base = git("rev-parse", "main");
    delivery.fetchFactoryBase.mockResolvedValue(base);

    const update = { repository: repo, workflowId: build.workflowId, base: "main" };
    expect(await builds.update(update)).toEqual({ base, conflicts: ["README.md"] });
    const merged = git("rev-parse", `refs/heads/${build.branch}`);
    expect(git("rev-list", "--parents", "-1", merged).split(" ")).toEqual([merged, built, base]);
    expect(await fs.readFile(join(worktree, "README.md"), "utf8")).toContain("<<<<<<< HEAD");
    // Asked again before the repair ran, it names the same files and merges nothing more.
    expect(await builds.update(update)).toEqual({ base, conflicts: ["README.md"] });
    expect(git("rev-parse", `refs/heads/${build.branch}`)).toBe(merged);

    // The repair is one more task of the run that built the task, in the same worktree.
    expect(
      await builds.repair({
        workflowId: build.workflowId,
        tasks: [
          {
            name: "Resolve the merge with the base branch 1",
            instructions: "Resolve",
            verify: "Resolved",
            checks: [],
          },
        ],
      }),
    ).toBe("started");
    await done();
    await fs.writeFile(join(worktree, "README.md"), "# Built and moved\n");
    const resolved = await workflows.commitScheduled(build.workflowId, "Merge the base branch");
    expect(git("merge-base", "--is-ancestor", base, resolved)).toBe("");
    expect(await builds.update(update)).toEqual({ base, conflicts: [] });

    // Against the base as merged, a review sees the task's change and not the base branch's.
    const diff = await builds.diff(build.workflowId, build.workflowId, base);
    expect(diff.head).toBe(resolved);
    expect(diff.text).toContain("inbox.ts");
    expect(diff.text).not.toContain("other.ts");
    expect((await builds.diff(build.workflowId, build.workflowId)).text).toContain("other.ts");
    expect(await builds.paths(build.workflowId, build.workflowId, resolved, base)).toEqual([
      "README.md",
      "inbox.ts",
    ]);
  });

  it("repairs in the build's own run, records its steps there, and lets the run decide a stopped step", async () => {
    const { workflows, builds, input, git, hold } = await setup();
    const build = input();
    const done = () =>
      vi.waitFor(async () => expect(await builds.state(build.workflowId)).toBe("completed"), {
        timeout: BUILD_WAIT_MS,
      });
    const repair = {
      workflowId: build.workflowId,
      tasks: [
        { name: "Fix what the review found 1", instructions: "Fix", verify: "Fixed", checks: [] },
      ],
    };
    expect(await builds.stopped(build.workflowId, "merge", "Refused.")).toBe("unavailable");
    await builds.start(build);
    await done();
    const first = await workflows.readScheduledState(build.workflowId);
    await fs.writeFile(join(first?.worktree ?? "", "inbox.ts"), "export const unread = 1;\n");
    const built = await workflows.commitScheduled(build.workflowId, "Inbox alerts");

    // The repair is one more task of the same run, in the same worktree and on the same branch.
    expect(await builds.repair(repair)).toBe("started");
    await done();
    const repaired = await workflows.readScheduledState(build.workflowId);
    expect(repaired?.snapshot).toMatchObject({
      runId: first?.snapshot?.runId,
      status: "completed",
      planRevision: 1,
      tasks: [
        { name: "Add the store", state: "accepted" },
        { name: "Fix what the review found 1", state: "accepted" },
      ],
    });
    expect(repaired?.definition.tasks.map((task) => task.name)).toEqual([
      "Add the store",
      "Fix what the review found 1",
    ]);
    expect(repaired?.worktree).toBe(first?.worktree);
    await fs.writeFile(join(first?.worktree ?? "", "inbox.ts"), "export const unread = 2;\n");
    const fixed = await workflows.commitScheduled(build.workflowId, "Repair after review 1");
    expect(git("rev-parse", `refs/heads/${build.branch}`)).toBe(fixed);
    expect(git("rev-parse", `${fixed}~1`)).toBe(built);

    // Each step after the build is on the run's own record.
    await builds.report(build.workflowId, "push and pull request", "Pushed.");
    await builds.report(build.workflowId, "review", "Waiting for the reviewer.");
    await builds.report(randomUUID(), "review", "Nothing to record this on.");
    expect(
      (await workflows.readScheduledState(build.workflowId))?.snapshot?.delivery,
    ).toMatchObject([
      { stage: "push and pull request", note: "Pushed." },
      { stage: "review", note: "Waiting for the reviewer." },
    ]);

    // A stopped step is taken again once by the run's own rule; after that the run asks.
    expect(await builds.stopped(build.workflowId, "merge", "GitHub refused the merge.")).toBe(
      "continue",
    );
    expect(await builds.state(build.workflowId)).toBe("completed");
    expect(await builds.stopped(build.workflowId, "merge", "GitHub refused the merge.")).toBe(
      "asked",
    );
    expect(await builds.state(build.workflowId)).toBe("waiting");
    const asked = await workflows.readScheduledState(build.workflowId);
    expect(asked?.snapshot?.decision?.text).toContain(
      'After the build, the step "merge" stopped: GitHub refused the merge.',
    );
    // The person answers on the workflow, as for any question of a workflow.
    await workflows.request({ action: "resume", id: build.workflowId });
    expect(await builds.state(build.workflowId)).toBe("completed");

    // A repair waits while another workflow uses the checkout.
    hold();
    const other = input();
    await builds.start(other);
    expect(await builds.repair(repair)).toBe("busy");
    await builds.cancel(other.workflowId);
  });

  it("says busy while another workflow uses the checkout, and cancels a build", async () => {
    const { builds, input, hold } = await setup();
    hold();
    const first = input();
    expect(await builds.start(first)).toBe("started");
    expect(await builds.state(first.workflowId)).toBe("running");
    expect(await builds.start(input())).toBe("busy");
    await builds.cancel(first.workflowId);
    await vi.waitFor(async () => expect(await builds.state(first.workflowId)).toBe("cancelled"), {
      timeout: BUILD_WAIT_MS,
    });
  });

  it("refuses to start without a verified provider", async () => {
    const none = await setup(null);
    await expect(none.builds.start(none.input())).rejects.toThrow(
      "Connect a verified provider first.",
    );
  });
});

describe("Factory loop", () => {
  it("ticks until stopped and survives a tick that fails", async () => {
    let ticks = 0;
    const stop = startFactoryLoop(async () => {
      ticks++;
      if (ticks === 1) throw new Error("No database");
    }, 1);
    await vi.waitFor(() => expect(ticks).toBeGreaterThan(2));
    stop();
    const seen = ticks;
    await new Promise((resolve) => setImmediate(resolve));
    expect(ticks).toBe(seen);
  });
});

describe("the state of a Factory build", () => {
  const stateOf = (record: unknown) =>
    factoryBuilds(
      { readScheduledState: async () => record } as never,
      () => null,
      {} as never,
    ).state("workflow-1");
  const question = { id: randomUUID(), text: "Workflow time limit of 45 minutes reached." };

  it("waits when its workflow needs input or was paused for a question (SEC-2.3.3)", async () => {
    expect(await stateOf({ snapshot: { status: "needs_input" } })).toBe("waiting");
    expect(await stateOf({ snapshot: { status: "paused", decision: question } })).toBe("waiting");
  });

  it("runs while its workflow works or a person paused it, and ends as its workflow did", async () => {
    expect(await stateOf({ snapshot: { status: "running" } })).toBe("running");
    expect(await stateOf({ snapshot: { status: "paused" } })).toBe("running");
    expect(await stateOf({ snapshot: { status: "completed" } })).toBe("completed");
    expect(await stateOf({ state: "preparation_failed" })).toBe("failed");
    expect(await stateOf(undefined)).toBe("missing");
  });
});
