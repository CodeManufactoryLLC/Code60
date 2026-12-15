import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  FactorySettings,
  HealthSnapshot,
  HeartbeatSnapshot,
  Spec,
  SpecStep,
  SpecToolResult,
  WorkflowOrigin,
  WorkflowSnapshot,
} from "../bridge/index.js";
import { collectFactoryAlerts } from "./alert-producers.js";
import { DebuggerService } from "./debugger.js";
import {
  collectFactoryIncidents,
  collectWorkflowIncidents,
  INCIDENT_ORIGINS,
} from "./incident-sources.js";
import {
  type FactoryBuildState,
  type FactoryBuilds,
  HostPlugins,
  migratePlugins,
  PLUGIN_MIGRATIONS,
  type PluginHostPorts,
  sqliteStore,
} from "./plugins/index.js";

/**
 * The Factory's Needs attention column as the Inbox and the Debugger see it: the gateway reads the
 * column, syncs one alert per spec and reports one Debugger event per spec, as here.
 */

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) {
    const dir = roots.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function privateEnv(): Promise<NodeJS.ProcessEnv> {
  const dir = await mkdtemp(join(tmpdir(), "code60-factory-incidents-"));
  roots.push(dir);
  return {
    HOME: dir,
    USERPROFILE: dir,
    LOCALAPPDATA: join(dir, "local"),
    XDG_STATE_HOME: join(dir, "state"),
    XDG_CONFIG_HOME: join(dir, "config"),
    XDG_DATA_HOME: join(dir, "data"),
  };
}

const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
const COMMIT = "c".repeat(40);
const MERGED = "e".repeat(40);
const T0 = Date.UTC(2026, 11, 9);

const requirements = [
  { id: "REQ-1.1", title: "List runs", section: "Inbox", text: "The app shall list runs." },
];
const design = {
  summary: "A store keeps the list.",
  sections: [{ title: "Store", requirementIds: ["REQ-1.1"], body: "Builds from run events." }],
};
const plan = {
  stages: [
    {
      name: "Build",
      tasks: [
        {
          id: "T1",
          title: "Add the store",
          lane: "Lane A",
          requirementIds: ["REQ-1.1"],
          needs: [],
          details: "",
        },
      ],
    },
  ],
};

const settings: FactorySettings = {
  baseBranch: "main",
  checkCommand: "",
  everyMinutes: 1,
  maxMinutes: 120,
  maxAttempts: 3,
  autoApprove: false,
  maxReviews: 3,
  reviewNotes: "",
  autoMerge: true,
  mergeMethod: "squash",
  requireChecks: true,
  protectedPaths: "",
  holdProtectedPaths: false,
};

/** A project whose Factory is on, with fake workflows and GitHub, and the Debugger beside it. */
async function factoryHarness(saved: Partial<FactorySettings> = {}) {
  const db = new (sqlite().DatabaseSync)(":memory:");
  db.exec("CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const store = sqliteStore(db);
  migratePlugins(store, PLUGIN_MIGRATIONS);
  const identity = { projectId: randomUUID(), databaseEpoch: 1 };
  let known = [{ id: identity.projectId, path: "/repo" }];
  let minutes = 0;
  let clock = 0;
  const now = () => new Date(T0 + minutes * 60_000 + clock++ * 1_000);
  const ports: PluginHostPorts = {
    project: () => "/repo",
    knownProjects: () => known,
    assertDatabase: () => undefined,
    write: (epoch, operation) =>
      epoch === identity.databaseEpoch
        ? operation()
        : Promise.reject(new Error("This request needs the current database epoch")),
    storage: () => store,
    confirm: async () => true,
    now: () => now().toISOString(),
    changed: () => undefined,
  };
  const plugins = new HostPlugins({
    ...ports,
    switches: { read: async () => ({ factory: true }), write: async () => undefined },
  });
  const states = new Map<string, FactoryBuildState>();
  const started: string[] = [];
  const origins = new Map<string, WorkflowOrigin>();
  let merged = false;
  const builds = {
    start: vi.fn(async (input: Parameters<FactoryBuilds["start"]>[0]) => {
      started.push(input.workflowId);
      origins.set(input.workflowId, {
        kind: "factory",
        taskId: input.taskId,
        specId: input.specId,
        specRevision: input.specRevision,
      });
      states.set(input.workflowId, "running");
      return "started" as const;
    }),
    state: vi.fn(async (id: string) => states.get(id) ?? "missing"),
    cancel: vi.fn(async (id: string) => {
      states.set(id, "cancelled");
    }),
    repair: vi.fn(async () => "started" as const),
    report: vi.fn(async () => {}),
    stopped: vi.fn(async (): Promise<"continue" | "asked" | "unavailable"> => "unavailable"),
    push: vi.fn(async () => COMMIT),
    openPullRequest: vi.fn(async () => ({
      outcome: "done" as const,
      repository: "acme/widgets",
      number: 12,
    })),
    diff: vi.fn(async () => ({ text: "diff --git a/a.ts b/a.ts", truncated: false, head: COMMIT })),
    review: vi.fn(async () => ({
      decision: "approve" as const,
      summary: "It does what the spec asks.",
      findings: [],
    })),
    comment: vi.fn(async () => "done" as const),
    paths: vi.fn(async () => ["a.ts"]),
    tidy: vi.fn(async () => {}),
    pull: vi.fn(async () => ({
      state: merged ? ("merged" as const) : ("open" as const),
      head: COMMIT,
      inQueue: false,
      mergeCommit: merged ? MERGED : null,
      checks: "success" as const,
    })),
    merge: vi.fn(async () => {
      merged = true;
      return { outcome: "merged" as const };
    }),
    checks: vi.fn(async () => "success" as const),
    label: vi.fn(async () => {}),
  } satisfies FactoryBuilds;
  plugins.attachFactoryBuilds(builds);
  const factory = () => plugins.invoke("factory", "get", identity);
  await plugins.invoke("factory", "setEnabled", {
    ...identity,
    enabled: true,
    revision: (await factory()).revision,
  });
  await plugins.invoke("factory", "saveSettings", {
    ...identity,
    settings: { ...settings, ...saved },
    revision: (await factory()).revision,
  });

  const board = () => plugins.invoke("tasks", "list", identity);
  const taskOf = async (id: string) => {
    const task = (await board()).tasks.find((entry) => entry.id === id);
    if (!task) throw new Error(`No task ${id}`);
    return task;
  };
  const statusOf = async (id: string) =>
    (await board()).tasks.find((task) => task.id === id)?.status;
  const item = async (taskId: string) =>
    (await factory()).items.find((entry) => entry.taskId === taskId);
  const tool = async (name: string, args: unknown) =>
    (await plugins.specTool(name as never, args, {
      project: "/repo",
      epoch: identity.databaseEpoch,
    })) as SpecToolResult;
  const approve = (spec: Spec, step: SpecStep) =>
    plugins.invoke("specs", "approve", { ...identity, id: spec.id, revision: spec.revision, step });
  /** A person writes a spec, approves its four steps and adds it to the Factory queue. */
  const queue = async (name: string) => {
    const saved = await plugins.invoke("tasks", "save", {
      ...identity,
      name,
      description: "",
      tags: [],
    });
    const task = saved.tasks.find((entry) => entry.name === name);
    if (!task) throw new Error(`No task named ${name}`);
    let spec = await approve(
      (await tool("code60_read_spec", { specId: task.specId })).spec,
      "intent",
    );
    for (const [step, content] of [
      ["requirements", { requirements }],
      ["design", { design }],
      ["plan", { plan }],
    ] as const) {
      const written = await tool("code60_update_spec", {
        specId: task.specId,
        revision: spec.revision,
        ...content,
      });
      spec = await approve(written.spec, step);
    }
    await enqueue(task.id);
    return { id: task.id, specId: task.specId, spec };
  };
  const enqueue = async (id: string) =>
    plugins.invoke("factory", "queue", {
      ...identity,
      taskId: id,
      revision: (await taskOf(id)).revision,
    });
  const back = async (id: string) =>
    plugins.invoke("tasks", "move", {
      ...identity,
      id,
      revision: (await taskOf(id)).revision,
      to: "ready",
    });
  const resume = async (id: string) =>
    plugins.invoke("factory", "resume", {
      ...identity,
      taskId: id,
      revision: (await taskOf(id)).revision,
    });
  const remove = (id: string) => plugins.invoke("tasks", "delete", { ...identity, id });
  const tick = async () => {
    minutes += 2;
    await plugins.factoryTick(["/repo"], identity.databaseEpoch);
  };
  const finish = (state: FactoryBuildState) => {
    const last = started.at(-1);
    if (!last) throw new Error("Nothing was started");
    states.set(last, state);
  };

  /**
   * A build's workflow as the gateway reports it to the Debugger. The record of a failed build is
   * kept after its task is built again and merged, as `removeScheduled` keeps it.
   */
  const workflowReport = (workflowId: string) => {
    const state = states.get(workflowId) ?? "missing";
    const status = state === "missing" || state === "waiting" ? "failed" : state;
    const snapshot = {
      runId: workflowId,
      status,
      ...(status === "failed"
        ? { reason: "Task 1 failed. Fresh-session retry limit reached." }
        : {}),
    } as unknown as WorkflowSnapshot;
    return collectWorkflowIncidents(
      workflowId,
      "Inbox alerts",
      snapshot,
      now().toISOString(),
      origins.get(workflowId),
    );
  };

  const env = await privateEnv();
  const service = new DebuggerService({
    env,
    now,
    schedule: () => () => {},
    runHealthCheck: async () => ({ checks: [] }) as unknown as HealthSnapshot,
    inspectHeartbeat: async () => ({ lastCompletedRun: null }) as unknown as HeartbeatSnapshot,
    readEvents: async (origin) => {
      if (origin === INCIDENT_ORIGINS.factory)
        return collectFactoryIncidents(plugins.factoryAttention(), now().toISOString());
      const workflowId = started.find((id) => INCIDENT_ORIGINS.workflow(id) === origin);
      return workflowId ? workflowReport(workflowId) : undefined;
    },
  });
  await service.start();
  /** What the gateway does when a build's workflow changes. */
  const observeWorkflows = async () => {
    for (const workflowId of started) {
      const report = workflowReport(workflowId);
      await service.observeEvents(
        INCIDENT_ORIGINS.workflow(workflowId),
        report.events,
        report.settled,
      );
    }
  };
  /** What the gateway does after a change: one alert and one Debugger event per stopped spec. */
  const observe = async () => {
    const stopped = plugins.factoryAttention();
    const report = collectFactoryIncidents(stopped, now().toISOString());
    await service.observeEvents(INCIDENT_ORIGINS.factory, report.events, report.settled);
    return {
      alerts: collectFactoryAlerts(stopped),
      open: service.snapshot().open.filter((entry) => entry.subject.kind === "spec"),
    };
  };
  return {
    plugins,
    store,
    identity,
    builds,
    started,
    service,
    statusOf,
    item,
    queue,
    enqueue,
    back,
    resume,
    remove,
    tick,
    finish,
    observe,
    observeWorkflows,
    forget: () => {
      known = [];
    },
  };
}

type Harness = Awaited<ReturnType<typeof factoryHarness>>;

/** Each way the Factory moves a spec to Needs attention, from a freshly queued spec. */
const PATHS: [string, Partial<FactorySettings>, (h: Harness, taskId: string) => Promise<void>][] = [
  [
    "a failed build",
    {},
    async (h) => {
      await h.tick();
      h.finish("failed");
      await h.tick();
    },
  ],
  [
    "a build that could not start",
    {},
    async (h) => {
      h.builds.start.mockRejectedValueOnce(new Error("Connect a verified provider first."));
      await h.tick();
    },
  ],
  [
    "a push that failed",
    {},
    async (h) => {
      await h.tick();
      h.finish("completed");
      h.builds.push.mockRejectedValueOnce(new Error("Git could not push."));
      await h.tick();
    },
  ],
  [
    "a review that did not finish",
    {},
    async (h) => {
      await h.tick();
      h.finish("completed");
      await h.tick();
      await h.tick();
      h.builds.review.mockRejectedValueOnce(new Error("The reviewer gave no answer."));
      await h.tick();
    },
  ],
  [
    "a workflow stopped while it waited for an answer",
    {},
    async (h) => {
      await h.tick();
      h.finish("completed");
      h.builds.stopped.mockResolvedValueOnce("asked");
      h.builds.push.mockRejectedValueOnce(new Error("No network."));
      await h.tick();
      h.finish("cancelled");
      await h.tick();
    },
  ],
  [
    "the limit on builds",
    { maxAttempts: 1 },
    async (h, taskId) => {
      await h.tick();
      h.finish("failed");
      await h.tick();
      await h.back(taskId);
      await h.enqueue(taskId);
      await h.tick();
    },
  ],
];

describe("Factory specs in Needs attention (Inbox and Debugger)", () => {
  it.each(PATHS)("raises one alert and one case for %s", async (_name, saved, stop) => {
    const h = await factoryHarness(saved);
    const { id, specId } = await h.queue("Inbox alerts");
    expect(await h.observe()).toEqual({ alerts: [], open: [] });
    await stop(h, id);
    expect(await h.statusOf(id)).toBe("factory-attention");
    const note = (await h.item(id))?.note ?? "";
    expect(note).not.toBe("");

    const { alerts, open } = await h.observe();
    expect(alerts).toEqual([
      expect.objectContaining({
        source: "factory",
        target: { kind: "spec", projectId: h.identity.projectId, specId },
      }),
    ]);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      subject: { kind: "spec", id: specId },
      title: "Spec needs attention: Inbox alerts",
      link: { kind: "spec", id: specId, projectId: h.identity.projectId, label: "Open spec" },
      symptoms: [{ source: "event", origin: "factory", code: "factory_attention" }],
    });
    // The saved note can hold GitHub text, so it never enters the alert or the case (SEC-2.3.6).
    expect(JSON.stringify({ alerts, open })).not.toContain(note);
    // Seen again unchanged, the same case stays and nothing is added to it.
    const again = await h.observe();
    expect(again.open.map((entry) => [entry.id, entry.symptoms.length])).toEqual([
      [open[0]?.id, 1],
    ]);
  });

  const stoppedSpec = async () => {
    const h = await factoryHarness();
    const task = await h.queue("Inbox alerts");
    await h.tick();
    h.finish("failed");
    await h.tick();
    expect((await h.observe()).open).toHaveLength(1);
    return { h, task };
  };

  const expectSettled = async (h: Harness) => {
    expect(await h.observe()).toEqual({ alerts: [], open: [] });
    expect(h.service.snapshot().history[0]).toMatchObject({
      subject: { kind: "spec" },
      state: "resolved",
      resolution: "cleared",
    });
  };

  it("settles both when a person moves the spec Back to Ready", async () => {
    const { h, task } = await stoppedSpec();
    await h.back(task.id);
    await expectSettled(h);
  });

  it("settles both when the spec is queued again, and opens a new case if it stops again", async () => {
    const { h, task } = await stoppedSpec();
    await h.back(task.id);
    await h.enqueue(task.id);
    await expectSettled(h);
    await h.tick();
    h.finish("failed");
    await h.tick();
    const { open } = await h.observe();
    expect(open).toHaveLength(1);
    expect(open[0]?.id).not.toBe(h.service.snapshot().history[0]?.id);
  });

  it("settles both when a person continues the spec", async () => {
    const h = await factoryHarness();
    const task = await h.queue("Inbox alerts");
    await h.tick();
    h.finish("completed");
    h.builds.push.mockRejectedValueOnce(new Error("Git could not push."));
    await h.tick();
    expect((await h.observe()).open).toHaveLength(1);
    await h.resume(task.id);
    await expectSettled(h);
  });

  it("settles both when the spec is deleted or its project is forgotten", async () => {
    const deleted = await stoppedSpec();
    await deleted.h.remove(deleted.task.id);
    await expectSettled(deleted.h);

    const forgotten = await stoppedSpec();
    forgotten.h.forget();
    await expectSettled(forgotten.h);
  });

  it("checks a case again by reading the column, as Relay's probe does", async () => {
    const { h, task } = await stoppedSpec();
    const id = h.service.snapshot().open[0]?.id;
    expect(await h.service.tool("code60_incident_probe", { id })).toMatchObject({
      outcome: "still_failing",
      incident: { subject: "spec", link: "Open spec", repair: null },
    });
    await h.back(task.id);
    expect(await h.service.tool("code60_incident_close", { id })).toMatchObject({
      outcome: "resolved",
    });
  });
});

