import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { type ProjectTaskStatus, parseSaveProjectTask, type Spec } from "../../../bridge/index.js";
import type { FactoryBuildState } from "../factory/builds.js";
import { migratePlugins, PLUGIN_MIGRATIONS, type PluginHostPorts, sqliteStore } from "../index.js";
import { TaskSpecPairs } from "../pairs.js";
import { specStore } from "../specs/store.js";
import { HostProjectTasks } from "./host.js";
import { PROJECT_TASK_STAGE_MOVES, projectTaskStore } from "./store.js";

const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
const AT = "2026-12-12T00:00:00.000Z";
const identity = { projectId: randomUUID(), databaseEpoch: 1 };

function host(overrides: Partial<PluginHostPorts> = {}) {
  const db = new (sqlite().DatabaseSync)(":memory:");
  db.exec("CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const store = sqliteStore(db);
  migratePlugins(store, PLUGIN_MIGRATIONS);
  const changed = vi.fn();
  const confirm = vi.fn(async (_id: string, _message: string) => true);
  const ports: PluginHostPorts = {
    project: () => "/repo",
    knownProjects: () => [{ id: identity.projectId, path: "/repo" }],
    assertDatabase: () => undefined,
    write: (_epoch, operation) => operation(),
    storage: () => store,
    confirm,
    now: () => AT,
    changed,
    readProjectText: () => Promise.reject(new Error("Not used here")),
    ...overrides,
  };
  const notices = { tasks: vi.fn(), specs: vi.fn() };
  const pairs = new TaskSpecPairs(
    () => store,
    notices,
    async () => undefined,
  );
  const release = vi.fn(async (_project: string, _taskId: string, _note: string) => undefined);
  const tasks = new HostProjectTasks(ports, pairs, { release });
  const specs = specStore(store);
  const saved = projectTaskStore(store);
  const create = async (name: string, description = "") => {
    const board = await tasks.save({ ...identity, name, description, tags: [] });
    const task = board.tasks.find((entry) => entry.name === name);
    if (!task) throw new Error("Task was not created");
    return task;
  };
  const current = (id: string) => {
    const task = saved.projectTasks("/repo").find((entry) => entry.id === id);
    if (!task) throw new Error("No task");
    return task;
  };
  /** Puts a task in `status` as the Factory or a run would. */
  const put = (id: string, status: ProjectTaskStatus, index = 0) =>
    saved.placeProjectTask("/repo", { id, revision: current(id).revision, status, index }, AT);
  /** Approves every step of a task's spec, or writes it as `extra` says. */
  const setSpec = (specId: string, extra: Partial<Spec> = {}, ready = true) => {
    const spec = specs.get("/repo", specId);
    specs.save("/repo", {
      ...spec,
      ...(ready
        ? {
            steps: {
              intent: { status: "approved", approvedAt: AT },
              requirements: { status: "approved", approvedAt: AT },
              design: { status: "approved", approvedAt: AT },
              plan: { status: "approved", approvedAt: AT },
            },
          }
        : {}),
      ...extra,
      revision: spec.revision + 1,
    });
  };
  return {
    ports,
    tasks,
    store,
    specs,
    saved,
    changed,
    confirm,
    notices,
    release,
    create,
    current,
    put,
    setSpec,
  };
}

describe("HostProjectTasks", () => {
  it("creates a task with its spec and renames the spec with the task", async () => {
    const { tasks, specs, create, changed, notices } = host();
    const task = await create("Write docs", "Explain the Factory queue.");
    expect(task).toMatchObject({ name: "Write docs", status: "spec", revision: 1 });
    expect(specs.get("/repo", task.specId)).toMatchObject({
      title: "Write docs",
      intent: "Explain the Factory queue.",
    });
    // The pair announces both plugins once; the save does not announce the tasks again.
    expect(changed).not.toHaveBeenCalled();
    expect(notices.tasks).toHaveBeenCalledTimes(1);
    expect(notices.specs).toHaveBeenCalledTimes(1);

    notices.specs.mockClear();
    await tasks.save({
      ...identity,
      id: task.id,
      revision: 1,
      name: "Write docs",
      description: "",
      tags: ["ui"],
    });
    // Tags alone leave the spec as it was.
    expect(notices.specs).not.toHaveBeenCalled();
    const board = await tasks.save({
      ...identity,
      id: task.id,
      revision: 2,
      name: "Write the docs",
      description: "Ignored on an edit",
      tags: ["ui"],
    });
    expect(board.tasks).toMatchObject([{ name: "Write the docs", tags: ["ui"], revision: 3 }]);
    expect(specs.get("/repo", task.specId)).toMatchObject({
      title: "Write the docs",
      intent: "Explain the Factory queue.",
      revision: 1,
    });
    expect(notices.specs).toHaveBeenCalledTimes(1);
    await expect(
      tasks.save({
        ...identity,
        id: task.id,
        revision: 2,
        name: "Late",
        description: "",
        tags: [],
      }),
    ).rejects.toThrow("This spec changed. Reload and try again.");
    await expect(
      tasks.save({
        ...identity,
        id: randomUUID(),
        revision: 1,
        name: "Gone",
        description: "",
        tags: [],
      }),
    ).rejects.toThrow("This spec no longer exists");
  });

  it("marks a task done and moves it back to Ready, or to Spec when its spec waits", async () => {
    const { tasks, create, current, put, setSpec, release } = host();
    const task = await create("Ship");
    const move = (to: "ready" | "done") =>
      tasks.move({ ...identity, id: task.id, revision: current(task.id).revision, to });
    await expect(move("done")).rejects.toThrow("Mark done does not apply to a spec in Draft.");
    await expect(move("ready")).rejects.toThrow("Back to Ready does not apply to a spec in Draft.");
    await expect(tasks.move({ ...identity, id: task.id, revision: 9, to: "done" })).rejects.toThrow(
      "This spec changed. Reload and try again.",
    );

    setSpec(task.specId);
    put(task.id, "ready");
    await expect(move("ready")).rejects.toThrow("Back to Ready does not apply to a spec in Ready.");
    await move("done");
    expect(current(task.id)).toMatchObject({ status: "done", position: 0 });
    await move("ready");
    expect(current(task.id).status).toBe("ready");

    // A spec written again since: Back to Ready lands in Spec, where it waits for approval.
    put(task.id, "done");
    setSpec(
      task.specId,
      {
        steps: {
          intent: { status: "approved", approvedAt: AT },
          requirements: { status: "approved", approvedAt: AT },
          design: { status: "approved", approvedAt: AT },
          plan: { status: "draft" },
        },
      },
      false,
    );
    await move("ready");
    expect(current(task.id).status).toBe("spec");
    // Neither task was the Factory's, so there was nothing to stop.
    expect(release).not.toHaveBeenCalled();
  });

  it("stops the Factory's work when a person moves its task back to Ready", async () => {
    const { tasks, create, current, put, setSpec, release } = host();
    const task = await create("Build me");
    setSpec(task.specId);
    for (const status of [
      "factory-queued",
      "factory-building",
      "factory-review",
      "factory-deploying",
      "factory-attention",
    ] as const) {
      put(task.id, status);
      await tasks.move({
        ...identity,
        id: task.id,
        revision: current(task.id).revision,
        to: "ready",
      });
      expect(current(task.id).status).toBe("ready");
      expect(release).toHaveBeenLastCalledWith(
        "/repo",
        task.id,
        "Stopped: a person moved it back to Ready.",
      );
    }
    expect(release).toHaveBeenCalledTimes(5);
    // A manual run is not the Factory's to stop.
    put(task.id, "running");
    await tasks.move({
      ...identity,
      id: task.id,
      revision: current(task.id).revision,
      to: "ready",
    });
    expect(current(task.id).status).toBe("ready");
    expect(release).toHaveBeenCalledTimes(5);
  });

  it("reorders only the Factory's queue", async () => {
    const { tasks, create, current, put } = host();
    const a = await create("A");
    const b = await create("B");
    const c = await create("C");
    for (const task of [c, b, a]) put(task.id, "factory-queued");
    const queue = () =>
      (["A", "B", "C"] as const)
        .map((name) => [a, b, c].find((task) => task.name === name))
        .map((task) => current(task?.id ?? ""))
        .sort((left, right) => left.position - right.position)
        .map((task) => task.name);
    expect(queue()).toEqual(["A", "B", "C"]);
    const board = await tasks.reorder({
      ...identity,
      id: a.id,
      revision: current(a.id).revision,
      index: 2,
    });
    expect(queue()).toEqual(["B", "C", "A"]);
    expect(board.tasks.find((task) => task.id === a.id)?.position).toBe(2);
    await expect(tasks.reorder({ ...identity, id: a.id, revision: 1, index: 0 })).rejects.toThrow(
      "This spec changed. Reload and try again.",
    );
    put(b.id, "ready");
    await expect(
      tasks.reorder({ ...identity, id: b.id, revision: current(b.id).revision, index: 0 }),
    ).rejects.toThrow("Only queued specs can be reordered.");
  });

  it("keeps when a task entered each stage, not its reorders, the latest moves only", async () => {
    const { saved, store, create, current } = host();
    const task = await create("Inbox alerts");
    const other = await create("Search");
    expect(saved.stageMoves("/repo", task.id)).toEqual([{ status: "spec", at: AT }]);
    const place = (status: ProjectTaskStatus, at: string, index = 0) =>
      saved.placeProjectTask(
        "/repo",
        { id: task.id, revision: current(task.id).revision, status, index },
        at,
      );
    place("ready", "2026-12-12T01:00:00.000Z");
    // A reorder within a stage is not a move.
    place("spec", "2026-12-12T02:00:00.000Z");
    place("spec", "2026-12-12T03:00:00.000Z", 1);
    expect(saved.stageMoves("/repo", task.id)).toEqual([
      { status: "spec", at: AT },
      { status: "ready", at: "2026-12-12T01:00:00.000Z" },
      { status: "spec", at: "2026-12-12T02:00:00.000Z" },
    ]);
    expect(saved.stageMoves("/repo", other.id)).toEqual([{ status: "spec", at: AT }]);
    for (let move = 0; move < PROJECT_TASK_STAGE_MOVES; move++)
      place(
        move % 2 ? "spec" : "ready",
        new Date(Date.UTC(2026, 11, 13, 0, 0, move)).toISOString(),
      );
    const kept = saved.stageMoves("/repo", task.id);
    expect(kept).toHaveLength(PROJECT_TASK_STAGE_MOVES);
    expect(kept.at(-1)?.at).toBe(
      new Date(Date.UTC(2026, 11, 13, 0, 0, PROJECT_TASK_STAGE_MOVES - 1)).toISOString(),
    );
    // Moves an older version left out, or text that cannot be read, read as none.
    store.run("UPDATE code60_project_tasks SET stages = NULL WHERE id = ?", other.id);
    expect(saved.stageMoves("/repo", other.id)).toEqual([]);
    store.run("UPDATE code60_project_tasks SET stages = 'not json' WHERE id = ?", other.id);
    expect(saved.stageMoves("/repo", other.id)).toEqual([]);
    store.run(`UPDATE code60_project_tasks SET stages = '{"a":1}' WHERE id = ?`, other.id);
    expect(saved.stageMoves("/repo", other.id)).toEqual([]);
    store.run(
      `UPDATE code60_project_tasks SET stages = '[["ready"],[1,2]]' WHERE id = ?`,
      other.id,
    );
    expect(saved.stageMoves("/repo", other.id)).toEqual([]);
    expect(saved.stageMoves("/repo", randomUUID())).toEqual([]);
  });

  it("deletes a task and its spec only after confirmation", async () => {
    const { tasks, create, confirm, changed, saved, specs } = host();
    const task = await create("Remove me");
    changed.mockClear();
    confirm.mockResolvedValueOnce(false);
    expect(await tasks.delete({ ...identity, id: task.id })).toBeNull();
    expect(confirm).toHaveBeenCalledWith(
      "delete-project-task",
      'Delete "Remove me" and its spec? This cannot be undone.',
    );
    expect(changed).not.toHaveBeenCalled();
    expect(saved.projectTasks("/repo")).toHaveLength(1);
    expect(await tasks.delete({ ...identity, id: task.id })).toEqual({ tasks: [] });
    expect(specs.list("/repo")).toEqual([]);
    await expect(tasks.delete({ ...identity, id: task.id })).rejects.toThrow(
      "This spec no longer exists",
    );
  });

  it("keeps the GitHub issue a spec was made from, one spec per issue", async () => {
    const { tasks, specs, saved, store } = host();
    const board = await tasks.save({
      ...identity,
      name: "Fix login",
      description: "The login page loops.",
      tags: [],
      issue: { number: 42 },
    });
    const [task] = board.tasks;
    expect(task).toMatchObject({ name: "Fix login", issue: { number: 42 } });
    expect(specs.get("/repo", task?.specId ?? "")).toMatchObject({
      title: "Fix login",
      intent: "The login page loops.",
    });
    expect(store.get("SELECT issue_number FROM code60_project_tasks")).toEqual({
      issue_number: 42,
    });
    expect(saved.projectTasks("/repo")).toEqual([task]);

    // An edit keeps the link, and a task made otherwise has none.
    const edited = await tasks.save({
      ...identity,
      id: task?.id,
      revision: 1,
      name: "Fix the login loop",
      description: "",
      tags: ["auth"],
    });
    expect(edited.tasks[0]).toMatchObject({ name: "Fix the login loop", issue: { number: 42 } });
    const plain = await tasks.save({ ...identity, name: "No issue", description: "", tags: [] });
    expect(plain.tasks.find((entry) => entry.name === "No issue")).not.toHaveProperty("issue");

    await expect(
      tasks.save({ ...identity, name: "Again", description: "", tags: [], issue: { number: 42 } }),
    ).rejects.toThrow("Issue #42 already has a spec");
    expect(saved.projectTasks("/repo")).toHaveLength(2);
    expect(specs.list("/repo")).toHaveLength(2);
  });

  it("links only a new spec to an issue", () => {
    expect(() =>
      parseSaveProjectTask({
        ...identity,
        id: randomUUID(),
        revision: 1,
        name: "Edit",
        issue: { number: 3 },
      }),
    ).toThrow("Only a new spec can be linked to an issue");
    expect(() =>
      parseSaveProjectTask({ ...identity, name: "New", issue: { number: 0 } }),
    ).toThrow();
    expect(parseSaveProjectTask({ ...identity, name: "New", issue: { number: 3 } })).toMatchObject({
      issue: { number: 3 },
    });
  });

  it("lists every known project's tasks and checks the database epoch", async () => {
    const assertDatabase = vi.fn((epoch: number | undefined) => {
      if (epoch !== 1) throw new Error("The database instance changed");
    });
    const { tasks, create } = host({ assertDatabase });
    const task = await create("Listed");
    expect(tasks.list(identity)).toEqual({ tasks: [task] });
    expect(tasks.listAll({ databaseEpoch: 1 })).toEqual({
      boards: [{ projectId: identity.projectId, tasks: [task] }],
      omitted: 0,
    });
    expect(() => tasks.list({ ...identity, databaseEpoch: 2 })).toThrow("instance changed");
  });
});

describe("HostProjectTasks.followRuns", () => {
  async function running(extra: { workflowId?: string } = {}) {
    const fixture = host();
    const task = await fixture.create("Run me");
    fixture.setSpec(
      task.specId,
      extra.workflowId === undefined
        ? {}
        : { run: { workflowId: extra.workflowId, revision: 2, startedAt: AT } },
    );
    fixture.put(task.id, "running");
    fixture.changed.mockClear();
    return { ...fixture, task };
  }

  it("moves a Running task to Done or Needs attention when its workflow ends", async () => {
    const ended: [FactoryBuildState, ProjectTaskStatus][] = [
      ["completed", "done"],
      ["failed", "factory-attention"],
      ["cancelled", "factory-attention"],
      ["missing", "factory-attention"],
      ["running", "running"],
      ["waiting", "running"],
    ];
    for (const [state, status] of ended) {
      const workflowId = randomUUID();
      const { tasks, task, current, changed } = await running({ workflowId });
      const read = vi.fn(async () => state);
      await tasks.followRuns(read, 1);
      expect(read).toHaveBeenCalledWith(workflowId);
      expect(current(task.id).status).toBe(status);
      expect(changed).toHaveBeenCalledTimes(status === "running" ? 0 : 1);
      // Repeating it changes nothing more.
      await tasks.followRuns(read, 1);
      expect(current(task.id).status).toBe(status);
    }
  });

  it("needs attention when the spec saved no workflow, and waits when the state cannot be read", async () => {
    const none = await running();
    await none.tasks.followRuns(async () => "completed", 1);
    expect(none.current(none.task.id).status).toBe("factory-attention");

    const unreadable = await running({ workflowId: randomUUID() });
    await unreadable.tasks.followRuns(async () => {
      throw new Error("Gateway is down");
    }, 1);
    expect(unreadable.current(unreadable.task.id).status).toBe("running");
  });

  it("leaves a task a person moved meanwhile, and does nothing without a database", async () => {
    const workflowId = randomUUID();
    const { tasks, task, current, put } = await running({ workflowId });
    await tasks.followRuns(async () => {
      // The person marks it done while the workflow's state is read.
      put(task.id, "done");
      return "failed";
    }, 1);
    expect(current(task.id).status).toBe("done");

    const gone = await running({ workflowId });
    const offline = new HostProjectTasks(
      {
        ...gone.ports,
        assertDatabase: () => {
          throw new Error("No database is connected");
        },
      },
      new TaskSpecPairs(
        () => gone.store,
        { tasks: vi.fn(), specs: vi.fn() },
        async () => undefined,
      ),
    );
    const read = vi.fn(async () => "completed" as const);
    await offline.followRuns(read, 1);
    expect(read).not.toHaveBeenCalled();
    expect(gone.current(gone.task.id).status).toBe("running");

    // A write refused by a changed database is dropped; the next round tries again.
    const refused = new HostProjectTasks(
      {
        ...gone.ports,
        write: async () => {
          throw new Error("The database instance changed");
        },
      },
      new TaskSpecPairs(
        () => gone.store,
        { tasks: vi.fn(), specs: vi.fn() },
        async () => undefined,
      ),
    );
    await expect(refused.followRuns(read, 1)).resolves.toBeUndefined();
    expect(gone.current(gone.task.id).status).toBe("running");
  });
});
