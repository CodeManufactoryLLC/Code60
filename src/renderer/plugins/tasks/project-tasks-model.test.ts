import { describe, expect, it } from "vitest";
import type { OpenProject, ProjectTask } from "../../../bridge/index.js";
import {
  adjacentStatus,
  CARD_CONTROL_SELECTOR,
  cardClickOpens,
  detailsTask,
  dropIndex,
  droppedTask,
  emptyTaskDraft,
  keyboardPlace,
  optimisticPlace,
  parseTaskView,
  placeAnnouncement,
  placeholderSlot,
  projectLabel,
  readTaskView,
  reorderTarget,
  samePlace,
  selectedTaskProject,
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

  it("groups tasks into ordered columns", () => {
    const tasks = [
      projectTask({ id: uuid(1), position: 1 }),
      projectTask({ id: uuid(2), position: 0 }),
      projectTask({ id: uuid(3), status: "done", position: 4 }),
    ];
    const columns = tasksByStatus(tasks);
    expect(columns.backlog.map((task) => task.id)).toEqual([uuid(2), uuid(1)]);
    expect(columns.ready).toEqual([]);
    expect(columns.done).toHaveLength(1);
  });

  it("places tasks optimistically at an exact index and renumbers both columns", () => {
    const tasks = [
      projectTask({ id: uuid(1), name: "A", position: 0 }),
      projectTask({ id: uuid(2), name: "B", position: 3 }),
      projectTask({ id: uuid(3), name: "C", position: 7 }),
      projectTask({ id: uuid(4), name: "D", status: "done", position: 0 }),
    ];
    const order = (list: ProjectTask[], status: ProjectTask["status"]) =>
      tasksByStatus(list)[status].map((task) => `${task.name}${task.position}`);
    expect(order(optimisticPlace(tasks, uuid(3), "backlog", 0), "backlog")).toEqual([
      "C0",
      "A1",
      "B2",
    ]);
    expect(order(optimisticPlace(tasks, uuid(1), "backlog", 1), "backlog")).toEqual([
      "B0",
      "A1",
      "C2",
    ]);
    const across = optimisticPlace(tasks, uuid(2), "done", 1);
    expect(order(across, "backlog")).toEqual(["A0", "C1"]);
    expect(order(across, "done")).toEqual(["D0", "B1"]);
    // Past the end lands at the end; untouched tasks keep their objects; unknown ids change nothing.
    expect(order(optimisticPlace(tasks, uuid(1), "ready", 9), "ready")).toEqual(["A0"]);
    expect(optimisticPlace(tasks, uuid(2), "done", 0)[3]).toEqual({ ...tasks[3], position: 1 });
    expect(optimisticPlace(tasks, uuid(1), "done", 0)[2]).not.toBe(tasks[2]);
    expect(optimisticPlace(tasks, uuid(1), "backlog", 0)[0]).toBe(tasks[0]);
    expect(optimisticPlace(tasks, uuid(9), "done", 0)).toEqual(tasks);
  });

  it("finds reorder targets and leaves the edges disabled", () => {
    const column = [1, 2, 3].map((n) => projectTask({ id: uuid(n), position: n - 1 }));
    const [first, middle, last] = column as [ProjectTask, ProjectTask, ProjectTask];
    expect(reorderTarget(column, middle, "up")).toBe(0);
    expect(reorderTarget(column, middle, "down")).toBe(2);
    expect(reorderTarget(column, middle, "top")).toBe(0);
    expect(reorderTarget(column, middle, "bottom")).toBe(2);
    expect(reorderTarget(column, first, "up")).toBeUndefined();
    expect(reorderTarget(column, first, "top")).toBeUndefined();
    expect(reorderTarget(column, last, "down")).toBeUndefined();
    expect(reorderTarget(column, last, "bottom")).toBeUndefined();
    expect(reorderTarget(column, projectTask({ id: uuid(9) }), "up")).toBeUndefined();
    expect(samePlace(column, middle, "backlog", 1)).toBe(true);
    expect(samePlace(column, last, "backlog", 99)).toBe(true);
    expect(samePlace(column, middle, "backlog", 0)).toBe(false);
    expect(samePlace(column, middle, "done", 1)).toBe(false);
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

  it("groups Edit, reorders on the board, moves to each other status, then Delete", () => {
    const column = [1, 2].map((n) =>
      projectTask({ id: uuid(n), status: "ready", position: n - 1 }),
    );
    const [first] = column as [ProjectTask];
    const labels = (groups: { label: string; disabled?: boolean }[][]) =>
      groups.map((group) =>
        group.map((item) => (item.disabled ? `${item.label} (disabled)` : item.label)),
      );
    expect(labels(taskMenuItems(first, column))).toEqual([
      ["Edit"],
      ["Move up (disabled)", "Move down", "Move to top (disabled)", "Move to bottom"],
      ["Move to Backlog", "Move to In-Progress", "Move to Done"],
      ["Delete"],
    ]);
    // The list has no reorder group.
    expect(labels(taskMenuItems(first))).toEqual([
      ["Edit"],
      ["Move to Backlog", "Move to In-Progress", "Move to Done"],
      ["Delete"],
    ]);
    expect(adjacentStatus("backlog", -1)).toBeUndefined();
    expect(adjacentStatus("backlog", 1)).toBe("ready");
    expect(adjacentStatus("done", 1)).toBeUndefined();
    expect(statusOrder("in-progress")).toBe(2);
    expect(placeAnnouncement({ name: "Docs" }, 1, 5, "ready")).toBe(
      "Moved Docs to position 2 of 5 in Ready.",
    );
  });

  it("looks up the task the details panel shows", () => {
    const tasks = [projectTask(), projectTask({ id: uuid(2), name: "Other" })];
    expect(detailsTask(tasks, uuid(2))?.name).toBe("Other");
    expect(detailsTask(tasks, uuid(3))).toBeUndefined();
    expect(detailsTask(tasks, undefined)).toBeUndefined();
  });
});

describe("project task board input", () => {
  it("maps Alt+Up and Alt+Down to reorders and Alt+Left and Alt+Right to column tops", () => {
    const column = [1, 2].map((n) =>
      projectTask({ id: uuid(n), status: "ready", position: n - 1 }),
    );
    const [first, last] = column as [ProjectTask, ProjectTask];
    const key = (task: ProjectTask, name: string, altKey = true) =>
      keyboardPlace(column, task, { altKey, key: name });
    expect(key(last, "ArrowUp")).toEqual({ status: "ready", index: 0 });
    expect(key(first, "ArrowDown")).toEqual({ status: "ready", index: 1 });
    expect(key(first, "ArrowUp")).toBeUndefined();
    expect(key(last, "ArrowDown")).toBeUndefined();
    expect(key(last, "ArrowLeft")).toEqual({ status: "backlog", index: 0 });
    expect(key(first, "ArrowRight")).toEqual({ status: "in-progress", index: 0 });
    const done = projectTask({ status: "done" });
    expect(keyboardPlace([done], done, { altKey: true, key: "ArrowRight" })).toBeUndefined();
    expect(key(first, "ArrowLeft", false)).toBeUndefined();
    expect(key(first, "Enter")).toBeUndefined();
  });

  it("finds the drop index from card middles, without the dragged card", () => {
    const cards = [
      { id: uuid(1), top: 0, height: 40 },
      { id: uuid(2), top: 50, height: 40 },
      { id: uuid(3), top: 100, height: 40 },
    ];
    expect(dropIndex(cards, -5)).toBe(0);
    expect(dropIndex(cards, 25)).toBe(1);
    expect(dropIndex(cards, 75)).toBe(2);
    expect(dropIndex(cards, 500)).toBe(3);
    expect(dropIndex(cards, 75, uuid(1))).toBe(1);
    expect(dropIndex(cards, 500, uuid(2))).toBe(2);
    expect(dropIndex([], 10)).toBe(0);
  });

  it("previews a drop at its index in any column, but not where the card already is", () => {
    const column = [1, 2, 3].map((n) => projectTask({ id: uuid(n), position: n - 1 }));
    const [first, middle] = column as [ProjectTask, ProjectTask];
    const at = (status: ProjectTask["status"], index: number) => ({ status, index });
    // Another column's card: the slot is the index.
    const other = projectTask({ id: uuid(9), status: "done" });
    expect(placeholderSlot(column, "backlog", at("backlog", 1), other)).toBe(1);
    expect(placeholderSlot(column, "backlog", at("backlog", 9), other)).toBe(3);
    expect(placeholderSlot(column, "backlog", at("backlog", 0), undefined)).toBe(0);
    expect(placeholderSlot(column, "ready", at("backlog", 0), other)).toBeUndefined();
    expect(placeholderSlot(column, "backlog", undefined, other)).toBeUndefined();
    // Its own column: indexes skip the dragged card, which stays rendered.
    expect(placeholderSlot(column, "backlog", at("backlog", 0), middle)).toBe(0);
    expect(placeholderSlot(column, "backlog", at("backlog", 2), middle)).toBe(3);
    expect(placeholderSlot(column, "backlog", at("backlog", 1), middle)).toBeUndefined();
    expect(placeholderSlot(column, "backlog", at("backlog", 0), first)).toBeUndefined();
    expect(placeholderSlot(column, "backlog", at("backlog", 1), first)).toBe(2);
  });

  it("opens details only for a completed click on the card itself", () => {
    expect(cardClickOpens({ dragged: false, inCard: true, fromControl: false })).toBe(true);
    expect(cardClickOpens({ dragged: true, inCard: true, fromControl: false })).toBe(false);
    expect(cardClickOpens({ dragged: false, inCard: false, fromControl: false })).toBe(false);
    expect(cardClickOpens({ dragged: false, inCard: true, fromControl: true })).toBe(false);
    for (const control of ["button", "[role^='menu']"])
      expect(CARD_CONTROL_SELECTOR).toContain(control);
  });

  it("accepts only drops of tasks still on the board", () => {
    const tasks = [projectTask()];
    expect(droppedTask(tasks, uuid(1))).toBe(tasks[0]);
    expect(droppedTask(tasks, uuid(2))).toBeUndefined();
    expect(droppedTask(tasks, "")).toBeUndefined();
  });

  it("runs each menu action after closing the menu", () => {
    const calls: string[] = [];
    const column = [1, 2].map((n) => projectTask({ id: uuid(n), position: n - 1 }));
    const [task] = column as [ProjectTask];
    const actions = taskActions(
      task,
      false,
      {
        close: () => calls.push("close"),
        edit: (entry) => calls.push(`edit ${entry.name}`),
        place: (_entry, status, index) => calls.push(`place ${status} ${index}`),
        remove: () => calls.push("remove"),
      },
      column,
    );
    for (const action of actions.flat()) action.run();
    expect(calls).toEqual([
      "close",
      "edit Write docs",
      "close",
      "close",
      "place backlog 1",
      "close",
      "close",
      "place backlog 1",
      "close",
      "place ready 0",
      "close",
      "place in-progress 0",
      "close",
      "place done 0",
      "close",
      "remove",
    ]);
    const flat = actions.flat();
    expect(flat.at(-1)).toMatchObject({ label: "Delete", danger: true });
    expect(flat[0]).not.toHaveProperty("danger");
    expect(flat[0]).not.toHaveProperty("places");
    expect(flat.filter((action) => action.places)).toHaveLength(7);
    expect(flat.filter((action) => action.disabled).map((action) => action.label)).toEqual([
      "Move up",
      "Move to top",
    ]);
    const busy = taskActions(task, true, { close() {}, edit() {}, place() {}, remove() {} });
    expect(busy.flat().every((action) => action.disabled)).toBe(true);
  });
});
