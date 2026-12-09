import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  FACTORY_COLUMN_IDS,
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
  const ports: PluginHostPorts = {
    project: () => "/repo",
    assertDatabase: () => undefined,
    write: (_epoch, operation) => operation(),
    storage: () => store,
    confirm: async () => true,
    now: () => new Date(Date.UTC(2026, 11, 9, 0, 0, clock++)).toISOString(),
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
  return { plugins, store, changed, tool, approve, board, factory, turnOn, addTask, statusOf };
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

describe("Factory", () => {
  it("is off for a project until a person turns it on (SEC-2.3.1)", async () => {
    const { factory, board, turnOn } = host();
    expect(await factory()).toEqual({ enabled: false, revision: 0, items: [] });
    expect((await board()).locked).toBeUndefined();

    const on = await turnOn();
    expect(on).toEqual({ enabled: true, revision: 1, items: [] });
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
    expect((await factory()).items).toEqual([{ taskId: task.id, specId }]);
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
