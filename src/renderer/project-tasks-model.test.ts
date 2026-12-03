import { describe, expect, it, vi } from "vitest";
import type { OpenProject, ProjectTask } from "../bridge/index.js";
import {
  adjacentStatus,
  droppedTask,
  emptyTaskDraft,
  keyboardMoveStatus,
  moveAnnouncement,
  optimisticMove,
  parseTaskView,
  projectLabel,
  readTaskView,
  selectedTaskProject,
  showsDropPlaceholder,
  statusOrder,
  TASK_VIEW_STORAGE_KEY,
  taskActions,
  taskDraft,
  taskDraftProblems,
  taskIdentity,
  taskMenuItems,
  taskProjects,
  taskSaveRequest,
  tasksByStatus,
  writeTaskView,
} from "./project-tasks-model.js";
import { ProjectTasksSession } from "./project-tasks-session.js";

const uuid = (n: number) => `01900000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const projectTask = (overrides: Partial<ProjectTask> = {}): ProjectTask => ({
  id: uuid(1),
  name: "Write docs",
  description: "",
  status: "backlog",
  position: 0,
  revision: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...overrides,
});
const open = (id: string, path: string, active = false): OpenProject => ({
  id,
  path,
  active,
  chatIds: [],
  workerIds: [],
});
const identity = { projectId: uuid(90), databaseEpoch: 2 };

describe("project task model", () => {
  it("labels projects by folder name on any host", () => {
    expect(projectLabel("/Users/me/code/app/")).toBe("app");
    expect(projectLabel("C:\\work\\api")).toBe("api");
    expect(projectLabel("/")).toBe("/");
  });

  it("lists open projects first, then recent ones that are not open", () => {
    const projects = taskProjects(
      [open(uuid(1), "/a"), open(uuid(2), "/b", true)],
      [
        { path: "/c", openedAt: "2026-12-03T00:00:00.000Z" },
        { path: "/a", openedAt: "2026-12-02T00:00:00.000Z" },
        { path: "/c", openedAt: "2026-12-01T00:00:00.000Z" },
      ],
    );
    expect(projects).toEqual([
      { key: `open:${uuid(1)}`, path: "/a", projectId: uuid(1), active: false },
      { key: `open:${uuid(2)}`, path: "/b", projectId: uuid(2), active: true },
      { key: "recent:/c", path: "/c", active: false },
    ]);
  });

  it("selects the chosen project, then the active one, then the first", () => {
    const projects = taskProjects(
      [open(uuid(1), "/a"), open(uuid(2), "/b", true)],
      [{ path: "/c", openedAt: "2026-12-03T00:00:00.000Z" }],
    );
    expect(selectedTaskProject(projects, `open:${uuid(1)}`)?.path).toBe("/a");
    expect(selectedTaskProject(projects, "recent:/c")?.path).toBe("/c");
    expect(selectedTaskProject(projects, "recent:/gone")?.path).toBe("/b");
    const recentOnly = taskProjects([], [{ path: "/c", openedAt: "2026-12-03T00:00:00.000Z" }]);
    expect(selectedTaskProject(recentOnly, undefined)?.path).toBe("/c");
    expect(selectedTaskProject([], undefined)).toBeUndefined();
    expect(taskIdentity(projects[0], 4)).toEqual({ projectId: uuid(1), databaseEpoch: 4 });
    expect(taskIdentity(projects[2], 4)).toEqual({ projectPath: "/c", databaseEpoch: 4 });
    expect(taskIdentity(projects[0], undefined)).toBeUndefined();
    expect(taskIdentity(undefined, 4)).toBeUndefined();
  });

  it("groups tasks into ordered columns and appends optimistic moves", () => {
    const tasks = [
      projectTask({ id: uuid(1), position: 1 }),
      projectTask({ id: uuid(2), position: 0 }),
      projectTask({ id: uuid(3), status: "done", position: 4 }),
    ];
    const columns = tasksByStatus(tasks);
    expect(columns.backlog.map((task) => task.id)).toEqual([uuid(2), uuid(1)]);
    expect(columns.ready).toEqual([]);
    expect(columns.done).toHaveLength(1);
    const moved = optimisticMove(tasks, uuid(1), "done");
    expect(moved.find((task) => task.id === uuid(1))).toMatchObject({
      status: "done",
      position: 5,
    });
    expect(
      optimisticMove(tasks, uuid(2), "ready").find((task) => task.id === uuid(2))?.position,
    ).toBe(0);
    expect(optimisticMove(tasks, uuid(1), "backlog")).toEqual(tasks);
  });

  it("validates drafts and builds create and edit requests", () => {
    expect(emptyTaskDraft()).toEqual({ name: "", description: "", status: "backlog" });
    expect(emptyTaskDraft("ready").status).toBe("ready");
    expect(taskDraftProblems(emptyTaskDraft())).toEqual({ name: "Enter a single-line name" });
    expect(
      taskDraftProblems({ name: "Ok", description: "x".repeat(10_001), status: "done" }),
    ).toEqual({
      description: "Use at most 10,000 characters",
    });
    const task = projectTask({ revision: 3, description: "Body" });
    expect(taskDraft(task)).toEqual({ name: "Write docs", description: "Body", status: "backlog" });
    expect(taskSaveRequest(taskDraft(task), identity)).toEqual({
      ...identity,
      name: "Write docs",
      description: "Body",
      status: "backlog",
    });
    expect(taskSaveRequest(taskDraft(task), identity, task)).toMatchObject({
      id: task.id,
      revision: 3,
    });
  });

  it("remembers the view choice and tolerates unavailable storage", () => {
    expect(parseTaskView("list")).toBe("list");
    expect(parseTaskView("grid")).toBe("board");
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    };
    expect(readTaskView(storage)).toBe("board");
    writeTaskView(storage, "list");
    expect(values.get(TASK_VIEW_STORAGE_KEY)).toBe("list");
    expect(readTaskView(storage)).toBe("list");
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readTaskView(broken)).toBe("board");
    expect(() => writeTaskView(broken, "list")).not.toThrow();
    expect(readTaskView(undefined)).toBe("board");
  });

  it("offers Edit, a move to each other status, then Delete", () => {
    expect(taskMenuItems(projectTask({ status: "ready" })).map((item) => item.label)).toEqual([
      "Edit",
      "Move to Backlog",
      "Move to In-Progress",
      "Move to Done",
      "Delete",
    ]);
    expect(adjacentStatus("backlog", -1)).toBeUndefined();
    expect(adjacentStatus("backlog", 1)).toBe("ready");
    expect(adjacentStatus("done", 1)).toBeUndefined();
    expect(statusOrder("in-progress")).toBe(2);
    expect(moveAnnouncement({ name: "Docs" }, "in-progress")).toBe("Moved Docs to In-Progress.");
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe("project task session", () => {
  const api = () => ({
    projectTasks: vi.fn(async () => [projectTask()]),
    saveProjectTask: vi.fn(async () => [projectTask({ name: "Saved" })]),
    moveProjectTask: vi.fn(async () => [projectTask({ status: "done", revision: 2 })]),
    deleteProjectTask: vi.fn(async (): Promise<ProjectTask[] | null> => []),
  });

  it("loads, saves, moves and deletes for the shown project", async () => {
    const client = api();
    const publish = vi.fn();
    const session = new ProjectTasksSession(client, publish);
    await session.load(identity);
    expect(session.loaded).toBe(true);
    expect(session.tasks).toHaveLength(1);
    expect(await session.save(identity, emptyTaskDraft())).toBe(true);
    expect(session.tasks[0]?.name).toBe("Saved");
    const task = projectTask();
    expect(await session.move(identity, task, "backlog")).toBe(false);
    expect(await session.move(identity, task, "done")).toBe(true);
    expect(client.moveProjectTask).toHaveBeenCalledWith({
      ...identity,
      id: task.id,
      status: "done",
      revision: 1,
    });
    expect(session.announcement).toBe("Moved Write docs to Done.");
    client.deleteProjectTask.mockResolvedValueOnce(null);
    expect(await session.remove(identity, task)).toBe(false);
    expect(session.tasks).toHaveLength(1);
    expect(await session.remove(identity, task)).toBe(true);
    expect(session.tasks).toEqual([]);
    expect(session.busy).toBe(false);
    expect(publish).toHaveBeenCalled();
  });

  it("restores a failed move and reports backend errors", async () => {
    const client = api();
    const session = new ProjectTasksSession(client, () => {});
    await session.load(identity);
    client.moveProjectTask.mockRejectedValueOnce(
      new Error("This task changed. Reload and try again."),
    );
    expect(await session.move(identity, projectTask(), "ready")).toBe(false);
    expect(session.tasks[0]?.status).toBe("backlog");
    expect(session.error).toBe("Could not move task. This task changed. Reload and try again.");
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
    const pending = deferred<ProjectTask[]>();
    client.projectTasks.mockReturnValueOnce(pending.promise);
    const loading = session.load(identity);
    session.show({ projectId: uuid(91), databaseEpoch: 2 });
    pending.resolve([projectTask({ name: "Stale" })]);
    await loading;
    expect(session.tasks).toEqual([]);
    expect(session.loaded).toBe(false);
    // Writes for a project other than the shown one are refused without a request.
    expect(await session.save(identity, emptyTaskDraft())).toBe(false);
    expect(client.saveProjectTask).not.toHaveBeenCalled();
    const other = { projectId: uuid(91), databaseEpoch: 2 };
    const slow = deferred<ProjectTask[]>();
    client.saveProjectTask.mockReturnValueOnce(slow.promise);
    const saving = session.save(other, emptyTaskDraft());
    expect(session.busy).toBe(true);
    expect(await session.save(other, emptyTaskDraft())).toBe(false);
    session.dispose();
    slow.resolve([projectTask()]);
    expect(await saving).toBe(false);
    session.show(undefined);
    expect(session.tasks).toEqual([]);
  });

  it("ignores a failure that arrives after the project changed", async () => {
    const client = api();
    const session = new ProjectTasksSession(client, () => {});
    await session.load(identity);
    const failing = deferred<ProjectTask[]>();
    client.projectTasks.mockReturnValueOnce(failing.promise);
    const loading = session.load(identity);
    session.show(undefined);
    failing.reject(new Error("late"));
    await loading;
    expect(session.error).toBe("");
    const move = deferred<ProjectTask[]>();
    await session.load(identity);
    client.moveProjectTask.mockReturnValueOnce(move.promise);
    const moving = session.move(identity, projectTask(), "done");
    session.show(undefined);
    move.reject(new Error("late"));
    expect(await moving).toBe(false);
    expect(session.error).toBe("");
  });
});

describe("project task board input", () => {
  it("maps Alt+Arrow keys to neighbouring columns only", () => {
    expect(keyboardMoveStatus("ready", { altKey: true, key: "ArrowLeft" })).toBe("backlog");
    expect(keyboardMoveStatus("ready", { altKey: true, key: "ArrowRight" })).toBe("in-progress");
    expect(keyboardMoveStatus("done", { altKey: true, key: "ArrowRight" })).toBeUndefined();
    expect(keyboardMoveStatus("ready", { altKey: false, key: "ArrowLeft" })).toBeUndefined();
    expect(keyboardMoveStatus("ready", { altKey: true, key: "Enter" })).toBeUndefined();
  });

  it("accepts only drops of tasks still on the board", () => {
    const tasks = [projectTask()];
    expect(droppedTask(tasks, uuid(1))).toBe(tasks[0]);
    expect(droppedTask(tasks, uuid(2))).toBeUndefined();
    expect(droppedTask(tasks, "")).toBeUndefined();
  });

  it("previews a drop only in a column the dragged card would move into", () => {
    expect(showsDropPlaceholder("done", "done", "ready")).toBe(true);
    expect(showsDropPlaceholder("done", "done", undefined)).toBe(true);
    expect(showsDropPlaceholder("ready", "ready", "ready")).toBe(false);
    expect(showsDropPlaceholder("done", "ready", "backlog")).toBe(false);
    expect(showsDropPlaceholder("done", undefined, "backlog")).toBe(false);
  });

  it("runs each menu action after closing the menu", () => {
    const calls: string[] = [];
    const task = projectTask();
    const actions = taskActions(task, false, {
      close: () => calls.push("close"),
      edit: (entry) => calls.push(`edit ${entry.name}`),
      move: (_entry, status) => calls.push(`move ${status}`),
      remove: () => calls.push("remove"),
    });
    for (const action of actions) action.run();
    expect(calls).toEqual([
      "close",
      "edit Write docs",
      "close",
      "move ready",
      "close",
      "move in-progress",
      "close",
      "move done",
      "close",
      "remove",
    ]);
    expect(actions.at(-1)).toMatchObject({ label: "Delete", danger: true });
    expect(actions[0]).not.toHaveProperty("danger");
    expect(
      taskActions(task, true, { close() {}, edit() {}, move() {}, remove() {} })[0]?.disabled,
    ).toBe(true);
  });
});
