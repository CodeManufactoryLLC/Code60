import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PROJECT_TASK_COLUMNS,
  type ProjectTask,
  type ProjectTaskBoard,
  type ProjectTaskColumn,
} from "../../../bridge/index.js";
import { emptyTaskDraft, tasksByStatus } from "./project-tasks-model.js";
import { ProjectTasksSession, projectTasksApi } from "./project-tasks-session.js";

const uuid = (n: number) => `01900000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const projectTask = (overrides: Partial<ProjectTask> = {}): ProjectTask => ({
  id: uuid(1),
  name: "Write docs",
  description: "",
  status: "backlog",
  tags: [],
  position: 0,
  revision: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...overrides,
});
const identity = { projectId: uuid(90), databaseEpoch: 2 };
const columns = DEFAULT_PROJECT_TASK_COLUMNS;
const boardOf = (
  tasks: ProjectTask[],
  list: readonly ProjectTaskColumn[] = columns,
): ProjectTaskBoard => ({ columns: [...list], tasks });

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
  allProjectTasks: vi.fn(async () => ({ boards: [], omitted: 0 })),
  saveProjectTask: vi.fn(async () => boardOf([projectTask({ name: "Saved" })])),
  placeProjectTask: vi.fn(async () => boardOf([projectTask({ status: "done", revision: 2 })])),
  deleteProjectTask: vi.fn(async (): Promise<ProjectTaskBoard | null> => boardOf([])),
  saveProjectTaskColumn: vi.fn(async () => boardOf([], [...columns, { id: uuid(70), name: "QA" }])),
  placeProjectTaskColumn: vi.fn(async () => boardOf([])),
  deleteProjectTaskColumn: vi.fn(async (): Promise<ProjectTaskBoard | null> => boardOf([])),
});

/** A backlog of A, B, C and one Ready task. */
const board = () =>
  boardOf([
    projectTask({ id: uuid(1), name: "A", position: 0 }),
    projectTask({ id: uuid(2), name: "B", position: 1 }),
    projectTask({ id: uuid(3), name: "C", position: 2 }),
    projectTask({ id: uuid(4), name: "R", status: "ready", position: 0 }),
  ]);
const names = (tasks: readonly ProjectTask[], status: ProjectTask["status"]) =>
  (tasksByStatus(tasks, columns)[status] ?? []).map((task) => task.name);

describe("project task session", () => {
  it("loads, saves, places and deletes for the shown project", async () => {
    const client = api();
    const publish = vi.fn();
    const session = new ProjectTasksSession(client, publish);
    await session.load(identity);
    expect(session.loaded).toBe(true);
    expect(session.tasks).toHaveLength(1);
    expect(await session.save(identity, emptyTaskDraft())).toBe(true);
    expect(session.tasks[0]?.name).toBe("Saved");
    const task = projectTask();
    expect(await session.place(identity, task, "done", 0)).toBe(true);
    expect(client.placeProjectTask).toHaveBeenCalledWith({
      ...identity,
      id: task.id,
      status: "done",
      revision: 1,
      index: 0,
    });
    expect(session.announcement).toBe("Moved Saved to position 1 of 1 in Done.");
    client.deleteProjectTask.mockResolvedValueOnce(null);
    expect(await session.remove(identity, task)).toBe(false);
    expect(session.tasks).toHaveLength(1);
    expect(await session.remove(identity, task)).toBe(true);
    expect(session.tasks).toEqual([]);
    expect(session.busy).toBe(false);
    expect(publish).toHaveBeenCalled();
  });

  it("sends no request when a placement would leave the task where it is", async () => {
    const client = api();
    client.projectTasks.mockResolvedValueOnce(board());
    const session = new ProjectTasksSession(client, () => {});
    await session.load(identity);
    const [, b] = session.tasks as [ProjectTask, ProjectTask];
    expect(await session.place(identity, b, "backlog", 1)).toBe(false);
    expect(await session.place({ ...identity, databaseEpoch: 3 }, b, "done", 0)).toBe(false);
    expect(client.placeProjectTask).not.toHaveBeenCalled();
    expect(session.announcement).toBe("");
    expect(names(session.tasks, "backlog")).toEqual(["A", "B", "C"]);
  });

  it("shows a placement at once, keeps the saved order and announces the position", async () => {
    const client = api();
    client.projectTasks.mockResolvedValueOnce(board());
    const session = new ProjectTasksSession(client, () => {});
    await session.load(identity);
    const saved = deferred<ProjectTaskBoard>();
    client.placeProjectTask.mockReturnValueOnce(saved.promise);
    const c = session.tasks[2] as ProjectTask;
    const placing = session.place(identity, c, "backlog", 0);
    expect(names(session.tasks, "backlog")).toEqual(["C", "A", "B"]);
    expect(session.busy).toBe(true);
    // A second placement while the first is saving is refused.
    expect(await session.place(identity, c, "ready", 0)).toBe(false);
    saved.resolve(
      boardOf([
        projectTask({ id: uuid(3), name: "C", position: 0, revision: 2 }),
        projectTask({ id: uuid(1), name: "A", position: 1 }),
        projectTask({ id: uuid(2), name: "B", position: 2 }),
        projectTask({ id: uuid(4), name: "R", status: "ready", position: 0 }),
      ]),
    );
    expect(await placing).toBe(true);
    expect(session.busy).toBe(false);
    expect(session.announcement).toBe("Moved C to position 1 of 3 in Backlog.");
    expect(client.placeProjectTask).toHaveBeenCalledTimes(1);
  });

  it("restores the previous order and reports a failed or stale placement", async () => {
    const client = api();
    client.projectTasks.mockResolvedValueOnce(board());
    const session = new ProjectTasksSession(client, () => {});
    await session.load(identity);
    const before = session.tasks;
    client.placeProjectTask.mockRejectedValueOnce(
      new Error("This task changed. Reload and try again."),
    );
    expect(await session.place(identity, before[0] as ProjectTask, "ready", 1)).toBe(false);
    expect(session.tasks).toBe(before);
    expect(session.error).toBe("Could not move task. This task changed. Reload and try again.");
    expect(session.announcement).toBe("");
    client.projectTasks.mockRejectedValueOnce(new Error(""));
    await session.load(identity);
    expect(session.error).toBe("Could not load tasks. Try again.");
    client.saveProjectTask.mockRejectedValueOnce(new Error("disk is full"));
    expect(await session.save(identity, emptyTaskDraft())).toBe(false);
    expect(session.error).toBe("Could not save task. Disk is full.");
  });

  it("drops results for a project that is no longer shown and ignores writes while busy", async () => {
    const client = api();
    const session = new ProjectTasksSession(client, () => {});
    const pending = deferred<ProjectTaskBoard>();
    client.projectTasks.mockReturnValueOnce(pending.promise);
    const loading = session.load(identity);
    session.show({ projectId: uuid(91), databaseEpoch: 2 });
    pending.resolve(boardOf([projectTask({ name: "Stale" })], [{ id: "x", name: "X" }]));
    await loading;
    expect(session.tasks).toEqual([]);
    expect(session.columns).toEqual(columns);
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

  it("adds, renames, moves and deletes columns, showing a move at once", async () => {
    const client = api();
    const session = new ProjectTasksSession(client, () => {});
    await session.load(identity);
    expect(await session.saveColumn(identity, "  QA ")).toBe(true);
    expect(client.saveProjectTaskColumn).toHaveBeenLastCalledWith({ ...identity, name: "QA" });
    expect(session.columns.map((column) => column.name)).toContain("QA");
    const qa = session.columns.at(-1) as ProjectTaskColumn;
    await session.saveColumn(identity, "Review", qa);
    expect(client.saveProjectTaskColumn).toHaveBeenLastCalledWith({
      ...identity,
      id: qa.id,
      name: "Review",
    });
    const moved = deferred<ProjectTaskBoard>();
    client.placeProjectTaskColumn.mockReturnValueOnce(moved.promise);
    session.columns = [...columns];
    const done = columns[3] as ProjectTaskColumn;
    const placing = session.placeColumn(identity, done, 0);
    expect(session.columns.map((column) => column.id)).toEqual([
      "done",
      "backlog",
      "ready",
      "in-progress",
    ]);
    moved.resolve(boardOf([], [done, ...columns.slice(0, 3)]));
    expect(await placing).toBe(true);
    expect(session.announcement).toBe("Moved column Done to position 1 of 4.");
    client.placeProjectTaskColumn.mockRejectedValueOnce(new Error("busy"));
    const before = session.columns;
    expect(await session.placeColumn(identity, done, 3)).toBe(false);
    expect(session.columns).toBe(before);
    expect(session.error).toBe("Could not move column. Busy.");
    client.deleteProjectTaskColumn.mockResolvedValueOnce(null);
    expect(await session.removeColumn(identity, done)).toBe(false);
    expect(await session.removeColumn(identity, done)).toBe(true);
    expect(client.deleteProjectTaskColumn).toHaveBeenLastCalledWith({ ...identity, id: "done" });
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
    const place = deferred<ProjectTaskBoard>();
    await session.load(identity);
    client.placeProjectTask.mockReturnValueOnce(place.promise);
    const placing = session.place(identity, projectTask(), "done", 0);
    session.show(undefined);
    place.reject(new Error("late"));
    expect(await placing).toBe(false);
    expect(session.error).toBe("");
  });
});

describe("Factory columns in the session", () => {
  const locked = ["factory-spec", "factory-queued"];
  const factoryColumns = [
    ...columns,
    { id: "factory-spec", name: "Spec" },
    { id: "factory-queued", name: "Queued" },
  ];
  const lockedBoard = (tasks: ProjectTask[]): ProjectTaskBoard => ({
    ...boardOf(tasks, factoryColumns),
    locked,
  });

  it("keeps the locked columns through a failed move and drops them with the project", async () => {
    const fake = api();
    fake.projectTasks.mockResolvedValue(lockedBoard([projectTask()]));
    fake.placeProjectTask.mockRejectedValue(new Error("Only the Factory moves tasks into Queued."));
    const session = new ProjectTasksSession(fake, () => undefined);
    await session.load(identity);
    expect(session.locked).toEqual(locked);
    expect(await session.place(identity, projectTask(), "factory-queued", 0)).toBe(false);
    expect(session.locked).toEqual(locked);
    expect(session.error).toBe("Could not move task. Only the Factory moves tasks into Queued.");
    session.show(undefined);
    expect(session.locked).toEqual([]);
  });

  it("runs another plugin's action on a task and reads the board again", async () => {
    const fake = api();
    const session = new ProjectTasksSession(fake, () => undefined);
    await session.load(identity);
    fake.projectTasks.mockResolvedValue(
      lockedBoard([projectTask({ status: "factory-spec", revision: 2 })]),
    );
    const action = vi.fn(async () => ({ specId: uuid(5) }));
    expect(await session.act(identity, "Could not start the spec.", action)).toBe(true);
    expect(action).toHaveBeenCalledOnce();
    expect(session.tasks[0]?.status).toBe("factory-spec");

    action.mockRejectedValue(new Error("Turn on the Factory for this project first."));
    expect(await session.act(identity, "Could not start the spec.", action)).toBe(false);
    expect(session.error).toBe(
      "Could not start the spec. Turn on the Factory for this project first.",
    );
  });
});

describe("adopting a board read with every project's tasks", () => {
  it("shows the board at once, and keeps a pending write's board", async () => {
    const client = api();
    const session = new ProjectTasksSession(client, vi.fn());
    session.adopt(identity, board());
    expect(session.loaded).toBe(true);
    expect(names(session.tasks, "backlog")).toEqual(["A", "B", "C"]);
    expect(client.projectTasks).not.toHaveBeenCalled();
    // A write in flight keeps its board; the next read with every project's tasks replaces it.
    let finish = (_board: ProjectTaskBoard) => {};
    client.saveProjectTask.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const saving = session.save(identity, emptyTaskDraft());
    session.adopt(identity, boardOf([]));
    expect(session.tasks).toHaveLength(4);
    finish(boardOf([projectTask({ name: "Saved" })]));
    expect(await saving).toBe(true);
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
    const identity = { projectId: "01900000-0000-4000-8000-000000000001", databaseEpoch: 1 };
    await api.projectTasks(identity);
    await api.allProjectTasks({ databaseEpoch: 1 });
    await api.saveProjectTask({ ...identity, name: "A", status: "ready" });
    await api.placeProjectTask({
      ...identity,
      id: identity.projectId,
      status: "done",
      revision: 1,
      index: 0,
    });
    await api.deleteProjectTask({ ...identity, id: identity.projectId });
    await api.saveProjectTaskColumn({ ...identity, name: "QA" });
    await api.placeProjectTaskColumn({ ...identity, id: "done", index: 0 });
    await api.deleteProjectTaskColumn({ ...identity, id: "done" });
    expect(pluginCall.mock.calls.map(([plugin, method]) => `${plugin}.${method}`)).toEqual([
      "tasks.list",
      "tasks.listAll",
      "tasks.save",
      "tasks.place",
      "tasks.delete",
      "tasks.saveColumn",
      "tasks.placeColumn",
      "tasks.deleteColumn",
    ]);
  });
});
