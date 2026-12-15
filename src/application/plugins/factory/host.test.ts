import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  FACTORY_COLUMN_IDS,
  type FactoryReview,
  type FactoryReviewInput,
  type FactorySettings,
  type ProjectTaskBoard,
  type Spec,
  type SpecStep,
  type SpecToolResult,
} from "../../../bridge/index.js";
import {
  HostPlugins,
  migratePlugins,
  PLUGIN_MIGRATIONS,
  type PluginHostPorts,
  sqliteStore,
} from "../index.js";
import type {
  FactoryBuildStart,
  FactoryBuildState,
  FactoryChecks,
  FactoryMerge,
  FactoryMergeOutcome,
  FactoryPull,
  FactoryPullOutcome,
  FactoryPullRead,
  FactoryPush,
} from "./builds.js";

type Outcome = "done" | "failed" | "unknown";

const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");

function memoryStore() {
  const db = new (sqlite().DatabaseSync)(":memory:");
  db.exec("CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const store = sqliteStore(db);
  migratePlugins(store, PLUGIN_MIGRATIONS);
  return store;
}

const identity = { projectId: randomUUID(), databaseEpoch: 1 };
const scope = { project: "/repo", epoch: 1 };

/** Plugin hosts over an in-memory database; the Factory plugin is on unless `saved` says not. */
function host(saved: Record<string, boolean> = { factory: true }) {
  const store = memoryStore();
  const changed = vi.fn();
  let clock = 0;
  let minutes = 0;
  const ports: PluginHostPorts = {
    project: () => "/repo",
    assertDatabase: () => undefined,
    // As the application does for a remote-capable backend: a write names the database it is for.
    write: (epoch, operation) =>
      epoch === identity.databaseEpoch
        ? operation()
        : Promise.reject(new Error("This request needs the current database epoch")),
    storage: () => store,
    confirm: async () => true,
    now: () => new Date(Date.UTC(2026, 11, 9, 0, minutes, clock++)).toISOString(),
    changed,
  };
  const plugins = new HostPlugins({
    ...ports,
    switches: { read: async () => saved, write: async () => undefined },
  });
  const tool = async (name: string, args: unknown) =>
    (await plugins.specTool(name as never, args, scope)) as SpecToolResult;
  const approve = (spec: Spec, step: SpecStep) =>
    plugins.invoke("specs", "approve", { ...identity, id: spec.id, revision: spec.revision, step });
  const board = () => plugins.invoke("tasks", "list", identity);
  const factory = () => plugins.invoke("factory", "get", identity);
  const turnOn = async () =>
    plugins.invoke("factory", "setEnabled", {
      ...identity,
      enabled: true,
      revision: (await factory()).revision,
    });
  const addTask = async (name: string, description = "") => {
    const saved = await plugins.invoke("tasks", "save", {
      ...identity,
      name,
      description,
      status: "backlog",
      tags: [],
    });
    return taskNamed(saved, name);
  };
  const statusOf = async (id: string) =>
    (await board()).tasks.find((task) => task.id === id)?.status;
  const wait = (more: number) => {
    minutes += more;
  };
  return {
    plugins,
    store,
    changed,
    tool,
    approve,
    board,
    factory,
    turnOn,
    addTask,
    statusOf,
    wait,
  };
}

function taskNamed(board: ProjectTaskBoard, name: string) {
  const task = board.tasks.find((entry) => entry.name === name);
  if (!task) throw new Error(`No task named ${name}`);
  return task;
}

const requirements = [
  {
    id: "REQ-1.1",
    title: "List waiting runs",
    section: "Inbox",
    text: "When a run waits, the app shall list it.",
  },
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

/** A chat writes the three later steps and a person approves all four. */
async function approveAll(
  { tool, approve }: Pick<ReturnType<typeof host>, "tool" | "approve">,
  specId: string,
): Promise<Spec> {
  let spec = (await tool("code60_read_spec", { specId })).spec;
  spec = await approve(spec, "intent");
  for (const [step, content] of [
    ["requirements", { requirements }],
    ["design", { design }],
    ["plan", { plan }],
  ] as const) {
    const written = await tool("code60_update_spec", {
      specId,
      revision: spec.revision,
      ...content,
    });
    spec = await approve(written.spec, step);
  }
  return spec;
}

const settings: FactorySettings = {
  baseBranch: "main",
  checkCommand: "",
  everyMinutes: 15,
  maxMinutes: 120,
  maxAttempts: 3,
  autoApprove: false,
  maxReviews: 3,
  reviewNotes: "",
  autoMerge: false,
  mergeMethod: "squash",
  requireChecks: true,
  protectedPaths: "",
};

describe("Factory", () => {
  it("is off for a project until a person turns it on (SEC-2.3.1)", async () => {
    const { factory, board, turnOn } = host();
    expect(await factory()).toEqual({ enabled: false, revision: 0, settings, items: [] });
    expect((await board()).locked).toBeUndefined();

    const on = await turnOn();
    expect(on).toEqual({ enabled: true, revision: 1, settings, items: [] });
    const after = await board();
    // The six columns sit in order before Done and belong to the Factory.
    expect(after.columns.map((column) => column.id)).toEqual([
      "backlog",
      "ready",
      "in-progress",
      ...FACTORY_COLUMN_IDS,
      "done",
    ]);
    expect(after.locked).toEqual([...FACTORY_COLUMN_IDS]);
  });

  it("refuses a stale switch and a board with no room, and stays off", async () => {
    const { plugins, factory, board, turnOn } = host();
    await expect(
      plugins.invoke("factory", "setEnabled", { ...identity, enabled: true, revision: 3 }),
    ).rejects.toThrow("The Factory changed. Reload and try again.");

    for (const name of ["One", "Two", "Three", "Four"])
      await plugins.invoke("tasks", "saveColumn", { ...identity, name });
    await expect(turnOn()).rejects.toThrow(
      "The Factory adds 6 columns and the board has room for 4. Delete 2 columns first.",
    );
    expect((await factory()).enabled).toBe(false);
    expect((await board()).columns).toHaveLength(8);
  });

  it("keeps people out of its columns while it is on", async () => {
    const { plugins, board, turnOn, addTask, factory } = host();
    await turnOn();
    const task = await addTask("Inbox alerts");

    await expect(
      plugins.invoke("tasks", "save", {
        ...identity,
        name: "Skip the spec",
        status: "factory-queued",
      }),
    ).rejects.toThrow("Only the Factory moves tasks into Queued. Use Write spec on the task");
    await expect(
      plugins.invoke("tasks", "place", {
        ...identity,
        id: task.id,
        revision: task.revision,
        status: "factory-queued",
        index: 0,
      }),
    ).rejects.toThrow("Only the Factory moves tasks into Queued");
    await expect(
      plugins.invoke("tasks", "save", {
        ...identity,
        id: task.id,
        revision: task.revision,
        name: task.name,
        status: "factory-building",
      }),
    ).rejects.toThrow("Only the Factory moves tasks into Building");
    await expect(
      plugins.invoke("tasks", "saveColumn", { ...identity, id: "factory-spec", name: "Mine" }),
    ).rejects.toThrow("Turn the Factory off for this project to rename it.");
    await expect(
      plugins.invoke("tasks", "deleteColumn", { ...identity, id: "factory-spec" }),
    ).rejects.toThrow("Turn the Factory off for this project to delete it.");

    // Off again, the columns are ordinary: a person can rename them and fill them.
    await plugins.invoke("factory", "setEnabled", {
      ...identity,
      enabled: false,
      revision: (await factory()).revision,
    });
    expect((await board()).locked).toBeUndefined();
    const placed = await plugins.invoke("tasks", "place", {
      ...identity,
      id: task.id,
      revision: task.revision,
      status: "factory-queued",
      index: 0,
    });
    expect(taskNamed(placed, "Inbox alerts").status).toBe("factory-queued");
    await plugins.invoke("tasks", "saveColumn", { ...identity, id: "factory-spec", name: "Mine" });
  });

  it("writes a spec for a task once and moves the task to Spec", async () => {
    const { plugins, turnOn, addTask, statusOf, factory, tool } = host();
    const task = await addTask("Inbox alerts", "Show every run that needs me.");
    await expect(
      plugins.invoke("factory", "startSpec", { ...identity, taskId: task.id }),
    ).rejects.toThrow("Turn on the Factory for this project first.");

    await turnOn();
    const { specId } = await plugins.invoke("factory", "startSpec", {
      ...identity,
      taskId: task.id,
    });
    expect(await statusOf(task.id)).toBe("factory-spec");
    expect((await factory()).items).toEqual([
      { taskId: task.id, specId, taskName: "Inbox alerts" },
    ]);
    const { spec } = await tool("code60_read_spec", { specId });
    expect(spec).toMatchObject({
      title: "Inbox alerts",
      intent: "Show every run that needs me.",
      steps: { intent: { status: "draft" } },
    });

    // Asking again finds the same spec. A person can edit a task that sits in Spec.
    expect(await plugins.invoke("factory", "startSpec", { ...identity, taskId: task.id })).toEqual({
      specId,
    });
    const inSpec = taskNamed(await plugins.invoke("tasks", "list", identity), "Inbox alerts");
    const renamed = await plugins.invoke("tasks", "save", {
      ...identity,
      id: inSpec.id,
      revision: inSpec.revision,
      name: "Inbox and alerts",
      status: inSpec.status,
    });
    expect(taskNamed(renamed, "Inbox and alerts").status).toBe("factory-spec");
    await expect(
      plugins.invoke("factory", "startSpec", { ...identity, taskId: randomUUID() }),
    ).rejects.toThrow("This task no longer exists");
  });

  it("uses the task name as the intent when the task has no description", async () => {
    const { plugins, turnOn, addTask, tool } = host();
    await turnOn();
    const task = await addTask("Dark mode");
    const { specId } = await plugins.invoke("factory", "startSpec", {
      ...identity,
      taskId: task.id,
    });
    expect((await tool("code60_read_spec", { specId })).spec.intent).toBe("Dark mode");
  });

  it("queues a task only at the spec revision a person fully approved (SEC-2.3.2)", async () => {
    const context = host();
    const { plugins, turnOn, addTask, statusOf, factory, tool, approve } = context;
    await turnOn();
    const first = await addTask("First");
    const second = await addTask("Second");
    const started = await plugins.invoke("factory", "startSpec", {
      ...identity,
      taskId: first.id,
    });
    const other = await plugins.invoke("factory", "startSpec", {
      ...identity,
      taskId: second.id,
    });

    // Three approved steps are not enough, and a chat's write never queues the task.
    const draft = (await tool("code60_read_spec", { specId: started.specId })).spec;
    const intent = await approve(draft, "intent");
    const written = await tool("code60_update_spec", {
      specId: started.specId,
      revision: intent.revision,
      requirements,
    });
    expect(await statusOf(first.id)).toBe("factory-spec");
    expect((await factory()).items[0]?.approvedRevision).toBeUndefined();

    let spec = await approve(written.spec, "requirements");
    for (const [step, content] of [
      ["design", { design }],
      ["plan", { plan }],
    ] as const) {
      const next = await tool("code60_update_spec", {
        specId: started.specId,
        revision: spec.revision,
        ...content,
      });
      spec = await approve(next.spec, step);
    }
    expect(await statusOf(first.id)).toBe("factory-queued");
    expect((await factory()).items.find((item) => item.taskId === first.id)).toEqual({
      taskId: first.id,
      specId: started.specId,
      approvedRevision: spec.revision,
      taskName: first.name,
    });

    // The queue keeps the order of approval: the oldest is first.
    await approveAll(context, other.specId);
    const queued = (await plugins.invoke("tasks", "list", identity)).tasks
      .filter((task) => task.status === "factory-queued")
      .sort((a, b) => a.position - b.position);
    expect(queued.map((task) => task.name)).toEqual(["First", "Second"]);

    // A chat edit after approval takes the task out of the queue until a person approves again.
    const edited = await tool("code60_update_spec", {
      specId: started.specId,
      revision: spec.revision,
      plan,
    });
    expect(await statusOf(first.id)).toBe("factory-spec");
    expect(
      (await factory()).items.find((item) => item.taskId === first.id)?.approvedRevision,
    ).toBeUndefined();
    const again = await approve(edited.spec, "plan");
    expect(await statusOf(first.id)).toBe("factory-queued");
    expect((await factory()).items.find((item) => item.taskId === first.id)?.approvedRevision).toBe(
      again.revision,
    );
  });

  it("leaves a task alone once a person moves it out, until Write spec is used again", async () => {
    const context = host();
    const { plugins, turnOn, addTask, statusOf } = context;
    await turnOn();
    const task = await addTask("Inbox alerts");
    const { specId } = await plugins.invoke("factory", "startSpec", {
      ...identity,
      taskId: task.id,
    });
    const inSpec = taskNamed(await plugins.invoke("tasks", "list", identity), "Inbox alerts");
    await plugins.invoke("tasks", "place", {
      ...identity,
      id: inSpec.id,
      revision: inSpec.revision,
      status: "backlog",
      index: 0,
    });
    await approveAll(context, specId);
    expect(await statusOf(task.id)).toBe("backlog");

    // Write spec finds the approved spec and queues the task.
    expect(await plugins.invoke("factory", "startSpec", { ...identity, taskId: task.id })).toEqual({
      specId,
    });
    expect(await statusOf(task.id)).toBe("factory-queued");
  });

  it("refuses Write spec for a task the Factory is working on", async () => {
    const { plugins, store, turnOn, addTask } = host();
    await turnOn();
    const task = await addTask("Inbox alerts");
    store.run("UPDATE code60_project_tasks SET status = 'factory-building' WHERE id = ?", task.id);
    await expect(
      plugins.invoke("factory", "startSpec", { ...identity, taskId: task.id }),
    ).rejects.toThrow("The Factory is already working on this task.");
  });

  it("returns a task to the board when its spec is deleted, and writes a new spec later", async () => {
    const { plugins, turnOn, addTask, statusOf, factory } = host();
    await turnOn();
    const task = await addTask("Inbox alerts");
    const { specId } = await plugins.invoke("factory", "startSpec", {
      ...identity,
      taskId: task.id,
    });
    await plugins.invoke("specs", "delete", { ...identity, id: specId });
    expect(await statusOf(task.id)).toBe("backlog");
    expect((await factory()).items).toEqual([]);

    const next = await plugins.invoke("factory", "startSpec", { ...identity, taskId: task.id });
    expect(next.specId).not.toBe(specId);
    expect(await statusOf(task.id)).toBe("factory-spec");
  });

  it("forgets a deleted task's link and replaces a spec that is gone", async () => {
    const { plugins, store, turnOn, addTask, factory, approve, tool, statusOf } = host();
    await turnOn();
    const gone = await addTask("Gone");
    const kept = await addTask("Kept");
    const first = await plugins.invoke("factory", "startSpec", { ...identity, taskId: gone.id });
    const second = await plugins.invoke("factory", "startSpec", { ...identity, taskId: kept.id });

    // The task is deleted; the next write to its spec drops the link.
    await plugins.invoke("tasks", "delete", { ...identity, id: gone.id });
    await approve((await tool("code60_read_spec", { specId: first.specId })).spec, "intent");
    expect((await factory()).items.map((item) => item.taskId)).toEqual([kept.id]);

    // The spec row is gone without the Factory hearing of it, as when its plugin was off.
    store.run("DELETE FROM code60_specs WHERE id = ?", second.specId);
    const replaced = await plugins.invoke("factory", "startSpec", {
      ...identity,
      taskId: kept.id,
    });
    expect(replaced.specId).not.toBe(second.specId);
    expect(await statusOf(kept.id)).toBe("factory-spec");
  });

  it("does nothing while its plugin is switched off in Settings", async () => {
    const on = host();
    await on.turnOn();
    const task = await on.addTask("Inbox alerts");

    // The same database, opened with the plugin at its default: off.
    const off = host({});
    await expect(off.factory()).rejects.toThrow(
      "Factory is turned off. Turn it on in Settings → Plugins.",
    );
    expect((await off.board()).locked).toBeUndefined();
    const created = await off.tool("code60_create_spec", { title: "Loose", intent: "No task." });
    await off.approve(created.spec, "intent");
    expect(task.status).toBe("backlog");
  });

  it("keeps a spec approval when the Factory fails afterwards", async () => {
    const { plugins, store, turnOn, addTask, tool, approve } = host();
    await turnOn();
    const task = await addTask("Inbox alerts");
    const { specId } = await plugins.invoke("factory", "startSpec", {
      ...identity,
      taskId: task.id,
    });
    store.exec("DROP TABLE code60_factory_items");
    const spec = (await tool("code60_read_spec", { specId })).spec;
    expect((await approve(spec, "intent")).steps.intent.status).toBe("approved");
  });

  it("tells the Projects and Specs pages when it changes their data", async () => {
    const { plugins, turnOn, addTask } = host();
    await turnOn();
    const task = await addTask("Inbox alerts");
    const before = plugins.revisions();
    await plugins.invoke("factory", "startSpec", { ...identity, taskId: task.id });
    const after = plugins.revisions();
    for (const plugin of ["tasks", "specs", "factory"] as const)
      expect(after[plugin] ?? 0).toBeGreaterThan(before[plugin] ?? 0);
  });
});

/** A Factory that is on, with fake workflows and tasks whose specs a person approved. */
const COMMIT = "c".repeat(40);

async function building(saved?: Partial<FactorySettings>) {
  const context = host();
  const { plugins, factory, turnOn, addTask } = context;
  const states = new Map<string, FactoryBuildState>();
  const started: FactoryBuildStart[] = [];
  /** The pull request as the fake GitHub has it; a test changes it in place. */
  const github: FactoryPullRead = {
    state: "open",
    head: COMMIT,
    inQueue: false,
    mergeCommit: null,
    checks: "success",
  };
  const builds = {
    start: vi.fn(async (input: FactoryBuildStart): Promise<"started" | "busy"> => {
      started.push(input);
      states.set(input.workflowId, "running");
      return "started";
    }),
    state: vi.fn(async (id: string) => states.get(id) ?? "missing"),
    cancel: vi.fn(async (id: string) => {
      states.set(id, "cancelled");
    }),
    push: vi.fn(async (_input: FactoryPush) => COMMIT),
    diff: vi.fn(async (_workflowId: string, _from: string) => ({
      text: "diff --git a/inbox.ts b/inbox.ts",
      truncated: false,
      head: COMMIT,
    })),
    review: vi.fn(
      async (_input: FactoryReviewInput): Promise<FactoryReview> => ({
        decision: "approve",
        summary: "It does what the spec asks.",
        findings: [],
      }),
    ),
    comment: vi.fn(
      async (_repository: string, _pull: number, _body: string): Promise<Outcome> => "done",
    ),
    paths: vi.fn(async (_workflowId: string, _from: string, _commit: string) => ["inbox.ts"]),
    tidy: vi.fn(async (_taskId: string) => {}),
    pull: vi.fn(async (_repository: string, _number: number): Promise<FactoryPullRead> => github),
    merge: vi.fn(
      async (_repository: string, _merge: FactoryMerge): Promise<FactoryMergeOutcome> => ({
        outcome: "merged",
      }),
    ),
    checks: vi.fn(
      async (_repository: string, _commit: string): Promise<FactoryChecks> => "success",
    ),
    openPullRequest: vi.fn(
      async (_repository: string, _pull: FactoryPull): Promise<FactoryPullOutcome> => ({
        outcome: "done",
        repository: "acme/widgets",
        number: 12,
      }),
    ),
  };
  plugins.attachFactoryBuilds(builds);
  await turnOn();
  if (saved)
    await plugins.invoke("factory", "saveSettings", {
      ...identity,
      settings: { ...settings, ...saved },
      revision: (await factory()).revision,
    });
  const queue = async (name: string) => {
    const task = await addTask(name);
    const { specId } = await plugins.invoke("factory", "startSpec", {
      ...identity,
      taskId: task.id,
    });
    const spec = await approveAll(context, specId);
    return { id: task.id, specId, revision: spec.revision };
  };
  const tick = (open: string[] = ["/repo"]) => plugins.factoryTick(open, identity.databaseEpoch);
  const item = async (taskId: string) =>
    (await factory()).items.find((entry) => entry.taskId === taskId);
  const finish = (state: FactoryBuildState) => {
    const last = started.at(-1);
    if (!last) throw new Error("Nothing was started");
    states.set(last.workflowId, state);
  };
  return { ...context, builds, started, github, queue, tick, item, finish };
}

describe("Factory tick", () => {
  it("builds the first queued task from the Factory's own saved state, one at a time", async () => {
    const { builds, started, queue, tick, item, finish, statusOf, wait } = await building({
      checkCommand: "npm run check",
      autoApprove: true,
      maxMinutes: 90,
    });
    const first = await queue("Inbox alerts");
    const second = await queue("Desktop alerts");

    await tick();
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      taskId: first.id,
      specId: first.specId,
      specRevision: first.revision,
      name: "Inbox alerts",
      repository: "/repo",
      baseBranch: "main",
      branch: `code60/factory-${first.id}`,
      autoApprove: true,
      maxMinutes: 90,
    });
    // Every task carries the project's check command.
    expect(started[0]?.tasks.map((task) => task.checks)).toEqual([["npm run check"]]);
    expect(await statusOf(first.id)).toBe("factory-building");
    expect(await item(first.id)).toMatchObject({
      workflowId: started[0]?.workflowId,
      builtRevision: first.revision,
      attempts: 1,
      building: true,
      taskName: "Inbox alerts",
    });

    // The second task waits while the first builds, however long that takes.
    wait(60);
    await tick();
    expect(started).toHaveLength(1);
    expect(await statusOf(second.id)).toBe("factory-queued");

    finish("completed");
    // One change leaves Code60 per step: the push, then the pull request.
    await tick();
    expect(await statusOf(first.id)).toBe("factory-building");
    expect(started).toHaveLength(1);
    await tick();
    expect(await statusOf(first.id)).toBe("factory-review");
    expect((await item(first.id))?.note).toBe("Pull request 12 is open in acme/widgets.");
    expect((await item(first.id))?.building).toBeUndefined();
    // The next task waits until the review of this one ends.
    expect(started).toHaveLength(1);
    await tick();
    expect((await item(first.id))?.approvedCommit).toBe(COMMIT);
    // The tick that ends the review starts the next one: the schedule counts from the last start.
    expect(started.map((entry) => entry.taskId)).toEqual([first.id, second.id]);
    expect(builds.cancel).not.toHaveBeenCalled();
  });

  it("waits for its schedule between starts", async () => {
    const { started, queue, tick, finish, wait } = await building({ everyMinutes: 30 });
    await queue("Inbox alerts");
    await queue("Desktop alerts");
    await tick();
    finish("completed");
    // The push, the pull request and the review each take a step.
    for (let step = 0; step < 3; step++) await tick();
    wait(29);
    await tick();
    expect(started).toHaveLength(1);
    wait(2);
    await tick();
    expect(started).toHaveLength(2);
  });

  it("starts nothing for a spec that changed after approval (SEC-2.3.2)", async () => {
    const context = await building();
    const { store, started, queue, tick, tool, statusOf, item } = context;
    const edited = await queue("Inbox alerts");
    const spec = (await tool("code60_read_spec", { specId: edited.specId })).spec;
    await tool("code60_update_spec", {
      specId: edited.specId,
      revision: spec.revision,
      requirements: [...requirements],
    });
    // A change the Factory did not see, as when its plugin was off, is caught at the tick.
    const unseen = await queue("Desktop alerts");
    store.run("UPDATE code60_factory_items SET approved_revision = 1 WHERE task_id = ?", unseen.id);

    await tick();
    expect(started).toEqual([]);
    expect(await statusOf(edited.id)).toBe("factory-spec");
    expect(await statusOf(unseen.id)).toBe("factory-spec");
    expect(await item(unseen.id)).toMatchObject({
      note: "The spec changed after it was approved. Approve it again.",
    });
    expect((await item(unseen.id))?.approvedRevision).toBeUndefined();
  });

  it("denies rather than waits: a build that asks for an answer is stopped (SEC-2.3.3)", async () => {
    const { builds, started, queue, tick, finish, statusOf, item } = await building();
    const task = await queue("Inbox alerts");
    await tick();
    expect(started[0]?.autoApprove).toBe(false);
    finish("waiting");
    await tick();
    expect(builds.cancel).toHaveBeenCalledWith(started[0]?.workflowId);
    expect(await statusOf(task.id)).toBe("factory-attention");
    expect((await item(task.id))?.note).toBe(
      "The build asked for an answer, and the Factory does not wait for one. It was stopped.",
    );
  });

  it("stops a build that takes longer than its limit (SEC-2.3.4)", async () => {
    const { builds, started, queue, tick, statusOf, item, wait } = await building({
      maxMinutes: 45,
    });
    const task = await queue("Inbox alerts");
    await tick();
    wait(44);
    await tick();
    expect(await statusOf(task.id)).toBe("factory-building");
    wait(2);
    await tick();
    expect(builds.cancel).toHaveBeenCalledWith(started[0]?.workflowId);
    expect(await statusOf(task.id)).toBe("factory-attention");
    expect((await item(task.id))?.note).toBe("The build took longer than 45 minutes.");
  });

  it("builds one approved spec only as often as its limit allows (SEC-2.3.4)", async () => {
    const { plugins, started, queue, tick, finish, statusOf, item, wait } = await building({
      maxAttempts: 2,
      everyMinutes: 1,
    });
    const task = await queue("Inbox alerts");
    for (const [attempt, state] of (["failed", "missing"] as const).entries()) {
      await tick();
      expect(started).toHaveLength(attempt + 1);
      finish(state);
      wait(2);
      await tick();
      expect(await statusOf(task.id)).toBe("factory-attention");
      // Write spec on a task in Needs attention queues its approved spec again.
      await plugins.invoke("factory", "startSpec", { ...identity, taskId: task.id });
      expect(await statusOf(task.id)).toBe("factory-queued");
    }
    expect((await item(task.id))?.attempts).toBe(2);
    await tick();
    expect(started).toHaveLength(2);
    expect(await statusOf(task.id)).toBe("factory-attention");
    expect((await item(task.id))?.note).toBe(
      "The Factory built this task 2 times, which is the limit. Change the spec or raise the limit.",
    );
  });

  it("says why a build ended badly", async () => {
    const { queue, tick, finish, item, wait } = await building({ everyMinutes: 1 });
    const failed = await queue("Inbox alerts");
    await tick();
    finish("failed");
    wait(2);
    const cancelled = await queue("Desktop alerts");
    await tick();
    expect((await item(failed.id))?.note).toBe("The build failed. Open Workflows to see why.");
    finish("cancelled");
    await tick();
    expect((await item(cancelled.id))?.note).toBe("The build was cancelled.");
  });

  it("stops when a person moves the task out, turns the Factory off or closes the project (SEC-2.3.7)", async () => {
    const context = await building({ everyMinutes: 1 });
    const { plugins, builds, started, queue, tick, finish, statusOf, item, wait, factory } =
      context;
    const moved = await queue("Inbox alerts");
    const second = await queue("Desktop alerts");
    await tick();
    const card = taskNamed(await plugins.invoke("tasks", "list", identity), "Inbox alerts");
    await plugins.invoke("tasks", "place", {
      ...identity,
      id: card.id,
      revision: card.revision,
      status: "backlog",
      index: 0,
    });
    // A closed project gets no step at all.
    wait(2);
    await tick([]);
    expect(builds.cancel).not.toHaveBeenCalled();
    await tick();
    expect(builds.cancel).toHaveBeenCalledWith(started[0]?.workflowId);
    expect(await statusOf(moved.id)).toBe("backlog");
    expect(await item(moved.id)).toMatchObject({
      note: "Stopped: the task was moved out of Building.",
    });
    // A build that completes after Stop moves nothing.
    finish("completed");
    expect(started.map((entry) => entry.taskId)).toEqual([moved.id, second.id]);

    await plugins.invoke("factory", "setEnabled", {
      ...identity,
      enabled: false,
      revision: (await factory()).revision,
    });
    expect(builds.cancel).toHaveBeenCalledWith(started[1]?.workflowId);
    expect(await item(second.id)).toMatchObject({ note: "Stopped: the Factory was turned off." });
    expect((await item(second.id))?.building).toBeUndefined();
    await queue("Late task").catch(() => undefined);
    wait(5);
    await tick();
    expect(started).toHaveLength(2);
    expect(await statusOf(second.id)).toBe("factory-building");
  });

  it("leaves a task queued while another workflow uses the checkout", async () => {
    const { builds, started, queue, tick, statusOf, item } = await building();
    const task = await queue("Inbox alerts");
    builds.start.mockResolvedValueOnce("busy");
    await tick();
    expect(await statusOf(task.id)).toBe("factory-queued");
    expect(await item(task.id)).toMatchObject({
      note: "Waiting: another workflow is using this project's checkout.",
    });
    expect(await item(task.id)).not.toHaveProperty("attempts");
    expect(await item(task.id)).not.toHaveProperty("building");
    expect(await item(task.id)).not.toHaveProperty("workflowId");
    // Nothing started, so the schedule does not hold the next try back.
    await tick();
    expect(started).toHaveLength(1);
    expect(await statusOf(task.id)).toBe("factory-building");
  });

  it("moves a task to Needs attention when its build cannot start", async () => {
    const { builds, queue, tick, statusOf, item } = await building();
    const task = await queue("Inbox alerts");
    builds.start.mockRejectedValueOnce(new Error("Connect a verified provider first."));
    await tick();
    expect(await statusOf(task.id)).toBe("factory-attention");
    expect((await item(task.id))?.note).toBe(
      "The build could not start. Connect a verified provider first.",
    );
  });

  it("changes nothing when it is not told which database it works on", async () => {
    const { plugins, started, queue, statusOf } = await building();
    const task = await queue("Inbox alerts");
    await plugins.factoryTick(["/repo"]);
    await plugins.factoryTick(["/repo"], identity.databaseEpoch + 1);
    expect(started).toEqual([]);
    expect(await statusOf(task.id)).toBe("factory-queued");
  });

  it("does nothing without workflows, without its plugin, or for a card with no spec", async () => {
    const idle = host();
    await idle.turnOn();
    await expect(idle.plugins.factoryTick(["/repo"])).resolves.toBeUndefined();

    const off = host({ factory: false });
    const start = vi.fn();
    off.plugins.attachFactoryBuilds({
      start,
      state: vi.fn(),
      cancel: vi.fn(),
      push: vi.fn(),
      openPullRequest: vi.fn(),
      diff: vi.fn(),
      review: vi.fn(),
      comment: vi.fn(),
      paths: vi.fn(),
      tidy: vi.fn(),
      pull: vi.fn(),
      merge: vi.fn(),
      checks: vi.fn(),
    });
    await off.plugins.factoryTick(["/repo"]);
    expect(start).not.toHaveBeenCalled();

    const { store, started, addTask, tick } = await building();
    const stray = await addTask("Left in Queued");
    store.run("UPDATE code60_project_tasks SET status = 'factory-queued' WHERE id = ?", stray.id);
    await tick();
    expect(started).toEqual([]);
  });
});

