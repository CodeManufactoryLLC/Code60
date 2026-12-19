import { describe, expect, it, vi } from "vitest";
import type { ProjectTask, ProjectTaskBoard } from "../../../bridge/index.js";
import { emptyTaskDraft, queuedTasks } from "./project-tasks-model.js";
import { ProjectTasksSession, projectTasksApi } from "./project-tasks-session.js";

const uuid = (n: number) => `01900000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const projectTask = (overrides: Partial<ProjectTask> = {}): ProjectTask => ({
  id: uuid(1),
  specId: uuid(101),
  name: "Write docs",
  status: "ready",
  tags: [],
  position: 0,
  revision: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...overrides,
});
const identity = { projectId: uuid(90), databaseEpoch: 2 };
const boardOf = (tasks: ProjectTask[]): ProjectTaskBoard => ({ tasks });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const api = () => ({
  projectTasks: vi.fn(async () => boardOf([projectTask()])),
  saveProjectTask: vi.fn(async () => boardOf([projectTask({ name: "Saved" })])),
  moveProjectTask: vi.fn(async () => boardOf([projectTask({ status: "done", revision: 2 })])),
  reorderProjectTask: vi.fn(async () => boardOf([])),
  deleteProjectTask: vi.fn(async (): Promise<ProjectTaskBoard | null> => boardOf([])),
});

/** A queue of A, B, C and one Ready task. */
const board = () =>
  boardOf([
    projectTask({ id: uuid(1), name: "A", status: "factory-queued", position: 0 }),
    projectTask({ id: uuid(2), name: "B", status: "factory-queued", position: 1 }),
    projectTask({ id: uuid(3), name: "C", status: "factory-queued", position: 2 }),
    projectTask({ id: uuid(4), name: "R", position: 0 }),
  ]);
const queue = (tasks: readonly ProjectTask[]) => queuedTasks(tasks).map((task) => task.name);

describe("project task session", () => {
  it("loads, saves, moves and deletes for the shown project", async () => {
    const client = api();
    const publish = vi.fn();
    const session = new ProjectTasksSession(client, publish);
    await session.load(identity);
    expect(session.loaded).toBe(true);
    expect(session.tasks).toHaveLength(1);
    const draft = { ...emptyTaskDraft(), name: "New", description: "Why" };
    const reply = {
      tasks: [projectTask({ name: "Saved" })],
      creation: { id: draft.creationId, taskId: uuid(1) },
    };
    client.saveProjectTask.mockResolvedValueOnce(reply);
    expect(await session.save(identity, draft)).toEqual(reply);
    // A save names no status: the backend puts a new task in Spec with a new spec.
    expect(client.saveProjectTask).toHaveBeenCalledWith({
      ...identity,
      name: "New",
      creationId: draft.creationId,
      description: "Why",
      tags: [],
    });
    expect(session.tasks[0]?.name).toBe("Saved");
    // A move sends the live task's revision.
    session.tasks = [projectTask({ revision: 4 })];
    expect(await session.move(identity, projectTask(), "done")).toBe(true);
    expect(client.moveProjectTask).toHaveBeenCalledWith({
      ...identity,
      id: uuid(1),
      revision: 4,
      to: "done",
    });
    expect(session.tasks[0]?.status).toBe("done");
    // A task no longer in the list is sent as given.
    session.tasks = [];
    await session.move(identity, projectTask({ id: uuid(7), revision: 9 }), "ready");
    expect(client.moveProjectTask).toHaveBeenLastCalledWith({
      ...identity,
      id: uuid(7),
      revision: 9,
      to: "ready",
    });
    const task = projectTask();
    client.deleteProjectTask.mockResolvedValueOnce(null);
    expect(await session.remove(identity, task)).toBe(false);
    expect(session.tasks).toHaveLength(1);
    expect(await session.remove(identity, task)).toBe(true);
    expect(session.tasks).toEqual([]);
    expect(session.busy).toBe(false);
    expect(publish).toHaveBeenCalled();
  });

  it("keeps a lost save reply actionable across a board refresh until retry", async () => {
    const client = api();
    const session = new ProjectTasksSession(client, () => {});
    await session.load(identity);
    const draft = {
      ...emptyTaskDraft(),
      name: "Docs",
      context: [{ kind: "file" as const, path: "guide.md" }],
    };
    client.saveProjectTask.mockRejectedValueOnce(new Error("Connection lost"));
    expect(await session.save(identity, draft)).toBe(false);
    await session.load(identity);
    expect(session.error).toBe("Could not save the spec. Connection lost.");
    const reply = {
      tasks: [projectTask()],
      creation: { id: draft.creationId, taskId: uuid(1) },
    };
    client.saveProjectTask.mockResolvedValueOnce(reply);
    expect(await session.save(identity, draft)).toEqual(reply);
    expect(session.error).toBe("");
    expect(session.tasks).toHaveLength(1);
  });

  it("reports a failed move and keeps the list", async () => {
    const client = api();
    const session = new ProjectTasksSession(client, () => {});
    await session.load(identity);
    const before = session.tasks;
    client.moveProjectTask.mockRejectedValueOnce(
      new Error("Only the Factory moves tasks into Building."),
    );
    expect(await session.move(identity, projectTask(), "done")).toBe(false);
    expect(session.tasks).toBe(before);
    expect(session.error).toBe(
      "Could not move the spec. Only the Factory moves tasks into Building.",
    );
  });

  it("sends no reorder that would leave the task where it is, or that isn't in the queue", async () => {
    const client = api();
    client.projectTasks.mockResolvedValueOnce(board());
    const session = new ProjectTasksSession(client, () => {});
    await session.load(identity);
    const [, b, , ready] = session.tasks as [ProjectTask, ProjectTask, ProjectTask, ProjectTask];
    expect(await session.reorder(identity, b, 1)).toBe(false);
    expect(await session.reorder({ ...identity, databaseEpoch: 3 }, b, 0)).toBe(false);
    expect(await session.reorder(identity, ready, 0)).toBe(false);
    expect(client.reorderProjectTask).not.toHaveBeenCalled();
    expect(session.announcement).toBe("");
    expect(queue(session.tasks)).toEqual(["A", "B", "C"]);
  });

  it("shows a reorder at once, keeps the saved order and announces the position", async () => {
    const client = api();
    client.projectTasks.mockResolvedValueOnce(board());
    const session = new ProjectTasksSession(client, () => {});
    await session.load(identity);
    const saved = deferred<ProjectTaskBoard>();
    client.reorderProjectTask.mockReturnValueOnce(saved.promise);
    const c = session.tasks[2] as ProjectTask;
    const placing = session.reorder(identity, c, 0);
    expect(queue(session.tasks)).toEqual(["C", "A", "B"]);
    expect(session.busy).toBe(true);
    // A second reorder while the first is saving is refused.
    expect(await session.reorder(identity, c, 2)).toBe(false);
    saved.resolve(
      boardOf([
        projectTask({ id: uuid(3), name: "C", status: "factory-queued", position: 0, revision: 2 }),
        projectTask({ id: uuid(1), name: "A", status: "factory-queued", position: 1 }),
        projectTask({ id: uuid(2), name: "B", status: "factory-queued", position: 2 }),
      ]),
    );
    expect(await placing).toBe(true);
    expect(client.reorderProjectTask).toHaveBeenCalledWith({
      ...identity,
      id: uuid(3),
      revision: 1,
      index: 0,
    });
    expect(session.busy).toBe(false);
    expect(session.announcement).toBe("Moved C to position 1 of 3 in Queued.");
    expect(client.reorderProjectTask).toHaveBeenCalledTimes(1);
  });

  it("announces nothing when the saved queue no longer holds the task", async () => {
    const client = api();
    client.projectTasks.mockResolvedValueOnce(board());
    const session = new ProjectTasksSession(client, () => {});
    await session.load(identity);
    client.reorderProjectTask.mockResolvedValueOnce(boardOf([]));
    expect(await session.reorder(identity, session.tasks[2] as ProjectTask, 0)).toBe(true);
    expect(session.announcement).toBe("");
  });

  it("restores the previous order and reports a failed or stale reorder", async () => {
    const client = api();
    client.projectTasks.mockResolvedValueOnce(board());
    const session = new ProjectTasksSession(client, () => {});
    await session.load(identity);
    const before = session.tasks;
    client.reorderProjectTask.mockRejectedValueOnce(
      new Error("This spec changed. Reload and try again."),
    );
    expect(await session.reorder(identity, before[0] as ProjectTask, 1)).toBe(false);
    expect(session.tasks).toEqual(before);
    expect(queue(session.tasks)).toEqual(["A", "B", "C"]);
    expect(session.error).toBe("Could not move the spec. This spec changed. Reload and try again.");
    expect(session.announcement).toBe("");
    client.projectTasks.mockRejectedValueOnce(new Error(""));
    await session.load(identity);
    expect(session.error).toBe("Could not load tasks. Try again.");
    client.saveProjectTask.mockRejectedValueOnce(new Error("disk is full"));
    expect(await session.save(identity, emptyTaskDraft())).toBe(false);
    expect(session.error).toBe("Could not save the spec. Disk is full.");
  });

  it("drops results for a project that is no longer shown and ignores writes while busy", async () => {
    const client = api();
    const session = new ProjectTasksSession(client, () => {});
    const pending = deferred<ProjectTaskBoard>();
    client.projectTasks.mockReturnValueOnce(pending.promise);
    const loading = session.load(identity);
    session.show({ projectId: uuid(91), databaseEpoch: 2 });
    expect(session.shows({ projectId: uuid(91), databaseEpoch: 2 })).toBe(true);
    pending.resolve({ tasks: [projectTask({ name: "Stale" })] });
    await loading;
    expect(session.tasks).toEqual([]);
    expect(session.loaded).toBe(false);
    // Writes for a project other than the shown one are refused without a request.
    expect(await session.save(identity, emptyTaskDraft())).toBe(false);
    expect(client.saveProjectTask).not.toHaveBeenCalled();
    const other = { projectId: uuid(91), databaseEpoch: 2 };
    const slow = deferred<ProjectTaskBoard>();
    client.saveProjectTask.mockReturnValueOnce(slow.promise);
    const saving = session.save(other, emptyTaskDraft());
    expect(session.busy).toBe(true);
    expect(await session.save(other, emptyTaskDraft())).toBe(false);
    session.dispose();
    slow.resolve(boardOf([projectTask()]));
    expect(await saving).toBe(false);
    session.show(undefined);
    expect(session.tasks).toEqual([]);
  });

  it("ignores a failure that arrives after the project changed", async () => {
    const client = api();
    const session = new ProjectTasksSession(client, () => {});
    await session.load(identity);
    const failing = deferred<ProjectTaskBoard>();
    client.projectTasks.mockReturnValueOnce(failing.promise);
    const loading = session.load(identity);
    session.show(undefined);
    failing.reject(new Error("late"));
    await loading;
    expect(session.error).toBe("");
    const move = deferred<ProjectTaskBoard>();
    await session.load(identity);
    client.moveProjectTask.mockReturnValueOnce(move.promise);
    const moving = session.move(identity, projectTask(), "done");
    session.show(undefined);
    move.reject(new Error("late"));
    expect(await moving).toBe(false);
    expect(session.error).toBe("");
  });

  it("runs another plugin's action on a task and reads the list again", async () => {
    const fake = api();
    const session = new ProjectTasksSession(fake, () => undefined);
    await session.load(identity);
    fake.projectTasks.mockResolvedValue(
      boardOf([projectTask({ status: "factory-queued", revision: 2 })]),
    );
    const action = vi.fn(async () => boardOf([]));
    expect(
      await session.act(identity, "Could not add the spec to the Factory queue.", action),
    ).toBe(true);
    expect(action).toHaveBeenCalledOnce();
    expect(session.tasks[0]?.status).toBe("factory-queued");

    action.mockRejectedValue(new Error("Approve every step of the spec first."));
    expect(
      await session.act(identity, "Could not add the spec to the Factory queue.", action),
    ).toBe(false);
    expect(session.error).toBe(
      "Could not add the spec to the Factory queue. Approve every step of the spec first.",
    );
  });
});

describe("Make spec on a GitHub issue", () => {
  const issue = { number: 42, title: "Fix login" };
  const linked = projectTask({ id: uuid(7), name: "Fix login", issue: { number: 42 } });

  it("reads the issue's body, creates a spec linked to the issue and resolves its task", async () => {
    const client = api();
    client.saveProjectTask.mockResolvedValue(boardOf([projectTask(), linked]));
    const session = new ProjectTasksSession(client, vi.fn());
    await session.load(identity);
    const body = deferred<string>();
    const making = session.makeSpec(identity, issue, () => body.promise);
    // Busy while the body is read, so a second click sends nothing.
    expect(session.busy).toBe(true);
    expect(await session.makeSpec(identity, issue)).toBeUndefined();
    body.resolve("  The login page loops.  ");
    expect(await making).toEqual(linked);
    expect(session.busy).toBe(false);
    expect(client.saveProjectTask).toHaveBeenCalledTimes(1);
    expect(client.saveProjectTask).toHaveBeenCalledWith({
      ...identity,
      name: "Fix login",
      description: "The login page loops.",
      tags: [],
      issue: { number: 42 },
    });
  });

  it("uses the title alone when the body cannot be read or no reader is given", async () => {
    const client = api();
    client.saveProjectTask.mockResolvedValue(boardOf([linked]));
    const session = new ProjectTasksSession(client, vi.fn());
    await session.load(identity);
    expect(
      await session.makeSpec(identity, issue, async () => {
        throw new Error("Open this project before using it");
      }),
    ).toEqual(linked);
    expect(await session.makeSpec(identity, issue)).toEqual(linked);
    for (const [request] of client.saveProjectTask.mock.calls as unknown as [unknown][])
      expect(request).toMatchObject({ description: "", issue: { number: 42 } });
    expect(session.error).toBe("");
  });

  it("reports a refused save and creates nothing for a project no longer shown", async () => {
    const client = api();
    client.saveProjectTask.mockRejectedValueOnce(new Error("Issue #42 already has a spec"));
    const session = new ProjectTasksSession(client, vi.fn());
    await session.load(identity);
    expect(await session.makeSpec(identity, issue)).toBeUndefined();
    expect(session.error).toBe("Could not create the spec. Issue #42 already has a spec.");

    const body = deferred<string>();
    const making = session.makeSpec(identity, issue, () => body.promise);
    session.show({ ...identity, projectId: uuid(91) });
    body.resolve("Late");
    expect(await making).toBeUndefined();
    expect(client.saveProjectTask).toHaveBeenCalledTimes(1);
    expect(session.busy).toBe(false);
  });
});

describe("adopting a list read with every project's tasks", () => {
  it("shows the list at once, and keeps a pending write's list", async () => {
    const client = api();
    const session = new ProjectTasksSession(client, vi.fn());
    session.adopt(identity, board());
    expect(session.loaded).toBe(true);
    expect(queue(session.tasks)).toEqual(["A", "B", "C"]);
    expect(client.projectTasks).not.toHaveBeenCalled();
    // A write in flight keeps its list; the next read with every project's tasks replaces it.
    let finish = (_board: ProjectTaskBoard) => {};
    client.saveProjectTask.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const draft = { ...emptyTaskDraft(), name: "Saved" };
    const saving = session.save(identity, draft);
    session.adopt(identity, boardOf([]));
    expect(session.tasks).toHaveLength(4);
    const reply = {
      tasks: [projectTask({ name: "Saved" })],
      creation: { id: draft.creationId, taskId: uuid(1) },
    };
    finish(reply);
    expect(await saving).toEqual(reply);
    session.adopt(identity, boardOf([projectTask({ name: "Read again" })]));
    expect(session.tasks.map((task) => task.name)).toEqual(["Read again"]);
  });
});

describe("projectTasksApi", () => {
  it("sends each task request through plugin-call and keeps one adapter per client", async () => {
    const pluginCall = vi.fn(async (_plugin: string, _method: string, _input: unknown) =>
      boardOf([]),
    );
    const client = { pluginCall } as unknown as Parameters<typeof projectTasksApi>[0];
    const api = projectTasksApi(client);
    expect(projectTasksApi(client)).toBe(api);
    const id = identity.projectId;
    await api.projectTasks(identity);
    await api.saveProjectTask({ ...identity, name: "A" });
    await api.moveProjectTask({ ...identity, id, revision: 1, to: "done" });
    await api.reorderProjectTask({ ...identity, id, revision: 1, index: 0 });
    await api.deleteProjectTask({ ...identity, id });
    expect(pluginCall.mock.calls.map(([plugin, method]) => `${plugin}.${method}`)).toEqual([
      "tasks.list",
      "tasks.save",
      "tasks.move",
      "tasks.reorder",
      "tasks.delete",
    ]);
    // The adapter offers task methods only; statuses are fixed.
    expect(Object.keys(api).sort()).toEqual([
      "deleteProjectTask",
      "moveProjectTask",
      "projectTasks",
      "reorderProjectTask",
      "saveProjectTask",
    ]);
  });
});
