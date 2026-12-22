import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  type Automation,
  type AutomationDraft,
  type AutomationState,
  type Execution,
  parseAutomationState,
} from "../contracts/index.js";
import {
  type ActionExecutionContext,
  type ActionExecutionOutcome,
  type ActionHandler,
  ActionRegistry,
  ExecutionRefused,
  PrelaunchPreparationError,
} from "./handlers.js";
import { Scheduler } from "./scheduler.js";
import { emptyState, type StateWriter } from "./store.js";

const schedule = { type: "interval" as const, everyMinutes: 1, anchor: "2026-01-01T00:00:00Z" };

const draft: AutomationDraft = {
  name: "Checks",
  enabled: true,
  trigger: { type: "schedule", schedule },
  action: {
    type: "prompt",
    prompt: "Check",
    agent: "droid",
    repository: "/repo",
    baseBranch: "main",
    allow: ["read"],
    turnTimeout: "1m",
  },
};

const draftFor = (repository: string, agent: string, name: string): AutomationDraft => ({
  ...draft,
  name,
  action: { ...draft.action, repository, agent },
});

const identity = {
  repository: { path: "/repo", dev: "1", ino: "2" },
  providerHash: "a".repeat(64),
};

interface SetupOptions {
  /** The lane a job runs in; one lane that runs one job at a time unless given. */
  lane?: (agent: string) => { name: string; limit: number };
  /** Starts with no handler registered for any job. */
  noHandler?: boolean;
}