describe("Factory delivery", () => {
  const built = async (saved?: Partial<FactorySettings>) => {
    const context = await building(saved);
    const task = await context.queue("Inbox alerts");
    await context.tick();
    context.finish("completed");
    return { ...context, task, branch: `code60/factory-${task.id}` };
  };

  it("pushes the build, then opens its pull request, from saved state alone (SEC-2.3.5, SEC-2.3.8)", async () => {
    const { builds, started, tick, item, statusOf, task, branch } = await built({
      baseBranch: "develop",
    });
    await tick();
    expect(builds.push).toHaveBeenCalledExactlyOnceWith({
      repository: "/repo",
      workflowId: started[0]?.workflowId,
      branch,
      target: branch,
      message: "Inbox alerts",
    });
    expect(builds.openPullRequest).not.toHaveBeenCalled();
    expect(await item(task.id)).toMatchObject({
      commit: COMMIT,
      building: true,
      note: `Pushed ${branch}.`,
    });

    await tick();
    expect(builds.push).toHaveBeenCalledOnce();
    expect(builds.openPullRequest).toHaveBeenCalledExactlyOnceWith("/repo", {
      head: branch,
      base: "develop",
      title: "Inbox alerts",
      body: expect.stringContaining("## Intent"),
    });
    const body = builds.openPullRequest.mock.calls[0]?.[1].body ?? "";
    expect(body).toContain("## Requirements");
    expect(body).toContain("Built by the Code60 Factory from a spec a person approved.");
    expect(await statusOf(task.id)).toBe("factory-review");
    const done = await item(task.id);
    expect(done).toMatchObject({ pull: 12, repository: "acme/widgets", commit: COMMIT });
    expect(done).not.toHaveProperty("opening");
    expect(done?.sent).toEqual([
      { kind: "push", commit: COMMIT, outcome: "done", at: expect.any(String) },
      { kind: "pull-request", commit: COMMIT, outcome: "done", number: 12, at: expect.any(String) },
    ]);

    // Nothing more is sent for a task that is in review.
    await tick();
    expect(builds.push).toHaveBeenCalledOnce();
    expect(builds.openPullRequest).toHaveBeenCalledOnce();
  });

  it("says so when the push fails, and asks GitHub for nothing", async () => {
    const { builds, tick, item, statusOf, task, branch } = await built();
    builds.push.mockRejectedValueOnce(new Error("Git could not push the branch to origin."));
    await tick();
    await tick();
    expect(await statusOf(task.id)).toBe("factory-attention");
    expect(await item(task.id)).toMatchObject({
      note: `Built on ${branch}, but not pushed. Git could not push the branch to origin.`,
      sent: [{ kind: "push", outcome: "failed" }],
    });
    expect(builds.openPullRequest).not.toHaveBeenCalled();
  });

  it("reports a refused pull request, and an unanswered one as unknown, without asking again", async () => {
    const refused = await built();
    refused.builds.openPullRequest.mockResolvedValueOnce({
      outcome: "failed",
      reason: "GitHub is not connected.",
    });
    await refused.tick();
    await refused.tick();
    expect(await refused.statusOf(refused.task.id)).toBe("factory-attention");
    expect((await refused.item(refused.task.id))?.note).toBe(
      `Pushed ${refused.branch}, but the pull request was not opened. GitHub is not connected.`,
    );

    const silent = await built();
    silent.builds.openPullRequest.mockResolvedValueOnce({ outcome: "unknown", reason: "" });
    await silent.tick();
    await silent.tick();
    await silent.tick();
    expect(silent.builds.openPullRequest).toHaveBeenCalledOnce();
    expect(await silent.statusOf(silent.task.id)).toBe("factory-attention");
    expect(await silent.item(silent.task.id)).toMatchObject({
      note: `GitHub did not answer when Code60 opened the pull request for ${silent.branch}, so there may or may not be one. Look on GitHub.`,
      sent: [{ kind: "push" }, { kind: "pull-request", commit: COMMIT, outcome: "unknown" }],
    });
  });

  it("does not ask twice when Code60 stopped between the request and the answer", async () => {
    const { builds, tick, item, statusOf, task, branch } = await built();
    await tick();
    // The request went out and the application ended before any answer was saved.
    builds.openPullRequest.mockRejectedValueOnce(new Error("stopped"));
    await tick();
    expect((await item(task.id))?.opening).toBe(true);
    await tick();
    expect(builds.openPullRequest).toHaveBeenCalledOnce();
    expect(await statusOf(task.id)).toBe("factory-attention");
    expect(await item(task.id)).toMatchObject({
      note: `Code60 stopped while it opened the pull request for ${branch}, so there may or may not be one. Look on GitHub.`,
      sent: [{ kind: "push" }, { kind: "pull-request", outcome: "unknown" }],
    });
    expect(await item(task.id)).not.toHaveProperty("opening");
  });

  it("sends nothing more once a person stops it between the push and the pull request (SEC-2.3.7)", async () => {
    const moved = await built();
    await moved.tick();
    const card = taskNamed(await moved.plugins.invoke("tasks", "list", identity), "Inbox alerts");
    await moved.plugins.invoke("tasks", "place", {
      ...identity,
      id: card.id,
      revision: card.revision,
      status: "backlog",
      index: 0,
    });
    await moved.tick();
    expect(moved.builds.openPullRequest).not.toHaveBeenCalled();

    const off = await built();
    await off.tick();
    await off.plugins.invoke("factory", "setEnabled", {
      ...identity,
      enabled: false,
      revision: (await off.factory()).revision,
    });
    await off.tick();
    expect(off.builds.openPullRequest).not.toHaveBeenCalled();

    const closed = await built();
    await closed.tick([]);
    expect(closed.builds.push).not.toHaveBeenCalled();
    await closed.tick();
    await closed.tick([]);
    expect(closed.builds.openPullRequest).not.toHaveBeenCalled();
    // What was already sent stays on record.
    expect((await closed.item(closed.task.id))?.sent).toMatchObject([{ kind: "push" }]);
  });
});