describe("a failed Factory build in the Debugger (#703)", () => {
  it("leaves no open case once the spec is queued again and built to Done", async () => {
    const h = await factoryHarness();
    const task = await h.queue("Inbox alerts");
    await h.tick();
    h.finish("failed");
    await h.tick();
    await h.observeWorkflows();
    const { open } = await h.observe();
    // One case for the failure: the spec's, whose fix is on the spec and never a workflow restart.
    expect(h.service.snapshot().open).toEqual(open);
    expect(open).toHaveLength(1);
    expect(JSON.stringify(h.service.snapshot().open)).not.toContain("start it again");

    // A person queues it again and the Factory builds it through review and merge to Done.
    await h.back(task.id);
    await h.enqueue(task.id);
    await h.tick();
    expect(await h.statusOf(task.id)).toBe("factory-building");
    h.finish("completed");
    for (let step = 0; step < 6 && (await h.statusOf(task.id)) !== "done"; step++) await h.tick();
    expect(await h.statusOf(task.id)).toBe("done");
    expect(h.builds.tidy).toHaveBeenCalledWith(task.id);
    await h.observeWorkflows();
    await h.observe();
    expect(h.service.snapshot().open).toEqual([]);
  });

  it("ends a workflow case an earlier version opened for a Factory build", async () => {
    const h = await factoryHarness();
    await h.queue("Inbox alerts");
    await h.tick();
    h.finish("failed");
    await h.tick();
    const workflowId = h.started[0] ?? "";
    const earlier = collectWorkflowIncidents(
      workflowId,
      "Inbox alerts",
      { runId: workflowId, status: "failed" } as unknown as WorkflowSnapshot,
      new Date(T0).toISOString(),
    );
    await h.service.observeEvents(
      INCIDENT_ORIGINS.workflow(workflowId),
      earlier.events,
      earlier.settled,
    );
    const id = h.service.snapshot().open[0]?.id;
    expect(h.service.snapshot().open[0]).toMatchObject({ subject: { kind: "workflow" } });
    // Relay's close asks the workflow again, which now reports it as Factory work.
    expect(await h.service.tool("code60_incident_close", { id })).toMatchObject({
      outcome: "resolved",
    });
  });
});
