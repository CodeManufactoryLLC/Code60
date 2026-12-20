import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  type FactoryItem,
  PROJECT_TASK_STATUSES,
  type ProjectTaskStatus,
  SPEC_LIMITS,
  type Spec,
} from "../../bridge/index.js";
import { factoryStore } from "./factory/store.js";
import { migratePlugins, PLUGIN_MIGRATIONS, sqliteStore } from "./index.js";
import {
  PAIRING_MIGRATIONS,
  pairTasksAndSpecs,
  settledStatus,
  specApproved,
  TaskSpecPairs,
} from "./pairs.js";
import { newSpec, specStore } from "./specs/store.js";
import { projectTaskStore } from "./tasks/store.js";

const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");

/** An in-memory database with every plugin's tables, or every table but the pairing's. */
function memoryStore(paired = true) {
  const db = new (sqlite().DatabaseSync)(":memory:");
  db.exec("CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const store = sqliteStore(db);
  migratePlugins(
    store,
    paired ? PLUGIN_MIGRATIONS : PLUGIN_MIGRATIONS.filter((entry) => entry !== PAIRING_MIGRATIONS),
  );
  return store;
}

const AT = "2026-12-12T00:00:00.000Z";
const LATER = "2026-12-12T01:00:00.000Z";
const approvedSteps = {
  intent: { status: "approved", approvedAt: AT },
  requirements: { status: "approved", approvedAt: AT },
  design: { status: "approved", approvedAt: AT },
  plan: { status: "approved", approvedAt: AT },
} as const;
const approved = (spec: Spec): Spec => ({ ...spec, steps: approvedSteps });

function pairs(store = memoryStore()) {
  const notices = { tasks: vi.fn(), specs: vi.fn() };
  const stop = vi.fn(async (_project: string, _item: FactoryItem) => undefined);
  const host = new TaskSpecPairs(() => store, notices, stop);
  const tasks = projectTaskStore(store);
  const specs = specStore(store);
  const factory = factoryStore(store);
  const taskOf = (specId: string, project = "/repo") => tasks.projectTaskOfSpec(project, specId);
  /** Saves `spec` as the next revision and tells the pairs, as the Specs host does. */
  const save = (spec: Spec, at = LATER): Spec => {
    const next = { ...spec, revision: spec.revision + 1, updatedAt: at };
    specs.save("/repo", next);
    host.specSaved("/repo", next, at);
    return next;
  };
  const place = (specId: string, status: ProjectTaskStatus) => {
    const task = taskOf(specId);
    if (!task) throw new Error("No task");
    tasks.placeProjectTask("/repo", { id: task.id, revision: task.revision, status, index: 0 }, AT);
  };
  return { store, host, notices, stop, tasks, specs, factory, taskOf, save, place };
}

describe("settledStatus", () => {
  const draft = newSpec("A", "A", AT);
  const done = approved(draft);

  it("moves a task to Ready once every step is approved", () => {
    expect(specApproved(draft)).toBe(false);
    expect(specApproved(done)).toBe(true);
    expect(settledStatus("spec", done)).toBe("ready");
    expect(settledStatus("spec", draft)).toBe("spec");
  });

  it("sends a task back to Spec when its spec is written again before or after the work", () => {
    for (const status of ["ready", "factory-attention", "done"] as const)
      expect(settledStatus(status, draft)).toBe("spec");
    expect(settledStatus("factory-queued", draft)).toBe("factory-queued");
    // Work that started keeps going; the Factory checks the approved revision itself.
    for (const status of [
      "factory-building",
      "factory-review",
      "factory-deploying",
      "running",
    ] as const)
      expect(settledStatus(status, draft)).toBe(status);
    // Approval changes nothing past Spec.
    for (const status of PROJECT_TASK_STATUSES.filter((entry) => entry !== "spec"))
      expect(settledStatus(status, done)).toBe(status);
  });
});

describe("TaskSpecPairs", () => {
  it("creates a task at the top of Spec with a spec of the same name", () => {
    const { host, notices, tasks, specs } = pairs();
    const first = host.create("/repo", { name: "First", intent: "" }, AT);
    const second = host.create(
      "/repo",
      { name: `  ${"N".repeat(SPEC_LIMITS.title + 10)}`, intent: "x".repeat(3_000), tags: ["ui"] },
      AT,
    );
    expect(first.task).toMatchObject({
      name: "First",
      specId: first.spec.id,
      status: "spec",
      tags: [],
      revision: 1,
    });
    // An empty intent takes the name.
    expect(specs.get("/repo", first.spec.id)).toMatchObject({
      title: "First",
      intent: "First",
      steps: { intent: { status: "draft" }, plan: { status: "empty" } },
      revision: 1,
    });
    // The name and intent are cut to a spec's limits.
    expect(second.spec.title).toBe("N".repeat(SPEC_LIMITS.title - 2));
    expect(second.task.name).toBe(second.spec.title);
    expect(second.spec.intent).toHaveLength(SPEC_LIMITS.intent);
    expect(second.task.tags).toEqual(["ui"]);
    expect(tasks.projectTasks("/repo").map((task) => [task.id, task.position])).toEqual([
      [second.task.id, 0],
      [first.task.id, 1],
    ]);
    expect(notices.tasks).toHaveBeenCalledTimes(2);
    expect(notices.specs).toHaveBeenCalledTimes(2);
  });

  it("leaves no task behind when its spec cannot be saved", () => {
    const { store, host, notices, tasks } = pairs();
    for (let n = 0; n < SPEC_LIMITS.specs; n++)
      store.run(
        "INSERT INTO code60_specs (id, project_path, title, content, revision, created_at, updated_at) VALUES (?, '/repo', 'S', '{}', 1, 'a', 'a')",
        randomUUID(),
      );
    expect(() => host.create("/repo", { name: "One too many", intent: "" }, AT)).toThrow(
      `A project can have at most ${SPEC_LIMITS.specs} specs`,
    );
    expect(tasks.projectTasks("/repo")).toEqual([]);
    expect(notices.tasks).not.toHaveBeenCalled();
  });

  it("deletes a task and its spec together from either side, stopping the Factory's work", async () => {
    const { host, notices, stop, tasks, specs, factory } = pairs();
    const a = host.create("/repo", { name: "A", intent: "" }, AT);
    const b = host.create("/repo", { name: "B", intent: "" }, AT);
    const item: FactoryItem = {
      taskId: a.task.id,
      specId: a.spec.id,
      approvedRevision: 1,
      building: true,
      workflowId: randomUUID(),
    };
    factory.saveItem("/repo", item, AT);
    notices.tasks.mockClear();
    notices.specs.mockClear();

    await host.delete("/repo", { taskId: a.task.id });
    expect(stop).toHaveBeenCalledWith("/repo", item);
    expect(factory.itemOfTask("/repo", a.task.id)).toBeUndefined();
    expect(() => specs.get("/repo", a.spec.id)).toThrow("This spec no longer exists");
    expect(notices.tasks).toHaveBeenCalledTimes(1);
    expect(notices.specs).toHaveBeenCalledTimes(1);

    await host.delete("/repo", { specId: b.spec.id });
    expect(tasks.projectTasks("/repo")).toEqual([]);
    expect(specs.list("/repo")).toEqual([]);
    // A task without Factory work stops nothing.
    expect(stop).toHaveBeenCalledTimes(1);

    // A spec whose task is already gone is still removed.
    const lone = newSpec("Lone", "Lone", AT);
    specs.create("/repo", lone);
    await host.delete("/repo", { specId: lone.id });
    expect(specs.list("/repo")).toEqual([]);
  });

  it("keeps a task's name and status in step with its spec", () => {
    const { host, notices, taskOf, save, place, factory } = pairs();
    const { spec } = host.create("/repo", { name: "Alerts", intent: "Alert me." }, AT);
    notices.tasks.mockClear();

    // A save that changes neither the title nor the approval tells nobody.
    let saved = save(spec);
    expect(notices.tasks).not.toHaveBeenCalled();
    expect(taskOf(spec.id)).toMatchObject({ name: "Alerts", status: "spec", revision: 1 });

    saved = save({ ...saved, title: "Inbox alerts" });
    expect(taskOf(spec.id)).toMatchObject({ name: "Inbox alerts", status: "spec", revision: 2 });
    expect(notices.tasks).toHaveBeenCalledTimes(1);

    saved = save(approved(saved));
    expect(taskOf(spec.id)).toMatchObject({ status: "ready", position: 0, revision: 3 });

    // Queued, then written again: the original approval stays with the queue entry.
    const task = taskOf(spec.id);
    if (!task) throw new Error("No task");
    factory.saveItem(
      "/repo",
      { taskId: task.id, specId: spec.id, approvedRevision: saved.revision, attempts: 1 },
      AT,
    );
    place(spec.id, "factory-queued");
    const target = saved.revision;
    saved = save({ ...saved, steps: { ...approvedSteps, requirements: { status: "draft" } } });
    expect(taskOf(spec.id)?.status).toBe("factory-queued");
    expect(factory.itemOfTask("/repo", task.id)).toEqual({
      taskId: task.id,
      specId: spec.id,
      attempts: 1,
      approvedRevision: target,
    });

    // Building keeps going when the spec changes; the Factory checks the revision it builds.
    saved = save(approved(saved));
    place(spec.id, "factory-building");
    save({ ...saved, steps: { ...approvedSteps, design: { status: "draft" } } });
    expect(taskOf(spec.id)?.status).toBe("factory-building");

    // A spec without a task is left alone.
    expect(() => host.specSaved("/repo", newSpec("Lone", "Lone", AT), AT)).not.toThrow();
  });

  it("shows a task as Running when a person runs its plan, from where a run may start", () => {
    const { host, notices, taskOf, save, place } = pairs();
    const { spec } = host.create("/repo", { name: "Run", intent: "" }, AT);
    notices.tasks.mockClear();
    // Its spec waits for approval: nothing to run.
    host.runStarted("/repo", spec, AT);
    expect(taskOf(spec.id)?.status).toBe("spec");
    expect(notices.tasks).not.toHaveBeenCalled();

    const ready = save(approved(spec));
    for (const status of ["ready", "factory-attention", "done"] as const) {
      place(spec.id, status);
      host.runStarted("/repo", ready, AT);
      expect(taskOf(spec.id)).toMatchObject({ status: "running", position: 0 });
    }
    // The Factory owns a queued or building task.
    for (const status of ["factory-queued", "factory-building"] as const) {
      place(spec.id, status);
      host.runStarted("/repo", ready, AT);
      expect(taskOf(spec.id)?.status).toBe(status);
    }
  });

  it("renames the spec when a person renames its task, keeping its revision", () => {
    const { host, notices, tasks, specs, taskOf } = pairs();
    const { task, spec } = host.create("/repo", { name: "Old", intent: "" }, AT);
    tasks.updateProjectTask("/repo", { id: task.id, revision: 1, name: "  New name " }, LATER);
    const renamed = taskOf(spec.id);
    if (!renamed) throw new Error("No task");
    notices.specs.mockClear();
    host.taskRenamed("/repo", renamed, LATER);
    expect(specs.get("/repo", spec.id)).toMatchObject({
      title: "New name",
      revision: 1,
      updatedAt: LATER,
    });
    expect(notices.specs).toHaveBeenCalledTimes(1);
  });
});

describe("pairTasksAndSpecs", () => {
  /** A database from before every task had a spec: no task has a spec, and the Factory linked some. */
  function legacy() {
    const store = memoryStore(false);
    const specs = specStore(store);
    const factory = factoryStore(store);
    const addTask = (
      name: string,
      status: string,
      position: number,
      fields: { project?: string; description?: string; createdAt?: string } = {},
    ) => {
      const id = randomUUID();
      store.run(
        "INSERT INTO code60_project_tasks (id, project_path, name, description, status, tags, position, revision, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, ?, '[\"kept\"]', ?, 1, ?, 'a')",
        id,
        fields.project ?? "/repo",
        name,
        fields.description ?? "",
        status,
        position,
        fields.createdAt ?? "2026-01-01",
      );
      return id;
    };
    const addSpec = (title: string, ready: boolean, extra: Partial<Spec> = {}) => {
      const spec = { ...newSpec(title, title, "2026-01-02T00:00:00.000Z"), ...extra };
      const saved = ready ? approved(spec) : spec;
      specs.create("/repo", saved);
      return saved;
    };
    const linked = addSpec("Linked", true, { revision: 3 });
    const stale = addSpec("Stale", true, { revision: 4 });
    const unapproved = addSpec("Unapproved", false);
    const queued = addTask("Queued", "factory-queued", 0);
    const staleQueued = addTask("Stale queue", "factory-queued", 1);
    const unapprovedQueued = addTask("Unapproved queue", "factory-queued", 2);
    const building = addTask("Building", "factory-building", 0);
    const plain = addTask("Plain", "spec", 4, { description: "Do the plain thing." });
    const elsewhere = addTask("Elsewhere", "done", 0, { project: "/other" });
    factory.saveItem("/repo", { taskId: queued, specId: linked.id, approvedRevision: 3 }, AT);
    factory.saveItem("/repo", { taskId: staleQueued, specId: stale.id, approvedRevision: 2 }, AT);
    factory.saveItem("/repo", { taskId: unapprovedQueued, specId: unapproved.id }, AT);
    // The Factory linked this task to a spec that is gone.
    const goneSpec = randomUUID();
    factory.saveItem("/repo", { taskId: building, specId: goneSpec, building: true }, AT);
    // An item whose task is gone.
    const ghost = randomUUID();
    factory.saveItem("/repo", { taskId: ghost, specId: randomUUID() }, AT);
    // Specs written on the Specs page, which had no task.
    const lonelyDraft = addSpec("Lonely draft", false);
    const lonelyReady = addSpec("Lonely ready", true);
    const lonelyRun = addSpec("Lonely run", true, {
      run: { workflowId: randomUUID(), revision: 1, startedAt: AT },
    });
    return {
      store,
      ids: { queued, staleQueued, unapprovedQueued, building, plain, elsewhere, ghost },
      specs: { linked, stale, unapproved, lonelyDraft, lonelyReady, lonelyRun, goneSpec },
    };
  }

  const snapshot = (store: ReturnType<typeof memoryStore>) => ({
    tasks: store.all(
      "SELECT id, project_path, spec_id, name, description, status, tags, position, revision FROM code60_project_tasks ORDER BY project_path, status, position",
    ),
    specs: store.all("SELECT id, project_path, title, revision FROM code60_specs ORDER BY id"),
    items: store.all(
      "SELECT project_path, task_id, spec_id, approved_revision, build FROM code60_factory_items ORDER BY task_id",
    ),
  });

  it("gives every task one spec and every spec one task, with statuses that follow them", () => {
    const { store, ids, specs } = legacy();
    migratePlugins(store, [PAIRING_MIGRATIONS]);
    const tasks = projectTaskStore(store);
    const saved = specStore(store);
    const factory = factoryStore(store);
    const byId = (id: string, project = "/repo") =>
      tasks.projectTasks(project).find((task) => task.id === id);

    // The Factory's own link is kept when its spec exists.
    expect(byId(ids.queued)).toMatchObject({ specId: specs.linked.id, status: "factory-queued" });
    // A queued task whose approval is out of date, or missing, leaves the queue.
    expect(byId(ids.staleQueued)).toMatchObject({
      specId: specs.stale.id,
      status: "ready",
      revision: 2,
    });
    expect(byId(ids.unapprovedQueued)).toMatchObject({
      specId: specs.unapproved.id,
      status: "spec",
      revision: 2,
    });
    // A task linked to a lost spec gets a new one, and the Factory's item follows it.
    const building = byId(ids.building);
    expect(building?.specId).not.toBe(specs.goneSpec);
    expect(building?.status).toBe("factory-building");
    expect(saved.get("/repo", building?.specId ?? "").title).toBe("Building");
    expect(factory.itemOfTask("/repo", ids.building)).toEqual({
      taskId: ids.building,
      specId: building?.specId,
    });
    // A task without a link gets a spec from its name and description, which it no longer keeps.
    const plain = byId(ids.plain);
    expect(saved.get("/repo", plain?.specId ?? "")).toMatchObject({
      title: "Plain",
      intent: "Do the plain thing.",
      steps: { intent: { status: "draft" } },
      revision: 1,
    });
    expect(plain).toMatchObject({ tags: ["kept"], revision: 1 });
    expect(
      store.get("SELECT description FROM code60_project_tasks WHERE id = ?", ids.plain),
    ).toEqual({ description: "" });
    // Each project keeps its own pairs.
    const elsewhere = byId(ids.elsewhere, "/other");
    expect(saved.get("/other", elsewhere?.specId ?? "").title).toBe("Elsewhere");
    expect(elsewhere?.status).toBe("done");

    // Each spec without a task gets one, in the status its approval and run call for.
    const lonely = (spec: Spec) => tasks.projectTaskOfSpec("/repo", spec.id);
    expect(lonely(specs.lonelyDraft)).toMatchObject({ name: "Lonely draft", status: "spec" });
    expect(lonely(specs.lonelyReady)).toMatchObject({ name: "Lonely ready", status: "ready" });
    expect(lonely(specs.lonelyRun)).toMatchObject({ name: "Lonely run", status: "running" });

    // An item whose task is gone is forgotten.
    expect(factory.itemOfTask("/repo", ids.ghost)).toBeUndefined();

    // One spec per task and one task per spec.
    const all = [...tasks.projectTasks("/repo"), ...tasks.projectTasks("/other")];
    expect(new Set(all.map((task) => task.specId)).size).toBe(all.length);
    expect(saved.list("/repo").length + saved.list("/other").length).toBe(all.length);

    // Positions run from 0 in each status, in their old order.
    for (const status of PROJECT_TASK_STATUSES) {
      const group = tasks
        .projectTasks("/repo")
        .filter((task) => task.status === status)
        .sort((left, right) => left.position - right.position);
      expect(group.map((task) => task.position)).toEqual(group.map((_, index) => index));
    }
    expect(
      tasks
        .projectTasks("/repo")
        .filter((task) => task.status === "spec")
        .sort((left, right) => left.position - right.position)
        .map((task) => task.name),
    ).toEqual(["Lonely draft", "Unapproved queue", "Plain"]);
  });

  it("changes nothing when it runs again", () => {
    const { store } = legacy();
    pairTasksAndSpecs(store);
    const once = snapshot(store);
    pairTasksAndSpecs(store);
    expect(snapshot(store)).toEqual(once);
    // The version key keeps it from running again at all.
    migratePlugins(store, [PAIRING_MIGRATIONS]);
    migratePlugins(store, [PAIRING_MIGRATIONS]);
    expect(snapshot(store)).toEqual(once);
    expect(
      store.get("SELECT value FROM code60_meta WHERE key = 'plugin:task-specs:schema'"),
    ).toEqual({ value: "1" });
  });

  it("names a nameless task after its new spec, so the project's tasks still read back", () => {
    const store = memoryStore(false);
    const id = randomUUID();
    store.run(
      "INSERT INTO code60_project_tasks (id, project_path, name, description, status, tags, position, revision, created_at, updated_at) " +
        "VALUES (?, '/repo', '  ', '', 'spec', '[]', 0, 1, 'a', 'a')",
      id,
    );
    pairTasksAndSpecs(store);
    const [task] = projectTaskStore(store).projectTasks("/repo");
    expect(task).toMatchObject({ id, name: "Untitled task" });
    expect(specStore(store).get("/repo", task?.specId ?? "")).toMatchObject({
      title: "Untitled task",
    });
  });

  it("does nothing to a database that has no tasks or specs", () => {
    const store = memoryStore(false);
    pairTasksAndSpecs(store);
    expect(snapshot(store)).toEqual({ tasks: [], specs: [], items: [] });
  });
});