describe("Factory review and repair", () => {
  const FIXED = "d".repeat(40);
  const CHANGES: FactoryReview = {
    decision: "changes",
    summary: "The unread count is wrong.",
    findings: [{ file: "inbox.ts", problem: "The count includes read alerts." }],
  };
  /** A task whose pull request is open and waits for its first review. */
  const opened = async (saved?: Partial<FactorySettings>) => {
    const context = await building(saved);
    const task = await context.queue("Inbox alerts");
    await context.tick();
    context.finish("completed");
    await context.tick();
    await context.tick();
    return { ...context, task, branch: `code60/factory-${task.id}` };
  };

  it("has the reviewer read the pushed commit against the spec, and records its approval (SEC-2.3.6)", async () => {
    const { builds, started, tick, item, statusOf, task } = await opened({
      reviewNotes: "Never change the public API.",
    });
    expect(builds.review).not.toHaveBeenCalled();
    expect(await item(task.id)).toMatchObject({ stage: "review", pull: 12 });
    await tick();
    const build = started[0]?.workflowId;
    expect(builds.diff).toHaveBeenCalledExactlyOnceWith(build, build);
    expect(builds.review).toHaveBeenCalledExactlyOnceWith({
      title: "Inbox alerts",
      intent: expect.any(String),
      requirements: expect.any(Array),
      notes: "Never change the public API.",
      diff: "diff --git a/inbox.ts b/inbox.ts",
    });
    expect(await statusOf(task.id)).toBe("factory-review");
    const approved = await item(task.id);
    expect(approved).toMatchObject({
      approvedCommit: COMMIT,
      reviews: 1,
      note: `The reviewer approved commit ${COMMIT.slice(0, 7)}. It does what the spec asks.`,
    });
    expect(approved).toMatchObject({ stage: "merge" });
    // Merging is off unless a person turns it on: the Factory waits, and posts and merges nothing.
    await tick();
    expect(builds.review).toHaveBeenCalledOnce();
    expect(builds.comment).not.toHaveBeenCalled();
    expect(builds.merge).not.toHaveBeenCalled();
    expect((await item(task.id))?.note).toBe(
      `The reviewer approved commit ${COMMIT.slice(0, 7)}. Waiting for a person to merge pull request 12.`,
    );
  });

  it("posts the findings once, repairs on a branch from the last commit, pushes and reviews again", async () => {
    const { builds, started, tick, item, statusOf, finish, task, branch } = await opened({
      checkCommand: "npm test",
    });
    builds.review.mockResolvedValueOnce(CHANGES);
    await tick();
    const findings = "The unread count is wrong.\n\n- inbox.ts: The count includes read alerts.";
    expect(builds.comment).toHaveBeenCalledExactlyOnceWith(
      "/repo",
      12,
      `Code60's Factory reviewer read commit ${COMMIT.slice(0, 7)} and asked for changes (review 1).\n\n${findings}`,
    );
    expect(await item(task.id)).toMatchObject({ stage: "repair", reviews: 1, findings });
    expect(await item(task.id)).not.toHaveProperty("approvedCommit");
    expect(started).toHaveLength(1);

    await tick();
    expect(started).toHaveLength(2);
    const repair = started[1];
    expect(repair).toMatchObject({
      taskId: task.id,
      repository: "/repo",
      baseBranch: branch,
      branch: `code60/factory-${repair?.workflowId}`,
      name: "Inbox alerts: repair 1",
    });
    expect(repair?.tasks).toEqual([
      {
        name: "Fix what the review found",
        instructions: expect.stringContaining(findings),
        verify: expect.stringContaining("Every problem listed in the task is fixed"),
        checks: ["npm test"],
      },
    ]);
    expect(await item(task.id)).toMatchObject({ repairing: true, workflowId: repair?.workflowId });

    // Nothing happens while the repair runs.
    await tick();
    expect(builds.push).toHaveBeenCalledOnce();
    finish("completed");
    builds.push.mockResolvedValueOnce(FIXED);
    builds.diff.mockResolvedValueOnce({ text: "diff fixed", truncated: false, head: FIXED });
    await tick();
    expect(builds.push).toHaveBeenLastCalledWith({
      repository: "/repo",
      workflowId: repair?.workflowId,
      branch: repair?.branch,
      target: branch,
      message: "Repair after review 1",
    });
    expect(await item(task.id)).toMatchObject({
      stage: "review",
      commit: FIXED,
      headBranch: repair?.branch,
    });
    expect(await item(task.id)).not.toHaveProperty("repairing");

    await tick();
    // The second review compares the repair against where the first build started.
    expect(builds.diff).toHaveBeenLastCalledWith(repair?.workflowId, started[0]?.workflowId);
    expect(await statusOf(task.id)).toBe("factory-review");
    const done = await item(task.id);
    expect(done).toMatchObject({ approvedCommit: FIXED, reviews: 2 });
    expect(done?.sent?.map((entry) => `${entry.kind}:${entry.outcome}`)).toEqual([
      "push:done",
      "pull-request:done",
      "comment:done",
      "push:done",
    ]);
  });

  it("stops at the limit on reviews (SEC-2.3.4)", async () => {
    const { builds, started, tick, item, statusOf, finish, task } = await opened({ maxReviews: 2 });
    builds.review.mockResolvedValue(CHANGES);
    await tick();
    await tick();
    finish("completed");
    builds.push.mockResolvedValueOnce(FIXED);
    builds.diff.mockResolvedValueOnce({ text: "diff", truncated: false, head: FIXED });
    await tick();
    await tick();
    expect(builds.review).toHaveBeenCalledTimes(2);
    expect(builds.comment).toHaveBeenCalledTimes(2);
    expect(await statusOf(task.id)).toBe("factory-attention");
    expect((await item(task.id))?.note).toBe(
      "The reviewer still asked for changes after 2 reviews, which is the limit.",
    );
    await tick();
    expect(started).toHaveLength(2);
  });

  it("never counts a review it could not finish as approval (SEC-2.3.6)", async () => {
    const cases: [string, (builds: Awaited<ReturnType<typeof opened>>["builds"]) => void][] = [
      [
        "The review did not finish. The reviewer's answer could not be read",
        (builds) =>
          builds.review.mockRejectedValueOnce(new Error("The reviewer's answer could not be read")),
      ],
      [
        "The review did not finish. The change is too large for the reviewer to read whole.",
        (builds) => builds.diff.mockResolvedValueOnce({ text: "x", truncated: true, head: COMMIT }),
      ],
      [
        "The review did not finish. The branch changed after it was pushed, so it was not reviewed.",
        (builds) => builds.diff.mockResolvedValueOnce({ text: "x", truncated: false, head: FIXED }),
      ],
      [
        "The review did not finish. Unknown workflow",
        (builds) => builds.diff.mockRejectedValueOnce(new Error("Unknown workflow")),
      ],
    ];
    for (const [note, arrange] of cases) {
      const { builds, tick, item, statusOf, task } = await opened();
      arrange(builds);
      await tick();
      expect(await statusOf(task.id), note).toBe("factory-attention");
      const ended = await item(task.id);
      expect(ended?.note).toBe(note);
      expect(ended).not.toHaveProperty("approvedCommit");
      expect(ended).not.toHaveProperty("stage");
    }
  });

  it("drops a verdict that arrives after a person stopped the Factory (SEC-2.3.7)", async () => {
    const { plugins, builds, tick, item, statusOf, factory, task } = await opened();
    builds.review.mockImplementationOnce(async () => {
      // The person turns the Factory off while the reviewer reads.
      await plugins.invoke("factory", "setEnabled", {
        ...identity,
        enabled: false,
        revision: (await factory()).revision,
      });
      return CHANGES;
    });
    await tick();
    expect(builds.comment).not.toHaveBeenCalled();
    expect(await statusOf(task.id)).toBe("factory-review");
    const stopped = await item(task.id);
    expect(stopped?.note).toBe("Stopped: the Factory was turned off.");
    expect(stopped).not.toHaveProperty("stage");
    expect(stopped).not.toHaveProperty("findings");
  });

  it("stops the repair when a person moves the task out of In review (SEC-2.3.7)", async () => {
    const { plugins, builds, started, tick, item, task } = await opened();
    builds.review.mockResolvedValueOnce(CHANGES);
    await tick();
    await tick();
    const card = taskNamed(await plugins.invoke("tasks", "list", identity), "Inbox alerts");
    await plugins.invoke("tasks", "place", {
      ...identity,
      id: card.id,
      revision: card.revision,
      status: "backlog",
      index: 0,
    });
    await tick();
    expect(builds.cancel).toHaveBeenCalledWith(started[1]?.workflowId);
    expect((await item(task.id))?.note).toBe("Stopped: the task was moved out of In review.");
    await tick();
    expect(builds.push).toHaveBeenCalledOnce();
  });

  it("goes on to the repair whether or not the comment arrived, and never posts it twice", async () => {
    const failed = await opened();
    failed.builds.review.mockResolvedValueOnce(CHANGES);
    failed.builds.comment.mockResolvedValueOnce("failed");
    await failed.tick();
    expect(await failed.item(failed.task.id)).toMatchObject({
      stage: "repair",
      sent: [{ kind: "push" }, { kind: "pull-request" }, { kind: "comment", outcome: "failed" }],
    });

    // Code60 ended between posting and the answer.
    const cut = await opened();
    cut.builds.review.mockResolvedValueOnce(CHANGES);
    cut.builds.comment.mockRejectedValueOnce(new Error("stopped"));
    await cut.tick();
    expect((await cut.item(cut.task.id))?.commenting).toBe(true);
    await cut.tick();
    expect(cut.builds.comment).toHaveBeenCalledOnce();
    expect(cut.builds.review).toHaveBeenCalledOnce();
    const after = await cut.item(cut.task.id);
    expect(after).toMatchObject({ stage: "repair" });
    expect(after?.sent?.at(-1)).toMatchObject({ kind: "comment", outcome: "unknown" });
    expect(after).not.toHaveProperty("commenting");
  });

  it("says why a repair ended badly", async () => {
    const cases: [string, (context: Awaited<ReturnType<typeof opened>>) => void][] = [
      ["The repair failed. Open Workflows to see why.", ({ finish }) => finish("failed")],
      [
        "The repair asked for an answer, and the Factory does not wait for one. It was stopped.",
        ({ finish }) => finish("waiting"),
      ],
      ["The repair took longer than 120 minutes.", ({ wait }) => wait(121)],
      [
        "The repair was not pushed. Git could not push the branch to origin.",
        ({ finish, builds }) => {
          finish("completed");
          builds.push.mockRejectedValueOnce(new Error("Git could not push the branch to origin."));
        },
      ],
      ["The repair changed nothing.", ({ finish }) => finish("completed")],
    ];
    for (const [note, arrange] of cases) {
      const context = await opened();
      context.builds.review.mockResolvedValueOnce(CHANGES);
      await context.tick();
      await context.tick();
      arrange(context);
      await context.tick();
      expect(await context.statusOf(context.task.id), note).toBe("factory-attention");
      expect((await context.item(context.task.id))?.note).toBe(note);
    }
  });

  it("waits for the checkout, and reports a repair that cannot start", async () => {
    const busy = await opened();
    busy.builds.review.mockResolvedValueOnce(CHANGES);
    await busy.tick();
    busy.builds.start.mockResolvedValueOnce("busy");
    await busy.tick();
    expect(await busy.item(busy.task.id)).toMatchObject({
      stage: "repair",
      workflowId: busy.started[0]?.workflowId,
      note: "Waiting to repair: another workflow is using this project's checkout.",
    });
    expect(await busy.item(busy.task.id)).not.toHaveProperty("repairing");
    await busy.tick();
    expect(busy.started).toHaveLength(2);

    const broken = await opened();
    broken.builds.review.mockResolvedValueOnce(CHANGES);
    await broken.tick();
    broken.builds.start.mockRejectedValueOnce(new Error("Connect a verified provider first."));
    await broken.tick();
    expect(await broken.statusOf(broken.task.id)).toBe("factory-attention");
    expect((await broken.item(broken.task.id))?.note).toBe(
      "The repair could not start. Connect a verified provider first.",
    );
    expect((await broken.item(broken.task.id))?.workflowId).toBe(broken.started[0]?.workflowId);
    expect(await broken.item(broken.task.id)).not.toHaveProperty("repairing");
  });

  it("keeps following a repair that runs although its start threw, then pushes and reviews again", async () => {
    const { builds, started, tick, item, statusOf, finish, task, branch } = await opened();
    builds.review.mockResolvedValueOnce(CHANGES);
    await tick();
    // The workflow took the repair, and then saving its record failed.
    builds.start.mockImplementationOnce(async (input) => {
      await builds.start(input);
      throw new Error("The workflow registry is not valid.");
    });
    await tick();
    const repair = started[1];
    expect(repair?.workflowId).not.toBe(started[0]?.workflowId);
    expect(await statusOf(task.id)).toBe("factory-review");
    expect(await item(task.id)).toMatchObject({
      stage: "repair",
      repairing: true,
      workflowId: repair?.workflowId,
      note: "Repair running; its record could not be saved: The workflow registry is not valid.",
    });

    // It stays in review for as long as the repair runs, and no second repair starts.
    await tick();
    expect(await statusOf(task.id)).toBe("factory-review");
    expect(started).toHaveLength(2);
    expect(builds.push).toHaveBeenCalledOnce();

    finish("completed");
    builds.push.mockResolvedValueOnce(FIXED);
    builds.diff.mockResolvedValueOnce({ text: "diff fixed", truncated: false, head: FIXED });
    await tick();
    expect(builds.push).toHaveBeenLastCalledWith({
      repository: "/repo",
      workflowId: repair?.workflowId,
      branch: repair?.branch,
      target: branch,
      message: "Repair after review 1",
    });
    expect(await item(task.id)).toMatchObject({ stage: "review", commit: FIXED });
    expect(await item(task.id)).not.toHaveProperty("repairing");
    await tick();
    expect(builds.review).toHaveBeenCalledTimes(2);
    expect(builds.diff).toHaveBeenLastCalledWith(repair?.workflowId, started[0]?.workflowId);
  });

  it("moves a repair that threw to Needs attention when it is not running or cannot be asked", async () => {
    const cases: [string, (context: Awaited<ReturnType<typeof opened>>) => void][] = [
      [
        "missing",
        ({ builds }) =>
          builds.start.mockRejectedValueOnce(new Error("Connect a verified provider first.")),
      ],
      [
        "failed",
        ({ builds }) =>
          builds.start.mockImplementationOnce(async (input) => {
            await builds.start(input);
            builds.state.mockResolvedValueOnce("failed");
            throw new Error("Connect a verified provider first.");
          }),
      ],
      [
        "unreadable",
        ({ builds }) =>
          builds.start.mockImplementationOnce(async (input) => {
            await builds.start(input);
            builds.state.mockRejectedValueOnce(new Error("Unknown workflow"));
            throw new Error("Connect a verified provider first.");
          }),
      ],
    ];
    for (const [name, arrange] of cases) {
      const context = await opened();
      context.builds.review.mockResolvedValueOnce(CHANGES);
      await context.tick();
      arrange(context);
      await context.tick();
      expect(await context.statusOf(context.task.id), name).toBe("factory-attention");
      const after = await context.item(context.task.id);
      expect(after?.note, name).toBe(
        "The repair could not start. Connect a verified provider first.",
      );
      expect(after?.workflowId, name).toBe(context.started[0]?.workflowId);
      expect(after, name).not.toHaveProperty("repairing");
    }
  });
});

