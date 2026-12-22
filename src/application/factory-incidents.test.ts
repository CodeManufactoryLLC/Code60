import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_HEARTBEAT_POLICY,
  FACTORY_DEFAULT_SETTINGS,
  type FactorySettings,
  type HealthSnapshot,
  type HeartbeatPolicy,
  type HeartbeatSnapshot,
  incidentBriefWaitingSpecs,
  type Spec,
  type SpecToolResult,
  type WorkflowOrigin,
  type WorkflowSnapshot,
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
  ...FACTORY_DEFAULT_SETTINGS,
  baseBranch: "main",
  checkCommand: "",
  everyMinutes: 1,
  maxMinutes: 120,
  maxAttempts: 3,
  buildsAtOnce: 1,
  autoApprove: false,
  maxReviews: 3,
  reviewNotes: "",
  autoMerge: true,
  mergeMethod: "squash",
  requireChecks: true,
  protectedPaths: "",
  holdProtectedPaths: false,
  specStorage: "database",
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
    readProjectText: () => Promise.reject(new Error("Not used here")),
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
  const plugins = new HostPlugins(ports);
  const states = new Map<string, FactoryBuildState>();
  const started: string[] = [];
  const origins = new Map<string, WorkflowOrigin>();
  let merged = false;
  const builds = {
    providers: vi.fn(() => []),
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
    base: vi.fn(async () => COMMIT),
    update: vi.fn(async () => ({ base: COMMIT, conflicts: [] })),
    takeHead: vi.fn(async () => ({ commit: COMMIT, base: COMMIT })),
    rerun: vi.fn(async () => ({ outcome: "done" as const })),
    pull: vi.fn(async () => ({
      state: merged ? ("merged" as const) : ("open" as const),
      head: COMMIT,
      base: "main",
      mergeable: "yes" as const,
      inQueue: false,
      mergeCommit: merged ? MERGED : null,
      checks: "success" as const,
    })),
    merge: vi.fn(async () => {
      merged = true;
      return { outcome: "merged" as const };
    }),
    checks: vi.fn(async () => ({ state: "success" as const, runs: [] })),
    label: vi.fn(async () => {}),
    tokens: vi.fn(async () => new Map<string, number>()),
    tokenTurns: vi.fn(async () => []),
    ignored: vi.fn(async () => false),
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
  // The line's gates as these settings meant them: a build every minute, merged without asking.
  const line = await plugins.invoke("factory", "line", { databaseEpoch: identity.databaseEpoch });
  await plugins.invoke("factory", "saveLine", {
    databaseEpoch: identity.databaseEpoch,
    revision: line.revision,
    settings: {
      ...line.settings,
      "factory-building": { ...line.settings["factory-building"], everyMinutes: 1 },
      "factory-deploying": { ...line.settings["factory-deploying"], control: "system" },
    },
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
  const approve = (spec: Spec) =>
    plugins.invoke("specs", "approve", { ...identity, id: spec.id, revision: spec.revision });
  /** A person has a spec written, approves it and adds it to the Factory queue. */
  const queue = async (name: string) => {
    const saved = await plugins.invoke("tasks", "save", {
      ...identity,
      name,
      description: "",
      tags: [],
    });
    const task = saved.tasks.find((entry) => entry.name === name);
    if (!task) throw new Error(`No task named ${name}`);
    let spec = (await tool("code60_read_spec", { specId: task.specId })).spec;
    for (const content of [{ requirements }, { design }, { plan }])
      spec = (
        await tool("code60_update_spec", {
          specId: task.specId,
          revision: spec.revision,
          ...content,
        })
      ).spec;
    spec = await approve(spec);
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
  let policy: HeartbeatPolicy = { ...DEFAULT_HEARTBEAT_POLICY };
  /** The database the repair writes to, as the gateway reads it from the snapshot. */
  let epoch = identity.databaseEpoch;
  const briefs: string[] = [];
  const service = new DebuggerService({
    env,
    now,
    schedule: () => () => {},
    runHealthCheck: async () => ({ checks: [] }) as unknown as HealthSnapshot,
    inspectHeartbeat: async () => ({ lastCompletedRun: null }) as unknown as HeartbeatSnapshot,
    heartbeatPolicy: () => policy,
    updateHeartbeatPolicy: async (next) => {
      policy = next;
      return { policy, lastCompletedRun: null } as unknown as HeartbeatSnapshot;
    },
    relay: {
      ready: () => true,
      // As Relay's mailbox does: re-check the cases, deliver, then count the brief.
      brief: async (text, caseIds) => {
        if (!service.briefCaseOpen(caseIds)) return false;
        briefs.push(text);
        await service.briefCounted(caseIds);
        return true;
      },
    },
    // As the gateway does: the spec comes only from the case's subject.
    runDirectRepair: async (repairId, subject) => {
      if (repairId !== "requeue-spec" || subject.kind !== "spec" || !subject.id)
        throw new Error("Code60 cannot start this work again.");
      return plugins.factoryRequeue(subject.id, epoch);
    },
    readEvents: async (origin) => {
      if (origin === INCIDENT_ORIGINS.factory)
        return collectFactoryIncidents(
          plugins.factoryAttention(),
          plugins.factoryWaiting(),
          now().toISOString(),
        );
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
  /**
   * What the gateway does after a change: one alert per stopped spec, and one Debugger event per
   * stopped or waiting spec.
   */
  const observe = async () => {
    const stopped = plugins.factoryAttention();
    const report = collectFactoryIncidents(stopped, plugins.factoryWaiting(), now().toISOString());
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
    briefs,
    factory,
    forget: () => {
      known = [];
    },
    /** The Factory's next check with the project closed: it stays known. */
    close: () => plugins.factoryTick([], identity.databaseEpoch),
    turnOff: async () =>
      plugins.invoke("factory", "setEnabled", {
        ...identity,
        enabled: false,
        revision: (await factory()).revision,
      }),
    /** A later database: a write meant for this one is refused. */
    reconnect: () => {
      epoch += 1;
    },
    saveSettings: async (more: Partial<FactorySettings>) =>
      plugins.invoke("factory", "saveSettings", {
        ...identity,
        settings: { ...settings, ...saved, ...more },
        revision: (await factory()).revision,
      }),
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
    // The saved note can hold GitHub text, so it never enters the alert or the case.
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
      incident: { subject: "spec", link: "Open spec", repair: { id: "requeue-spec" } },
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

describe("Relay queues a stopped Factory spec again (#704)", () => {
  /** A spec whose build failed, with its case handed to Relay. */
  const stopped = async (saved: Partial<FactorySettings> = {}) => {
    const h = await factoryHarness(saved);
    const task = await h.queue("Inbox alerts");
    await h.tick();
    h.finish("failed");
    await h.tick();
    const { open } = await h.observe();
    const id = open[0]?.id ?? "";
    expect(open[0]).toMatchObject({ id, owner: "person" });
    expect(h.briefs).toEqual([]);
    await h.service.handle({ action: "escalate", caseId: id });
    expect(h.service.snapshot().open[0]).toMatchObject({ id, owner: "relay" });
    return { h, task, id };
  };
  const repair = (h: Harness, id: string) => h.service.tool("code60_incident_repair", { id });
  const turnOnRetries = (h: Harness) =>
    h.service.handle({ action: "autonomy", domain: "retries", enabled: true });

  it("re-queues the spec at its approved revision, and the Factory builds it again", async () => {
    const { h, task, id } = await stopped();
    await turnOnRetries(h);
    // Switching it on starts nothing: the Supervisor never queues a spec by itself.
    expect(await h.statusOf(task.id)).toBe("factory-attention");
    expect(h.briefs.join("\n")).toContain("requeue-spec");

    expect(await repair(h, id)).toMatchObject({
      outcome: "resolved",
      incident: { attempts: [{ repair: "requeue-spec", outcome: "resolved" }] },
    });
    expect(await h.statusOf(task.id)).toBe("factory-queued");
    // The approval a person gave stands, and the failed build counts toward the limit.
    expect(await h.item(task.id)).toMatchObject({
      approvedRevision: task.spec.revision,
      builtRevision: task.spec.revision,
      attempts: 1,
    });
    expect(h.service.snapshot().history[0]).toMatchObject({ id, state: "resolved" });

    await h.tick();
    expect(await h.statusOf(task.id)).toBe("factory-building");
    expect(h.started).toHaveLength(2);
    expect(await h.item(task.id)).toMatchObject({ attempts: 2, building: true });
  });

  it("is refused while Retry failed work is off, which it is by default", async () => {
    const { h, task, id } = await stopped();
    expect(h.service.snapshot().autonomy?.retries).toBe(false);
    expect(await repair(h, id)).toMatchObject({
      outcome: "repair_unavailable",
      detail: "Turn on Retry failed work to let Code60 repair this.",
    });
    await expect(h.service.handle({ action: "repair", caseId: id })).rejects.toThrow(
      "Turn on Retry failed work",
    );
    expect(await h.statusOf(task.id)).toBe("factory-attention");
  });

  it("runs at most once for one failure", async () => {
    const { h, task, id } = await stopped();
    await turnOnRetries(h);
    // A try that could not write still used the one try for this failure.
    h.reconnect();
    expect(await repair(h, id)).toMatchObject({
      outcome: "still_failing",
      incident: { attempts: [{ repair: "requeue-spec", outcome: "failed" }] },
    });
    expect(await repair(h, id)).toMatchObject({
      outcome: "repair_unavailable",
      detail: "Code60 already tried this once for this failure.",
    });
    await expect(h.service.handle({ action: "repair", caseId: id })).rejects.toThrow(
      "already tried this once",
    );
    expect(await h.statusOf(task.id)).toBe("factory-attention");

    // Queued again, the case is over: it cannot be repaired a second time.
    const other = await stopped();
    await turnOnRetries(other.h);
    await repair(other.h, other.id);
    expect(await repair(other.h, other.id)).toMatchObject({ outcome: "not_open" });
  });

  it("is refused when the spec used up its builds, until a person raises the limit", async () => {
    const { h, task, id } = await stopped({ maxAttempts: 1 });
    await turnOnRetries(h);
    expect(await repair(h, id)).toMatchObject({
      outcome: "repair_unavailable",
      detail:
        "The Factory built this spec 1 time, which is the limit. A person changes the spec or raises the limit.",
      incident: { attempts: [{ repair: "requeue-spec", outcome: "refused" }] },
    });
    expect(await h.statusOf(task.id)).toBe("factory-attention");
    // A refusal changed nothing, so it is not the one try for this failure.
    await h.saveSettings({ maxAttempts: 2 });
    expect(await repair(h, id)).toMatchObject({ outcome: "resolved" });
    expect(await h.statusOf(task.id)).toBe("factory-queued");
  });

  it("is refused when the spec changed after a person approved it (KB-SUB-001)", async () => {
    const { h, task, id } = await stopped();
    await turnOnRetries(h);
    // A change the Factory did not see.
    h.store.run("UPDATE code60_factory_items SET approved_revision = 1 WHERE task_id = ?", task.id);
    expect(await repair(h, id)).toMatchObject({
      outcome: "repair_unavailable",
      detail:
        "The spec changed after it was approved, so a person approves it and queues it again.",
    });
    expect(await h.statusOf(task.id)).toBe("factory-attention");
    expect(await h.item(task.id)).toMatchObject({ approvedRevision: 1 });
  });

  it("takes the spec only from the case: Relay names a case and nothing else", async () => {
    const { h, id } = await stopped();
    await turnOnRetries(h);
    const other = randomUUID();
    for (const args of [
      { id, specId: other },
      { id, column: "factory-queued" },
      { id, revision: 1 },
    ])
      await expect(h.service.tool("code60_incident_repair", args)).rejects.toThrow(
        "Invalid incident request",
      );
  });
});

describe("a Factory build waiting on a question in the Debugger", () => {
  /** A spec whose push failed and whose workflow now waits for the person's answer. */
  const waiting = async () => {
    const h = await factoryHarness();
    const task = await h.queue("Inbox alerts");
    await h.tick();
    h.finish("completed");
    h.builds.stopped.mockResolvedValueOnce("asked");
    h.builds.push.mockRejectedValueOnce(new Error("No network."));
    await h.tick();
    h.finish("waiting");
    await h.tick();
    expect(await h.statusOf(task.id)).toBe("factory-building");
    expect(await h.item(task.id)).toMatchObject({ asked: true });
    return { h, task };
  };

  const expectSettled = async (h: Harness) => {
    expect(await h.observe()).toEqual({ alerts: [], open: [] });
    expect(h.service.snapshot().history[0]).toMatchObject({
      subject: { kind: "spec" },
      state: "resolved",
      symptoms: [{ code: "factory_waiting" }],
    });
  };

  it("opens one case for the spec, with no alert and no repair, and hands it to Relay", async () => {
    const { h, task } = await waiting();
    await h.service.handle({ action: "escalation", enabled: true });
    expect(h.plugins.factoryWaiting()).toEqual([
      {
        projectId: h.identity.projectId,
        specId: task.specId,
        title: "Inbox alerts",
        workflowId: h.started[0],
        step: "push and pull request",
      },
    ]);
    expect(h.plugins.factoryAttention()).toEqual([]);
    const note = (await h.item(task.id))?.note ?? "";
    expect(note).toContain("Waiting for an answer on the workflow.");

    const { alerts, open } = await h.observe();
    // The workflow's own alert asks for the answer: the Inbox gets nothing new (REQ-14).
    expect(alerts).toEqual([]);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      subject: { kind: "spec", id: task.specId },
      title: "Spec waits for an answer: Inbox alerts",
      link: { kind: "spec", id: task.specId, projectId: h.identity.projectId },
      symptoms: [{ source: "event", origin: "factory", code: "factory_waiting" }],
      owner: "relay",
    });
    expect(open[0]).not.toHaveProperty("repair");
    expect(h.briefs).toHaveLength(1);
    expect(h.briefs[0]).not.toContain("requeue-spec");
    expect(h.briefs[0]).toContain(`Workflow ${h.started[0]}. Step: push and pull request.`);
    // The note can hold the step's error, so it never enters the case.
    expect(JSON.stringify(open)).not.toContain("No network.");
    // Seen again unchanged, the same case stays.
    expect((await h.observe()).open.map((entry) => [entry.id, entry.symptoms.length])).toEqual([
      [open[0]?.id, 1],
    ]);

    const id = open[0]?.id;
    expect(await h.service.tool("code60_incident_probe", { id })).toMatchObject({
      outcome: "still_failing",
    });
  });

  it("from wait to answer: one case, a brief that names only this build, settled by the answer", async () => {
    const { h, task } = await waiting();
    await h.service.handle({ action: "escalation", enabled: true });
    const [open] = (await h.observe()).open;
    expect(open).toMatchObject({ owner: "relay", symptoms: [{ code: "factory_waiting" }] });

    // The brief Code60 sent is what lets that incident turn answer this build and no other.
    expect(h.briefs).toHaveLength(1);
    const brief = h.briefs[0] ?? "";
    expect(incidentBriefWaitingSpecs(brief)).toEqual([
      { id: task.specId, projectId: h.identity.projectId },
    ]);
    expect(brief).toContain("code60_answer_workflow");
    expect(brief).not.toContain("No network.");

    // Relay's answer lets the build go on: the Factory clears the question and the case settles.
    h.finish("completed");
    await h.tick();
    expect(await h.item(task.id)).not.toHaveProperty("asked");
    expect(await h.observe()).toEqual({ alerts: [], open: [] });
    expect(h.service.snapshot().history[0]).toMatchObject({
      id: open?.id,
      state: "resolved",
      resolution: "relay",
      symptoms: [{ code: "factory_waiting" }],
    });
    // No second brief: the case is over.
    expect(h.briefs).toHaveLength(1);
  });

  it("settles when the person answers, and the probe reads the line again", async () => {
    const { h } = await waiting();
    const id = (await h.observe()).open[0]?.id;
    h.finish("completed");
    await h.tick();
    expect(h.plugins.factoryWaiting()).toEqual([]);
    expect(await h.service.tool("code60_incident_probe", { id })).toMatchObject({
      outcome: "resolved",
    });
    expect(await h.observe()).toEqual({ alerts: [], open: [] });
  });

  it("keeps one case, now with the Needs attention repair, when the waiting workflow is stopped", async () => {
    const { h, task } = await waiting();
    const before = (await h.observe()).open[0];
    h.finish("cancelled");
    await h.tick();
    expect(await h.statusOf(task.id)).toBe("factory-attention");
    expect(h.plugins.factoryWaiting()).toEqual([]);
    const { alerts, open } = await h.observe();
    expect(alerts).toHaveLength(1);
    expect(open).toHaveLength(1);
    expect(open[0]?.id).toBe(before?.id);
    // The case reads as the newer symptom: its title and its fix.
    expect(open[0]).toMatchObject({
      title: "Spec needs attention: Inbox alerts",
      howToFix: expect.stringContaining("choose Continue"),
    });
    expect(open[0]?.symptoms).toMatchObject([
      { code: "factory_attention" },
      { code: "factory_waiting" },
    ]);
    expect(await h.service.tool("code60_incident_probe", { id: before?.id })).toMatchObject({
      outcome: "still_failing",
      incident: { repair: { id: "requeue-spec" } },
    });
  });

  it("settles when the spec goes Back to Ready", async () => {
    const { h, task } = await waiting();
    await h.observe();
    await h.back(task.id);
    await expectSettled(h);
  });

  it("settles when the Factory is turned off", async () => {
    const { h } = await waiting();
    await h.observe();
    await h.turnOff();
    await expectSettled(h);
    // The question went with the cancelled workflow: turned on again, nothing waits.
    await h.plugins.invoke("factory", "setEnabled", {
      ...h.identity,
      enabled: true,
      revision: (await h.factory()).revision,
    });
    expect(h.plugins.factoryWaiting()).toEqual([]);
    expect((await h.observe()).open).toEqual([]);
  });

  it("settles when the task leaves the Factory's columns, before the next check", async () => {
    const { h, task } = await waiting();
    await h.observe();
    h.store.run("UPDATE code60_project_tasks SET status = 'done' WHERE id = ?", task.id);
    expect(await h.item(task.id)).toMatchObject({ asked: true });
    await expectSettled(h);
  });

  it("settles when the spec is deleted or its project is forgotten", async () => {
    const deleted = await waiting();
    await deleted.h.observe();
    await deleted.h.remove(deleted.task.id);
    await expectSettled(deleted.h);

    const forgotten = await waiting();
    await forgotten.h.observe();
    forgotten.h.forget();
    await expectSettled(forgotten.h);
  });

  it("settles when its project is closed, and opens again when it is opened while still waiting", async () => {
    const { h, task } = await waiting();
    const before = (await h.observe()).open[0];
    const revisions = h.plugins.revisions();
    const opened = h.plugins.factoryOpenedRevision();
    await h.close();
    // The readers learn of it, but the Factory page is not made to read and draw again.
    expect(h.plugins.factoryOpenedRevision()).toBe(opened + 1);
    expect(h.plugins.revisions()).toEqual(revisions);
    expect(h.plugins.factoryWaiting()).toEqual([]);
    expect(await h.item(task.id)).toMatchObject({ asked: true });
    await expectSettled(h);
    expect(h.service.snapshot().history[0]?.id).toBe(before?.id);

    await h.tick();
    expect(h.plugins.factoryOpenedRevision()).toBe(opened + 2);
    const { open } = await h.observe();
    expect(open).toMatchObject([{ symptoms: [{ code: "factory_waiting" }] }]);
    expect(open[0]?.id).not.toBe(before?.id);
  });
});