function setup(initial = emptyState(), options: SetupOptions = {}) {
  const lane = options.lane ?? (() => ({ name: "prompt", limit: 1 }));
  let now = new Date("2026-01-01T00:00:00Z");
  const store: StateWriter = {
    state: structuredClone(initial),
    save: vi.fn(async (state: AutomationState) => {
      Object.assign(store, { state: structuredClone(state) });
    }),
  };
  let release!: () => void;
  let snapshot: Automation | undefined;
  let launch: Execution | undefined;
  const execute = vi.fn(
    async (
      automation: Automation,
      execution: Execution,
      ctx: ActionExecutionContext,
    ): Promise<ActionExecutionOutcome> => {
      snapshot = automation;
      launch = execution;
      await new Promise<void>((resolve) => {
        release = resolve;
        ctx.signal.addEventListener("abort", () => resolve(), { once: true });
        if (ctx.signal.aborted) resolve();
      });
      return {
        status: ctx.signal.aborted ? "cancelled" : "finished",
        reason: null,
        artifact: (current) =>
          current.type === "prompt" ? { ...current, denials: 1, changedFiles: 2 } : current,
      };
    },
  );
  const inspect = vi.fn(async (_execution: Execution) => "gone" as "gone" | "blocked");
  const promptHandler: ActionHandler = {
    type: "prompt",
    concurrency: (action) => ({
      lanes: [lane(action.agent)],
      resources: [`repo:${action.repository.dev}:${action.repository.ino}`],
    }),
    validate: vi.fn(async (actionDraft) => {
      const { repository: _repo, ...fields } = actionDraft;
      return {
        ...fields,
        repository:
          actionDraft.repository === "/repo"
            ? identity.repository
            : {
                path: actionDraft.repository,
                dev: "1",
                ino: String(actionDraft.repository.length + 10),
              },
        providerHash: identity.providerHash,
      };
    }),
    summarize: (action) => ({
      agent: action.agent,
      repository: { dev: action.repository.dev, ino: action.repository.ino },
    }),
    prepareClaim: (action, skipped) => ({
      type: "prompt",
      repository: { ...action.repository },
      evidence: null,
      runId: skipped ? null : `auto-${randomUUID()}`,
      denials: 0,
      changedFiles: null,
    }),
    execute,
    inspect,
    reconcileOnRestart: async (execution) => {
      const state = await inspect(execution);
      if (state === "blocked") {
        return {
          kind: "blocked",
          runId: execution.artifact.type === "prompt" ? execution.artifact.runId : null,
        };
      }
      return { kind: "interrupted", reason: "service_restarted" };
    },
  };
  const registry = new ActionRegistry(options.noHandler ? [] : [promptHandler]);
  const scheduler = new Scheduler(store, registry, () => now);
  const advance = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      now = new Date(+now + 1000);
      await scheduler.tick();
    }
  };
  return {
    store,
    executor: { execute, inspect, validate: promptHandler.validate },
    scheduler,
    advance,
    setNow: (value: string) => {
      now = new Date(value);
    },
    release: () => release(),
    snapshot: () => snapshot,
    launch: () => launch,
  };
}
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe("durable automation scheduler", () => {
  it("reports live job ownership independently of recurrence and history paging", async () => {
    const s = setup();
    const job = (await s.scheduler.request({
      action: "create",
      draft: { ...draft, enabled: false },
    })) as Automation;
    const list = async () =>
      (await s.scheduler.request({ action: "list" })) as {
        id: string;
        enabled: boolean;
        running: boolean;
      }[];
    expect(await list()).toMatchObject([{ id: job.id, enabled: false, running: false }]);
    await s.scheduler.request({ action: "runNow", id: job.id });
    await flush();
    expect(await list()).toMatchObject([{ id: job.id, enabled: false, running: true }]);
    await s.scheduler.request({ action: "history", before: 1 });
    expect((await list())[0]?.running).toBe(true);
    await expect(
      s.scheduler.request({ action: "delete", id: job.id, revision: job.revision }),
    ).rejects.toThrow("Cancel active work");
    await s.scheduler.request({ action: "cancel", id: job.id });
    await s.scheduler.stop();
    expect((await list())[0]?.running).toBe(false);
    expect(s.store.state.executions[0]?.status).toBe("cancelled");
    expect(s.store.state.automations[0]).not.toHaveProperty("running");
  });

  it("notifies loss of live ownership after a failed final save without changing retained evidence", async () => {
    const s = setup();
    const job = (await s.scheduler.request({ action: "create", draft })) as Automation;
    await s.scheduler.request({ action: "runNow", id: job.id });
    await flush();
    const persisted = structuredClone(s.store.state);
    const changed = vi.fn();
    const unsubscribe = s.scheduler.onChange(changed);
    vi.mocked(s.store.save).mockRejectedValueOnce(new Error("Synthetic final write failure"));
    s.release();
    await s.scheduler.stop();
    expect(changed).toHaveBeenCalledWith(persisted.revision);
    expect(s.store.state).toEqual(persisted);
    expect(s.scheduler.status()).toMatchObject({
      activeExecutionId: null,
      block: { reason: "persistence_failed" },
    });
    const jobs = await s.scheduler.request({ action: "list" });
    expect(jobs).toMatchObject([{ id: job.id, running: false }]);
    expect(persisted.executions[0]?.status).toBe("running");
    unsubscribe();
  });

  it("fences a claim still being saved when shutdown begins", async () => {
    const s = setup();
    const automation = (await s.scheduler.request({ action: "create", draft })) as Automation;
    let saved!: () => void;
    let entered!: () => void;
    const saving = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      saved = resolve;
    });
    vi.mocked(s.store.save).mockImplementationOnce(async (state) => {
      entered();
      await gate;
      Object.assign(s.store, { state: structuredClone(state) });
    });
    const claim = s.scheduler.request({ action: "runNow", id: automation.id });
    await saving;
    const stopped = s.scheduler.stop();
    saved();
    await claim;
    await stopped;
    const revision = s.store.state.revision;
    await flush();
    expect(s.executor.execute).not.toHaveBeenCalled();
    expect(s.store.state.revision).toBe(revision);
    expect(s.store.state.executions[0]).toMatchObject({
      status: "cancelled",
      reason: "service_stopped",
    });
  });

  it("does not replay claimed occurrences after clock rollback, resume or restart", async () => {
    const s = setup();
    await s.scheduler.request({ action: "create", draft });
    await s.advance(60);
    await flush();
    s.release();
    await flush();
    s.setNow("2026-01-01T00:00:59Z");
    await s.scheduler.tick();
    await s.advance(1);
    expect(s.executor.execute).toHaveBeenCalledTimes(1);
    await s.scheduler.request({ action: "pauseAll", cancelActive: false });
    s.setNow("2026-01-01T00:00:59Z");
    await s.scheduler.request({ action: "resumeAll" });
    await s.advance(1);
    expect(s.executor.execute).toHaveBeenCalledTimes(1);
    await s.scheduler.stop();
    const restarted = setup(s.store.state);
    await restarted.scheduler.initialize();
    await restarted.advance(60);
    expect(restarted.executor.execute).not.toHaveBeenCalled();
    expect(restarted.store.state.automations[0]?.nextRunAt).toBe("2026-01-01T00:02:00.000Z");
    await restarted.scheduler.stop();
  });

  it("records a turn interrupted by service shutdown as stopped, not failed", async () => {
    const s = setup();
    vi.mocked(s.executor.execute).mockImplementationOnce(
      (_automation, _execution, ctx) =>
        new Promise((_resolve, reject) =>
          ctx.signal.addEventListener("abort", () => reject(new Error("agent exited on signal"))),
        ),
    );
    const automation = (await s.scheduler.request({ action: "create", draft })) as Automation;
    const claim = (await s.scheduler.request({ action: "runNow", id: automation.id })) as Execution;
    await flush();
    await s.scheduler.stop();
    expect(s.scheduler.execution(claim.id)).toMatchObject({
      status: "cancelled",
      reason: "service_stopped",
    });
  });

  it("persists claims and recurrence before launch, freezes edits, skips occupied occurrences", async () => {
    const s = setup();
    await s.scheduler.initialize();
    const automation = (await s.scheduler.request({ action: "create", draft })) as Automation;
    await s.advance(60);
    await flush();
    expect(s.executor.execute).toHaveBeenCalledTimes(1);
    const savedArtifact = s.store.state.executions[0]?.artifact;
    const launchedArtifact = s.launch()?.artifact;
    expect(savedArtifact?.type === "prompt" && savedArtifact.runId).toBe(
      launchedArtifact?.type === "prompt" && launchedArtifact.runId,
    );
    expect(s.store.state.automations[0]?.nextRunAt).toBe("2026-01-01T00:02:00.000Z");
    await s.scheduler.request({
      action: "update",
      id: automation.id,
      revision: 1,
      draft: {
        ...draft,
        action: { ...draft.action, prompt: "Different" } as AutomationDraft["action"],
      },
    });
    const snap = s.snapshot();
    expect(snap?.action.type === "prompt" && snap.action.prompt).toBe("Check");
    await s.advance(60);
    expect(s.store.state.executions[1]?.reason).toBe("busy");
    await expect(
      s.scheduler.request({ action: "delete", id: automation.id, revision: 2 }),
    ).rejects.toThrow("Cancel");
    await s.scheduler.request({ action: "cancel", id: automation.id });
    await s.scheduler.stop();
    expect(s.store.state.executions[0]?.status).toBe("cancelled");
  });

  it("skips missed occurrences after sleep, and advances at restart without catch-up", async () => {
    const s = setup();
    await s.scheduler.request({ action: "create", draft });
    s.setNow("2026-01-01T00:01:10Z");
    await s.scheduler.tick();
    expect(s.executor.execute).not.toHaveBeenCalled();
    expect(s.store.state.executions[0]?.reason).toBe("missed");
    const restarted = setup(s.store.state);
    restarted.setNow("2026-01-02T00:00:01Z");
    await restarted.scheduler.initialize();
    expect(restarted.store.state.automations[0]?.nextRunAt).toBe("2026-01-02T00:01:00.000Z");
    await restarted.scheduler.stop();
  });

  it("checks revisions and pauses future dispatch without rewriting active work", async () => {
    const s = setup();
    const automation = (await s.scheduler.request({ action: "create", draft })) as Automation;
    await s.scheduler.request({ action: "runNow", id: automation.id });
    await flush();
    await s.scheduler.request({ action: "pauseAll", cancelActive: false });
    await s.advance(120);
    expect(s.executor.execute).toHaveBeenCalledTimes(1);
    await expect(
      s.scheduler.request({
        action: "setEnabled",
        id: automation.id,
        revision: 99,
        enabled: false,
      }),
    ).rejects.toThrow("changed");
    await s.scheduler.request({ action: "pauseAll", cancelActive: true });
    await s.scheduler.stop();
    expect(s.store.state.executions[0]?.status).toBe("cancelled");
    expect(await s.scheduler.request({ action: "history", limit: 1 })).toHaveLength(1);
  });

  it("never starts an agent after claim persistence fails", async () => {
    const s = setup();
    const automation = (await s.scheduler.request({ action: "create", draft })) as Automation;
    vi.mocked(s.store.save).mockRejectedValueOnce(new Error("disk full"));
    await expect(s.scheduler.request({ action: "runNow", id: automation.id })).rejects.toThrow(
      "persistence",
    );
    expect(s.executor.execute).not.toHaveBeenCalled();
    expect(s.scheduler.status().block?.reason).toBe("persistence_failed");
  });

  it("blocks restart on uncertain leftover ownership and never replays a claim", async () => {
    const s = setup();
    const automation = (await s.scheduler.request({ action: "create", draft })) as Automation;
    await s.scheduler.request({ action: "runNow", id: automation.id });
    await flush();
    const saved = structuredClone(s.store.state);
    await s.scheduler.stop();
    const restarted = setup(saved);
    vi.mocked(restarted.executor.inspect).mockResolvedValue("blocked");
    await restarted.scheduler.initialize();
    expect(restarted.scheduler.status().block?.reason).toBe("leftover_agent");
    await restarted.advance(60);
    expect(restarted.executor.execute).not.toHaveBeenCalled();
    await expect(restarted.scheduler.request({ action: "resolveBlock" })).rejects.toThrow(
      "leftover",
    );
    vi.mocked(restarted.executor.inspect).mockResolvedValue("gone");
    await restarted.scheduler.request({ action: "resolveBlock" });
    expect(restarted.store.state.executions[0]?.status).toBe("interrupted");
    await restarted.scheduler.stop();
  });

  it("records failed turns without retries and preserves evidence after deletion", async () => {
    const s = setup();
    vi.mocked(s.executor.execute).mockRejectedValue(new Error("agent error"));
    const automation = (await s.scheduler.request({ action: "create", draft })) as Automation;
    const claim = (await s.scheduler.request({ action: "runNow", id: automation.id })) as Execution;
    await flush();
    await s.scheduler.stop();
    expect(s.scheduler.execution(claim.id).status).toBe("failed");
    await s.scheduler.request({ action: "delete", id: automation.id, revision: 1 });
    expect(s.scheduler.execution(claim.id).artifact.repository).toEqual(identity.repository);
    expect(s.executor.execute).toHaveBeenCalledTimes(1);
  });

  it("enforces per-action concurrency lanes and per-repo resource exclusivity", async () => {
    const s = setup(emptyState(), {
      lane: (agent) =>
        agent === "claude" ? { name: "wide", limit: 2 } : { name: "one", limit: 1 },
    });
    const resolvers = new Map<string, () => void>();
    vi.mocked(s.executor.execute).mockImplementation(async (_automation, execution, ctx) => {
      await new Promise<void>((resolve) => {
        resolvers.set(execution.id, resolve);
        ctx.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      return { status: ctx.signal.aborted ? "cancelled" : "finished", reason: null };
    });
    const create = async (repository: string, agent: string, name: string) =>
      (await s.scheduler.request({
        action: "create",
        draft: draftFor(repository, agent, name),
      })) as Automation;
    const run = async (job: Automation) =>
      (await s.scheduler.request({ action: "runNow", id: job.id })) as Execution;
    // The fixture gives each path length its own repository identity.
    const jobA = await create("/a", "claude", "A");
    const jobA2 = await create("/a", "claude", "A2");
    const jobB = await create("/bb", "claude", "B");
    const jobC = await create("/ccc", "claude", "C");
    const other = await create("/dddd", "droid", "Other");

    // Two jobs on different repositories run at once in a lane that takes two.
    const execA = await run(jobA);
    const execB = await run(jobB);
    await flush();
    expect(s.scheduler.status().activeExecutionIds).toEqual([execA.id, execB.id]);
    expect(s.scheduler.activePromptExecutionCount()).toBe(2);

    // The same repository is taken, even by a job of the other lane.
    const sameRepoOtherLane = await create("/a", "droid", "A3");
    expect(await run(sameRepoOtherLane)).toMatchObject({ status: "skipped", reason: "busy" });
    // A third repository finds the lane full.
    expect(await run(jobC)).toMatchObject({ status: "skipped", reason: "busy" });

    // The other lane is independent and runs on its own repository.
    const execOther = await run(other);
    await flush();
    expect(execOther.status).toBe("claimed");
    expect(s.scheduler.status().activeExecutionIds).toHaveLength(3);

    // A finished job frees its lane, but not a repository another job still holds.
    resolvers.get(execB.id)?.();
    await flush();
    expect(await run(jobA2)).toMatchObject({ status: "skipped", reason: "busy" });
    const execC = await run(jobC);
    await flush();
    expect(execC.status).toBe("claimed");

    for (const resolve of resolvers.values()) resolve();
    await flush();
    await s.scheduler.stop();
    for (const execution of [execA, execB, execC, execOther])
      expect(s.scheduler.execution(execution.id).status).toBe("finished");
  });

  it("fails closed with handler_unavailable when a persisted job has no registered handler", async () => {
    const first = setup();
    const job = (await first.scheduler.request({ action: "create", draft })) as Automation;
    await first.scheduler.stop();

    const standalone = setup(first.store.state, { noHandler: true });
    const skipped = (await standalone.scheduler.request({
      action: "runNow",
      id: job.id,
    })) as Execution;
    expect(skipped.status).toBe("skipped");
    expect(skipped.reason).toBe("handler_unavailable");
    expect(skipped.artifact).toMatchObject({ type: "prompt", runId: null });
    expect(await standalone.scheduler.request({ action: "list" })).toMatchObject([
      { id: job.id, running: false },
    ]);
    await standalone.scheduler.stop();
  });

  it("opens a state of an earlier version with workflow jobs: keeps the rest, ends their runs and names them once", async () => {
    const first = setup();
    const job = (await first.scheduler.request({ action: "create", draft })) as Automation;
    await first.scheduler.stop();
    const { removedJobs: _removed, ...current } = first.store.state;
    const workflowJob = {
      ...job,
      id: randomUUID(),
      name: "Nightly build",
      action: { type: "workflow", provider: "claude", tasks: [] },
    };
    const row = (sequence: number, status: "finished" | "running") => ({
      id: randomUUID(),
      sequence,
      automationId: workflowJob.id,
      automationName: workflowJob.name,
      actionType: "workflow",
      revision: 1,
      trigger: "manual",
      scheduledFor: null,
      claimedAt: "2025-12-31T00:00:00.000Z",
      startedAt: "2025-12-31T00:00:01.000Z",
      endedAt: status === "finished" ? "2025-12-31T01:00:00.000Z" : null,
      status,
      reason: null,
      artifact: {
        type: "workflow",
        repository: identity.repository,
        evidence: null,
        workflowId: randomUUID(),
        workflowRunId: status === "finished" ? randomUUID() : null,
        workflowStatus: status === "finished" ? "completed" : "running",
        tasksCompleted: 1,
        tasksTotal: 2,
      },
    });
    const rows = [row(1, "finished"), row(2, "running")];
    const second = setup(
      parseAutomationState({
        ...current,
        format: 3,
        sequence: 2,
        automations: [workflowJob, job],
        executions: rows,
      }),
    );
    await second.scheduler.initialize();
    expect(await second.scheduler.request({ action: "list" })).toMatchObject([
      { id: job.id, name: "Checks" },
    ]);
    // The finished run is untouched; the one that was running can no longer finish.
    expect(second.scheduler.execution(rows[0]?.id ?? "")).toEqual(rows[0]);
    expect(second.scheduler.execution(rows[1]?.id ?? "")).toMatchObject({
      actionType: "workflow",
      status: "interrupted",
      reason: "service_restarted",
      artifact: { type: "workflow", tasksCompleted: 1 },
    });
    expect(second.scheduler.status()).toMatchObject({
      block: null,
      activeExecutionIds: [],
      removedJobs: ["Nightly build"],
    });

    // The names stay until the person was told, also over a restart, and then are gone for good.
    const third = setup(second.store.state);
    expect(third.scheduler.status().removedJobs).toEqual(["Nightly build"]);
    await third.scheduler.request({ action: "removedJobsTold" });
    expect(third.scheduler.status()).not.toHaveProperty("removedJobs");
    expect(third.store.state.removedJobs).toEqual([]);
    const saves = vi.mocked(third.store.save).mock.calls.length;
    await third.scheduler.request({ action: "removedJobsTold" });
    expect(third.store.save).toHaveBeenCalledTimes(saves);
    expect(setup(third.store.state).scheduler.status()).not.toHaveProperty("removedJobs");

    // The job that stayed still runs.
    const claim = (await third.scheduler.request({ action: "runNow", id: job.id })) as Execution;
    await flush();
    third.release();
    await flush();
    expect(third.scheduler.execution(claim.id).status).toBe("finished");
    await second.scheduler.stop();
    await third.scheduler.stop();
  });

  it("marks a pause it set for low disk space, and never a person's pause", async () => {
    const s = setup();
    const automation = (await s.scheduler.request({ action: "create", draft })) as Automation;
    const lowDisk = async () => {
      vi.mocked(s.executor.execute).mockRejectedValueOnce(new ExecutionRefused("low_disk"));
      await s.scheduler.request({ action: "runNow", id: automation.id });
      await flush();
    };
    await lowDisk();
    expect(s.scheduler.status()).toMatchObject({ pausedAll: true, pausedFor: "low_disk" });
    // Resuming ends it, and a person's own pause is never marked, even after a low disk run.
    await s.scheduler.request({ action: "resumeAll" });
    expect(s.scheduler.status().pausedFor).toBeUndefined();
    await s.scheduler.request({ action: "pauseAll", cancelActive: false });
    await lowDisk();
    expect(s.scheduler.status()).toMatchObject({ pausedAll: true });
    expect(s.scheduler.status().pausedFor).toBeUndefined();
    // A person pausing over the scheduler's pause takes it over.
    await s.scheduler.request({ action: "resumeAll" });
    await lowDisk();
    await s.scheduler.request({ action: "pauseAll", cancelActive: false });
    expect(s.scheduler.status().pausedFor).toBeUndefined();
  });

  it("does not brick state.block on prelaunch refusals, pre-spawn cancels, or pre-spawn preparation errors", async () => {
    const s = setup();
    const automation = (await s.scheduler.request({ action: "create", draft })) as Automation;
    vi.mocked(s.executor.inspect).mockResolvedValue("blocked");

    vi.mocked(s.executor.execute).mockRejectedValueOnce(new ExecutionRefused("repository_missing"));
    await s.scheduler.request({ action: "runNow", id: automation.id });
    await flush();
    expect(s.store.state.executions.at(-1)).toMatchObject({
      status: "failed",
      reason: "repository_missing",
    });
    expect(s.scheduler.status().block).toBeNull();

    vi.mocked(s.executor.execute).mockRejectedValueOnce(
      new PrelaunchPreparationError("repoInfo failed before launch"),
    );
    await s.scheduler.request({ action: "runNow", id: automation.id });
    await flush();
    expect(s.store.state.executions.at(-1)).toMatchObject({
      status: "failed",
      reason: "preparation_failed",
    });
    expect(s.scheduler.status().block).toBeNull();

    vi.mocked(s.executor.execute).mockResolvedValueOnce({
      status: "cancelled",
      reason: "cancelled_by_user",
      neverStarted: true,
    });
    await s.scheduler.request({ action: "runNow", id: automation.id });
    await flush();
    expect(s.store.state.executions.at(-1)).toMatchObject({
      status: "cancelled",
      reason: "cancelled_by_user",
    });
    expect(s.scheduler.status().block).toBeNull();
    await s.scheduler.stop();
  });

  it("keeps dispatching past 5,000 stored executions by trimming the oldest finished ones", async () => {
    const s = setup();
    await s.scheduler.initialize();
    const automation = (await s.scheduler.request({ action: "create", draft })) as Automation;
    await s.advance(60);
    await flush();
    const running = s.store.state.executions[0] as Execution;
    expect(running.status).toBe("running");
    // Fill the store to the limit behind the still running execution, which stays the oldest.
    const finished = Array.from(
      { length: 4999 },
      (_, index): Execution => ({
        ...running,
        id: randomUUID(),
        sequence: running.sequence + 1 + index,
        startedAt: running.claimedAt,
        endedAt: running.claimedAt,
        status: "finished",
      }),
    );
    s.store.state.executions.push(...finished);
    s.store.state.sequence = running.sequence + finished.length;
    expect(s.store.state.executions).toHaveLength(5000);

    await s.advance(60);
    const afterSchedule = s.store.state.executions;
    expect(afterSchedule).toHaveLength(4001);
    expect(afterSchedule[0]).toMatchObject({ id: running.id, status: "running" });
    // 1,000 finished executions went, oldest first; the rest keep their order.
    expect(afterSchedule.slice(1, -1).map((execution) => execution.id)).toEqual(
      finished.slice(1000).map((execution) => execution.id),
    );
    expect(afterSchedule.at(-1)).toMatchObject({
      sequence: running.sequence + 5000,
      trigger: "schedule",
      status: "skipped",
      reason: "busy",
    });

    // Below the limit again, nothing more is trimmed.
    await s.scheduler.request({ action: "runNow", id: automation.id });
    expect(s.store.state.executions).toHaveLength(4002);
    expect(s.store.state.executions[0]?.id).toBe(running.id);
    expect(s.store.state.executions[1]?.id).toBe(finished[1000]?.id);
    expect(s.store.state.executions.at(-1)?.trigger).toBe("manual");

    s.release();
    await flush();
    expect(s.store.state.executions[0]).toMatchObject({ id: running.id, status: "finished" });
    await s.scheduler.stop();
  });

  it("never trims unfinished executions or the one a block points at", async () => {
    const s = setup();
    await s.scheduler.initialize();
    const automation = (await s.scheduler.request({ action: "create", draft })) as Automation;
    await s.advance(60);
    await flush();
    const running = s.store.state.executions[0] as Execution;
    const filler = Array.from(
      { length: 4999 },
      (_, index): Execution => ({
        ...running,
        id: randomUUID(),
        sequence: running.sequence + 1 + index,
        // Every other one is still claimed, so only half of the history may be trimmed.
        status: index % 2 === 0 ? "claimed" : "finished",
      }),
    );
    const blocking = filler[1] as Execution;
    s.store.state.executions.push(...filler);
    s.store.state.sequence = running.sequence + filler.length;
    s.store.state.block = { reason: "leftover_agent", executionId: blocking.id, runId: null };

    await s.scheduler.request({ action: "runNow", id: automation.id });
    const kept = s.store.state.executions;
    expect(kept).toHaveLength(4001);
    const unfinishedBefore = [running, ...filler].filter(
      (execution) => execution.status !== "finished",
    );
    expect(unfinishedBefore).toHaveLength(2501);
    const keptIds = new Set(kept.map((execution) => execution.id));
    expect(unfinishedBefore.every((execution) => keptIds.has(execution.id))).toBe(true);
    expect(keptIds.has(blocking.id)).toBe(true);
    // The 1,000 dropped are the oldest finished ones after the blocking execution.
    const trimmable = filler.filter(
      (execution) => execution.status === "finished" && execution.id !== blocking.id,
    );
    expect(trimmable.slice(0, 1000).some((execution) => keptIds.has(execution.id))).toBe(false);
    expect(trimmable.slice(1000).every((execution) => keptIds.has(execution.id))).toBe(true);
    expect(kept.at(-1)).toMatchObject({ trigger: "manual", status: "skipped", reason: "blocked" });

    s.release();
    await flush();
    await s.scheduler.stop();
  });

  it("refuses dispatch only when 5,000 unfinished executions leave nothing to trim", async () => {
    const s = setup();
    await s.scheduler.initialize();
    const automation = (await s.scheduler.request({ action: "create", draft })) as Automation;
    await s.advance(60);
    await flush();
    const running = s.store.state.executions[0] as Execution;
    s.store.state.executions.push(
      ...Array.from(
        { length: 4999 },
        (_, index): Execution => ({
          ...running,
          id: randomUUID(),
          sequence: running.sequence + 1 + index,
          status: "claimed",
        }),
      ),
    );
    await expect(s.scheduler.request({ action: "runNow", id: automation.id })).rejects.toThrow(
      "Execution metadata limit reached",
    );
    expect(s.store.state.executions).toHaveLength(5000);
    s.release();
    await flush();
    await s.scheduler.stop();
  });
});