describe("Factory merge and build", () => {
  const MERGED = "e".repeat(40);
  /** A task whose pull request the reviewer approved, with merging on unless a test says so. */
  const approved = async (saved: Partial<FactorySettings> = {}) => {
    const context = await building({ autoMerge: true, ...saved });
    const task = await context.queue("Inbox alerts");
    await context.tick();
    context.finish("completed");
    for (let step = 0; step < 3; step++) await context.tick();
    expect(await context.item(task.id)).toMatchObject({ stage: "merge", approvedCommit: COMMIT });
    const place = async (status: string) => {
      const card = taskNamed(
        await context.plugins.invoke("tasks", "list", identity),
        "Inbox alerts",
      );
      await context.plugins.invoke("tasks", "place", {
        ...identity,
        id: card.id,
        revision: card.revision,
        status,
        index: 0,
      });
    };
    return { ...context, task, place };
  };
  const merge = { kind: "merge", commit: COMMIT, number: 12, at: expect.any(String) };

  it("merges the approved commit once, then follows the merge commit to Done (SEC-4.5.12, SEC-4.5.14)", async () => {
    const { builds, started, github, tick, item, statusOf, task } = await approved({
      mergeMethod: "rebase",
    });
    await tick();
    const build = started[0]?.workflowId;
    expect(builds.paths).toHaveBeenCalledExactlyOnceWith(build, build, COMMIT);
    expect(builds.merge).toHaveBeenCalledExactlyOnceWith("/repo", {
      number: 12,
      head: COMMIT,
      method: "rebase",
      requireChecks: true,
    });
    expect(await statusOf(task.id)).toBe("factory-review");
    const asked = await item(task.id);
    expect(asked).toMatchObject({ mergeAsked: true, note: "Pull request 12 was merged." });
    expect(asked).not.toHaveProperty("merging");
    expect(asked?.sent?.at(-1)).toEqual({ ...merge, outcome: "done" });

    Object.assign(github, { state: "merged", mergeCommit: MERGED });
    builds.checks.mockResolvedValueOnce("pending");
    await tick();
    expect(await statusOf(task.id)).toBe("factory-deploying");
    expect(await item(task.id)).toMatchObject({ stage: "deploy", mergeCommit: MERGED });
    expect(builds.checks).not.toHaveBeenCalled();

    await tick();
    expect(builds.checks).toHaveBeenCalledExactlyOnceWith("/repo", MERGED);
    expect(await statusOf(task.id)).toBe("factory-deploying");
    expect(builds.tidy).not.toHaveBeenCalled();
    await tick();
    expect(await statusOf(task.id)).toBe("done");
    // Only now, with the work merged and its checks passed, are the builds' worktrees removed.
    expect(builds.tidy).toHaveBeenCalledExactlyOnceWith(task.id);
    const done = await item(task.id);
    expect(done?.note).toBe(`Merged as ${MERGED.slice(0, 7)}, and its checks passed.`);
    expect(done).not.toHaveProperty("stage");
    await tick();
    expect(builds.merge).toHaveBeenCalledOnce();
    expect(builds.checks).toHaveBeenCalledTimes(2);
  });

  it("builds the next task while an approved one waits for its merge", async () => {
    const { started, queue, tick, wait, statusOf, task } = await approved({ autoMerge: false });
    const next = await queue("Dark mode");
    wait(20);
    await tick();
    expect(started.at(-1)?.taskId).toBe(next.id);
    expect(await statusOf(task.id)).toBe("factory-review");
  });

  it("follows a merge a person made, also with merging off", async () => {
    const { builds, github, tick, statusOf, task } = await approved({ autoMerge: false });
    await tick();
    expect(builds.merge).not.toHaveBeenCalled();
    expect(builds.paths).not.toHaveBeenCalled();
    Object.assign(github, { state: "merged", mergeCommit: MERGED, head: "f".repeat(40) });
    await tick();
    expect(await statusOf(task.id)).toBe("factory-deploying");
    await tick();
    expect(await statusOf(task.id)).toBe("done");
    expect(builds.merge).not.toHaveBeenCalled();
  });

  it("does not merge a head that moved, a closed pull request or a failed check (SEC-4.5.12)", async () => {
    for (const [change, note] of [
      [
        { head: "f".repeat(40) },
        `Pull request 12 changed after the reviewer approved commit ${COMMIT.slice(0, 7)}, so it was not merged.`,
      ],
      [{ state: "closed" }, "Pull request 12 was closed without a merge."],
      [
        { checks: "failure" },
        "A check failed on the approved commit of pull request 12, so it was not merged.",
      ],
    ] as const) {
      const { builds, github, tick, item, statusOf, task } = await approved();
      Object.assign(github, change);
      await tick();
      expect(builds.merge).not.toHaveBeenCalled();
      expect(await statusOf(task.id)).toBe("factory-attention");
      const stopped = await item(task.id);
      expect(stopped?.note).toBe(note);
      expect(stopped).not.toHaveProperty("stage");
      expect(stopped?.sent?.some((entry) => entry.kind === "merge")).toBe(false);
    }
  });

  it("waits for pending or missing checks, up to the saved limit (SEC-2.3.4)", async () => {
    for (const checks of ["pending", "none"] as const) {
      const { builds, github, tick, wait, item, statusOf, task } = await approved({
        maxMinutes: 30,
      });
      github.checks = checks;
      await tick();
      expect(await statusOf(task.id)).toBe("factory-review");
      expect((await item(task.id))?.note).toBe(
        "Approved. Waiting for the checks of pull request 12.",
      );
      wait(31);
      await tick();
      expect(builds.merge).not.toHaveBeenCalled();
      expect(await statusOf(task.id)).toBe("factory-attention");
      expect((await item(task.id))?.note).toBe(
        "The checks of pull request 12 did not pass within 30 minutes, so it was not merged.",
      );
    }
    // A person may save that a repository has no checks.
    const { builds, github, tick } = await approved({ requireChecks: false });
    github.checks = "none";
    await tick();
    expect(builds.merge).toHaveBeenCalledOnce();
  });

  it("leaves a change to a protected path for a person (SEC-4.5.13)", async () => {
    for (const [path, saved] of [
      [".github/workflows/ci.yml", ""],
      ["docs/CODEOWNERS", ""],
      ["security.md", ""],
      ["CONSTITUTION.md", ""],
      ["db/migrations/0007.sql", "*.lock, db/migrations"],
    ] as const) {
      const { builds, github, tick, item, statusOf, task } = await approved({
        protectedPaths: saved,
      });
      builds.paths.mockResolvedValue(["inbox.ts", path]);
      await tick();
      await tick();
      expect(builds.merge).not.toHaveBeenCalled();
      expect(await statusOf(task.id)).toBe("factory-review");
      expect((await item(task.id))?.note).toBe(
        `Pull request 12 changes a protected path (${path}). Only a person may merge it.`,
      );
      // The person merges it; the Factory follows the build.
      Object.assign(github, { state: "merged", mergeCommit: MERGED });
      await tick();
      expect(await statusOf(task.id)).toBe("factory-deploying");
    }
    const { builds, tick, item, statusOf, task } = await approved();
    builds.paths.mockRejectedValueOnce(new Error("Unknown workflow"));
    await tick();
    expect(builds.merge).not.toHaveBeenCalled();
    expect(await statusOf(task.id)).toBe("factory-attention");
    expect((await item(task.id))?.note).toContain("could not list what pull request 12 changes");
  });

  it("asks again after a refusal that sent nothing, and waits while GitHub cannot be read", async () => {
    const { builds, tick, item, statusOf, task } = await approved();
    builds.pull.mockRejectedValueOnce(new Error("GitHub rate limit reached."));
    await tick();
    expect((await item(task.id))?.note).toBe(
      "Waiting: GitHub could not be read. GitHub rate limit reached.",
    );
    builds.merge.mockResolvedValueOnce({
      outcome: "refused",
      reason: "Not every check on the approved commit has passed.",
    });
    await tick();
    const refused = await item(task.id);
    expect(refused?.note).toBe(
      "Not merged yet. Not every check on the approved commit has passed.",
    );
    expect(refused).not.toHaveProperty("merging");
    expect(refused).not.toHaveProperty("mergeAsked");
    await tick();
    expect(builds.merge).toHaveBeenCalledTimes(2);
    expect(await statusOf(task.id)).toBe("factory-review");
  });

  it("reports a refused merge and an unanswered one, and never asks twice (SEC-2.3.8)", async () => {
    for (const [outcome, note] of [
      [
        "failed",
        "Pull request 12 was not merged. GitHub refused the merge. Branch protection may need a person.",
      ],
      [
        "unknown",
        "GitHub did not answer when Code60 merged pull request 12, so it may or may not be merged. Look on GitHub.",
      ],
    ] as const) {
      const { builds, tick, item, statusOf, task } = await approved();
      builds.merge.mockResolvedValueOnce({ outcome, reason: "GitHub refused the merge." });
      await tick();
      expect(await statusOf(task.id)).toBe("factory-attention");
      const stopped = await item(task.id);
      expect(stopped?.note).toBe(note);
      expect(stopped?.sent?.at(-1)).toEqual({ ...merge, outcome });
      await tick();
      expect(builds.merge).toHaveBeenCalledOnce();
    }
  });

  it("does not ask twice when Code60 stopped between the merge and the answer", async () => {
    const { builds, tick, item, statusOf, task } = await approved();
    // The answer never arrives: Code60 stops here and starts again.
    builds.merge.mockImplementationOnce(() => Promise.reject(new Error("Code60 is closing")));
    await tick();
    expect(await item(task.id)).toMatchObject({ merging: true });
    await tick();
    expect(builds.merge).toHaveBeenCalledOnce();
    expect(await statusOf(task.id)).toBe("factory-attention");
    const stopped = await item(task.id);
    expect(stopped?.note).toBe(
      "Code60 stopped while it merged pull request 12, so it may or may not be merged. Look on GitHub.",
    );
    expect(stopped?.sent?.at(-1)).toEqual({ ...merge, outcome: "unknown" });
  });

  it("waits in the merge queue, and reports a pull request the queue dropped", async () => {
    const { builds, github, tick, wait, item, statusOf, task } = await approved();
    builds.merge.mockResolvedValueOnce({ outcome: "queued" });
    await tick();
    expect((await item(task.id))?.note).toBe("Pull request 12 was added to the merge queue.");
    // GitHub may not show the entry at once.
    await tick();
    expect(await statusOf(task.id)).toBe("factory-review");
    github.inQueue = true;
    wait(10);
    await tick();
    expect((await item(task.id))?.note).toBe("Pull request 12 is in the merge queue.");
    github.inQueue = false;
    await tick();
    expect(builds.merge).toHaveBeenCalledOnce();
    expect(await statusOf(task.id)).toBe("factory-attention");
    expect((await item(task.id))?.note).toBe(
      "Pull request 12 left the merge queue without a merge. Look on GitHub.",
    );
  });

  it("sends nothing once a person stops it before the merge (SEC-2.3.7)", async () => {
    const moved = await approved();
    await moved.place("backlog");
    await moved.tick();
    expect(moved.builds.pull).not.toHaveBeenCalled();
    expect(moved.builds.merge).not.toHaveBeenCalled();
    const stopped = await moved.item(moved.task.id);
    expect(stopped?.note).toBe("Stopped: the task was moved out of In review.");
    expect(stopped).not.toHaveProperty("stage");

    const off = await approved();
    await off.plugins.invoke("factory", "setEnabled", {
      ...identity,
      enabled: false,
      revision: (await off.factory()).revision,
    });
    await off.tick();
    expect(off.builds.merge).not.toHaveBeenCalled();
    expect(await off.item(off.task.id)).not.toHaveProperty("stage");
  });

  describe("after the merge (SEC-4.5.14)", () => {
    const merged = async (saved: Partial<FactorySettings> = {}) => {
      const context = await approved(saved);
      await context.tick();
      Object.assign(context.github, { state: "merged", mergeCommit: MERGED });
      await context.tick();
      expect(await context.statusOf(context.task.id)).toBe("factory-deploying");
      for (const send of ["push", "comment", "openPullRequest", "merge", "start"] as const)
        context.builds[send].mockClear();
      return context;
    };
    const nothingSent = (builds: Awaited<ReturnType<typeof merged>>["builds"]) => {
      for (const send of ["push", "comment", "openPullRequest", "merge", "start"] as const)
        expect(builds[send]).not.toHaveBeenCalled();
    };

    it("moves a failed build to Needs attention and sends no change", async () => {
      const { builds, tick, item, statusOf, task } = await merged();
      builds.checks.mockResolvedValueOnce("failure");
      await tick();
      expect(await statusOf(task.id)).toBe("factory-attention");
      expect((await item(task.id))?.note).toBe(
        `A check failed on the merge commit ${MERGED.slice(0, 7)}. The Factory reverted nothing: this needs a person.`,
      );
      await tick();
      nothingSent(builds);
      expect(builds.checks).toHaveBeenCalledOnce();
    });

    it("waits for the checks up to the limit, also while GitHub cannot be read", async () => {
      const { builds, tick, wait, item, statusOf, task } = await merged({ maxMinutes: 30 });
      builds.checks.mockRejectedValueOnce(new Error("offline")).mockResolvedValue("none");
      await tick();
      await tick();
      expect(await statusOf(task.id)).toBe("factory-deploying");
      wait(31);
      await tick();
      expect(await statusOf(task.id)).toBe("factory-attention");
      expect((await item(task.id))?.note).toBe(
        `The checks of the merge commit ${MERGED.slice(0, 7)} did not finish within 30 minutes.`,
      );
      nothingSent(builds);
    });

    it("calls a commit with no checks built when a person saved that none are needed", async () => {
      const { builds, github, tick, wait, item, statusOf, task } = await approved({
        requireChecks: false,
      });
      await tick();
      Object.assign(github, { state: "merged", mergeCommit: MERGED });
      await tick();
      builds.checks.mockResolvedValue("none");
      await tick();
      expect(await statusOf(task.id)).toBe("factory-deploying");
      wait(6);
      await tick();
      expect(await statusOf(task.id)).toBe("done");
      expect((await item(task.id))?.note).toBe(
        `Merged as ${MERGED.slice(0, 7)}. No check ran on it.`,
      );
    });

    it("stops following when a person moves the task out of Deploying (SEC-2.3.7)", async () => {
      const { builds, tick, item, place, task } = await merged();
      await place("backlog");
      await tick();
      expect(builds.checks).not.toHaveBeenCalled();
      const stopped = await item(task.id);
      expect(stopped?.note).toBe("Stopped: the task was moved out of Deploying.");
      expect(stopped).not.toHaveProperty("stage");
    });
  });
});

describe("Factory settings", () => {
  it("saves what a person allows at the revision they read", async () => {
    const { plugins, factory, turnOn } = host();
    const saved = await plugins.invoke("factory", "saveSettings", {
      ...identity,
      settings: { ...settings, baseBranch: "develop", autoApprove: true },
      revision: 0,
    });
    // Saving settings does not turn the Factory on.
    expect(saved).toMatchObject({ enabled: false, revision: 1 });
    expect(saved.settings).toEqual({ ...settings, baseBranch: "develop", autoApprove: true });
    await expect(
      plugins.invoke("factory", "saveSettings", { ...identity, settings, revision: 0 }),
    ).rejects.toThrow("The Factory changed. Reload and try again.");
    // The switch keeps the settings.
    expect((await turnOn()).settings.baseBranch).toBe("develop");
    expect((await factory()).revision).toBe(2);
  });
});
