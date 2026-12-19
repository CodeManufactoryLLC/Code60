import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ExecutionHost, type ExecutionOwner } from "../src/application/execution-host.js";
import { PlanStore } from "../src/application/plans.js";
import { RelayPlans } from "../src/application/relay-plans.js";
import type { PlanCreate } from "../src/bridge/index.js";
import { DEFAULT_CONFIG, defaultDeps } from "../src/core/index.js";
import { FakeAgents, FakeGit, FakeProcesses } from "./fakes.js";

let root: string;
let host: ExecutionHost;
let plans: RelayPlans;
let agents: FakeAgents;
let snapshot: ReturnType<typeof vi.fn>;
let current: string;
const owner: ExecutionOwner = {
  id: randomUUID(),
  generation: 1,
  taskId: randomUUID(),
  address: "relay",
};
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "code60-relay-plans-")));
  await mkdir(join(root, "target"));
  await mkdir(join(root, "direct"));
  agents = new FakeAgents();
  const git = new FakeGit();
  git.repoInfo = async (cwd = root) => ({ topLevel: cwd, commonDir: join(root, ".git") });
  git.resolveCommit = async (_cwd, base) => (base === "HEAD" ? "a".repeat(40) : base);
  current = "b".repeat(40);
  snapshot = vi.fn(async () => current);
  Object.assign(git, { tasks: { snapshot } });
  host = new ExecutionHost(
    { ...defaultDeps(), git, agents, processes: new FakeProcesses() },
    { XDG_STATE_HOME: join(root, "state") },
    {
      authorize: () => {},
      authorizeTarget: (owner, request, target) => plans.validate(owner, request, target),
      event: () => {},
      changed: () => {},
      warning: () => {},
    },
  );
  plans = await RelayPlans.open(join(root, "documents"), owner.id, host, () => {});
});
afterEach(async () => {
  await host.shutdown(true);
  await rm(root, { recursive: true, force: true });
});
function proposal(): PlanCreate {
  return {
    requestId: "proposal",
    title: "Review each target",
    description: "",
    tasks: [
      { text: "First", target: { cwd: join(root, "target"), workspaceMode: "worktree" } },
      { text: "Same target", target: { cwd: join(root, "target"), workspaceMode: "worktree" } },
      { text: "Direct edits", target: { cwd: join(root, "direct"), workspaceMode: "direct" } },
    ],
  };
}
it("freezes an accepted target at its first default-base dispatch and preserves explicit bases", async () => {
  const plan = await plans.create(proposal(), owner);
  expect(snapshot).not.toHaveBeenCalled();
  const accepted = await plans.action({
    type: "accept",
    chatId: owner.id,
    planId: plan.id,
    revision: plan.revision,
  });
  expect(snapshot).not.toHaveBeenCalled();
  expect(host.list()).toEqual([]);
  expect(agents.specs).toEqual([]);
  await plans.running(accepted);
  const request = {
    requestId: "worker",
    cwd: join(root, "target"),
    workspaceMode: "worktree" as const,
    provider: "claude",
    prompt: "Use accepted files",
    planTaskId: plan.tasks[0]?.id,
  };
  const worker = await host.dispatch(owner, request, DEFAULT_CONFIG);
  expect(worker.record.base).toBe("b".repeat(40));
  current = "c".repeat(40);
  const later = await host.dispatch(owner, { ...request, requestId: "later" }, DEFAULT_CONFIG);
  expect(later.record.base).toBe(worker.record.base);
  expect(snapshot).toHaveBeenCalledTimes(1);
  expect(snapshot.mock.calls[0]?.[0]).toBe(join(root, "target"));
  const explicit = await host.dispatch(
    owner,
    { ...request, requestId: "override", base: "HEAD" },
    DEFAULT_CONFIG,
  );
  expect(explicit.record.base).toBe("a".repeat(40));
  expect(host.list()).toHaveLength(3);
});
it("rejects stale acceptance and never accepts a worker after a failed baseline capture", async () => {
  const plan = await plans.create(proposal(), owner);
  const action = {
    type: "accept" as const,
    chatId: owner.id,
    planId: plan.id,
    revision: plan.revision,
  };
  await expect(plans.action({ ...action, revision: plan.revision + 1 })).rejects.toThrow("changed");
  expect(snapshot).not.toHaveBeenCalled();
  await plans.running(await plans.action(action));
  const request = {
    requestId: "worker",
    cwd: join(root, "target"),
    workspaceMode: "worktree" as const,
    provider: "claude",
    prompt: "Work",
    planTaskId: plan.tasks[0]?.id,
  };
  snapshot.mockRejectedValueOnce(new Error("Files changed during capture"));
  await expect(host.dispatch(owner, request, DEFAULT_CONFIG)).rejects.toThrow("Files changed");
  expect(plans.get(plan.id).state).toBe("running");
  expect(host.list()).toEqual([]);
  expect(agents.specs).toEqual([]);
  await host.dispatch(owner, request, DEFAULT_CONFIG);
  expect(snapshot).toHaveBeenCalledTimes(2);
});
it("never grants a saved draft authority through an identical create retry", async () => {
  const request = proposal();
  const plan = await plans.create(request, owner);
  expect((await plans.create(request, owner)).id).toBe(plan.id);
  // Keep the exact same host and canonical target IDs, as on an in-process reconnect.
  plans = await RelayPlans.open(join(root, "documents"), owner.id, host, () => {});
  await expect(plans.create(request, owner)).rejects.toThrow("no live task authority");
  await expect(
    plans.action({
      type: "accept",
      chatId: owner.id,
      planId: plan.id,
      revision: plan.revision,
    }),
  ).rejects.toThrow("no live task authority");
  expect(plans.get(plan.id).state).toBe("draft");
  expect(snapshot).not.toHaveBeenCalled();
});
it.each(["folder", "all"] as const)(
  "cancels accepted-plan worker preparation on %s stop without starting work",
  async (kind) => {
    snapshot.mockImplementation(
      (_cwd: string, _options: unknown, signal: AbortSignal) =>
        new Promise<string>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          if (signal.aborted) reject(signal.reason);
        }),
    );
    const plan = await plans.create(proposal(), owner);
    await plans.running(
      await plans.action({
        type: "accept",
        chatId: owner.id,
        planId: plan.id,
        revision: plan.revision,
      }),
    );
    const pending = host.dispatch(
      owner,
      {
        requestId: "worker",
        cwd: join(root, "target"),
        workspaceMode: "worktree",
        provider: "claude",
        prompt: "Work",
        planTaskId: plan.tasks[0]?.id,
      },
      DEFAULT_CONFIG,
    );
    const rejected = expect(pending).rejects.toThrow(kind === "folder" ? "paused" : "stopped");
    await vi.waitFor(() => expect(snapshot).toHaveBeenCalledTimes(1));
    if (kind === "folder") await host.stopFolder(join(root, "target"), [owner]);
    else await host.stopAll();
    await rejected;
    expect(plans.get(plan.id).state).toBe("running");
    expect(host.list()).toEqual([]);
    expect(agents.specs).toEqual([]);
  },
);
it("does not capture a direct-only plan even without Git", async () => {
  const request = proposal();
  request.tasks = request.tasks.filter((task) => task.target?.workspaceMode === "direct");
  const plan = await plans.create(request, owner);
  await plans.action({
    type: "accept",
    chatId: owner.id,
    planId: plan.id,
    revision: plan.revision,
  });
  expect(snapshot).not.toHaveBeenCalled();
  expect(host.list()).toEqual([]);
});
it("releases a retired worker's plan assignment once its plan task records it, and reads the saved plan after", async () => {
  const plan = await plans.create(proposal(), owner);
  await plans.running(
    await plans.action({
      type: "accept",
      chatId: owner.id,
      planId: plan.id,
      revision: plan.revision,
    }),
  );
  const taskId = required(plan.tasks[2]).id;
  const worker = await host.dispatch(
    owner,
    {
      requestId: "direct",
      cwd: join(root, "direct"),
      workspaceMode: "direct",
      provider: "claude",
      prompt: "Edit",
      planTaskId: taskId,
    },
    DEFAULT_CONFIG,
  );
  const expected = { planId: plan.id, planTaskId: taskId };
  // Keep case: the plan task does not record the worker yet, so its assignment stays.
  const mutate = vi
    .spyOn(PlanStore.prototype, "mutate")
    .mockRejectedValueOnce(new Error("Plan write failed"));
  await expect(plans.associate(worker, taskId)).rejects.toThrow("Plan write failed");
  mutate.mockRestore();
  expect(plans.release(worker.id)).toBe(false);
  expect(plans.assignment(worker.id)).toEqual(expected);
  // Release case: once the saved plan records it, the entry goes and readers use the plan.
  await plans.associate(worker, taskId);
  expect(plans.get(plan.id).tasks[2]?.workerIds).toEqual([worker.id]);
  expect(plans.release(worker.id)).toBe(true);
  expect(plans.release(worker.id)).toBe(true);
  expect((plans as unknown as { assignments: Map<string, unknown> }).assignments.size).toBe(0);
  expect(plans.assignment(worker.id)).toEqual(expected);
  expect(plans.assignment("unknown")).toBeUndefined();
  // Progress for the released worker still checks its plan task against the saved plan.
  await expect(
    plans.update(
      {
        planId: plan.id,
        revision: plans.get(plan.id).revision,
        operation: "progress",
        taskId: required(plan.tasks[0]).id,
        state: "in_progress",
        note: "Started",
        workerIds: [worker.id],
      },
      owner,
    ),
  ).rejects.toThrow("Worker does not belong");
  await expect(
    plans.update(
      {
        planId: plan.id,
        revision: plans.get(plan.id).revision,
        operation: "progress",
        taskId,
        state: "in_progress",
        note: "Started",
        workerIds: [worker.id],
      },
      owner,
    ),
  ).resolves.toMatchObject({ id: plan.id });
});
it("keeps a plan's originating task referenced until the plan is dismissed or completed", async () => {
  expect(plans.taskIds()).toEqual(new Set());
  const plan = await plans.create(proposal(), owner);
  expect(plans.taskIds()).toEqual(new Set([owner.taskId]));
  await plans.action({
    type: "dismiss",
    chatId: owner.id,
    planId: plan.id,
    revision: plan.revision,
  });
  expect(plans.taskIds()).toEqual(new Set());
});
function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Missing test fixture value");
  return value;
}
