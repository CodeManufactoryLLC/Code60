import { describe, expect, it } from "vitest";
import { DEFAULT_PROJECT_TASK_COLUMNS, type ProjectTask } from "../../../bridge/index.js";
import {
  addTags,
  adjacentStatus,
  CARD_CONTROL_SELECTOR,
  cardClickOpens,
  columnActions,
  columnName,
  columnNameProblem,
  detailsTask,
  dropIndex,
  droppedTask,
  emptyTaskDraft,
  keyboardPlace,
  optimisticPlace,
  parseTaskView,
  placeAnnouncement,
  placeholderSlot,
  projectTags,
  readTaskView,
  reorderTarget,
  samePlace,
  TASK_VIEW_STORAGE_KEY,
  tagColor,
  taskActions,
  taskDraft,
  taskDraftProblems,
  taskMenuItems,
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
  tags: [],
  position: 0,
  revision: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...overrides,
});
const identity = { projectId: uuid(90), databaseEpoch: 2 };
const columns = DEFAULT_PROJECT_TASK_COLUMNS;
const byStatus = (tasks: readonly ProjectTask[]) => tasksByStatus(tasks, columns);

describe("project task model", () => {
  it("groups tasks into ordered columns", () => {
    const tasks = [
      projectTask({ id: uuid(1), position: 1 }),
      projectTask({ id: uuid(2), position: 0 }),
      projectTask({ id: uuid(3), status: "done", position: 4 }),
    ];
    const grouped = byStatus(tasks);
    expect(Object.keys(grouped)).toEqual(["backlog", "ready", "in-progress", "done"]);
    expect(grouped.backlog?.map((task) => task.id)).toEqual([uuid(2), uuid(1)]);
    expect(grouped.ready).toEqual([]);
    expect(grouped.done).toHaveLength(1);
    // Custom columns, and a task whose column is gone shows in the first column.
    const custom = [
      { id: uuid(70), name: "Todo" },
      { id: "done", name: "Shipped" },
    ];
    const orphan = projectTask({ id: uuid(4), status: "ready", position: 9 });
    const regrouped = tasksByStatus([...tasks, orphan], custom);
    expect(Object.keys(regrouped)).toEqual([uuid(70), "done"]);
    expect(regrouped[uuid(70)]?.map((task) => task.id)).toEqual([uuid(2), uuid(1), uuid(4)]);
    expect(regrouped.done?.map((task) => task.id)).toEqual([uuid(3)]);
    expect(columnName(custom, "done")).toBe("Shipped");
    expect(columnName(custom, "gone")).toBe("gone");
  });

  it("places tasks optimistically at an exact index and renumbers both columns", () => {
    const tasks = [
      projectTask({ id: uuid(1), name: "A", position: 0 }),
      projectTask({ id: uuid(2), name: "B", position: 3 }),
      projectTask({ id: uuid(3), name: "C", position: 7 }),
      projectTask({ id: uuid(4), name: "D", status: "done", position: 0 }),
    ];
    const order = (list: ProjectTask[], status: ProjectTask["status"]) =>
      (byStatus(list)[status] ?? []).map((task) => `${task.name}${task.position}`);
    expect(order(optimisticPlace(tasks, columns, uuid(3), "backlog", 0), "backlog")).toEqual([
      "C0",
      "A1",
      "B2",
    ]);
    expect(order(optimisticPlace(tasks, columns, uuid(1), "backlog", 1), "backlog")).toEqual([
      "B0",
      "A1",
      "C2",
    ]);
    const across = optimisticPlace(tasks, columns, uuid(2), "done", 1);
    expect(order(across, "backlog")).toEqual(["A0", "C1"]);
    expect(order(across, "done")).toEqual(["D0", "B1"]);
    // Past the end lands at the end; untouched tasks keep their objects; unknown ids change nothing.
    expect(order(optimisticPlace(tasks, columns, uuid(1), "ready", 9), "ready")).toEqual(["A0"]);
    expect(optimisticPlace(tasks, columns, uuid(2), "done", 0)[3]).toEqual({
      ...tasks[3],
      position: 1,
    });
    expect(optimisticPlace(tasks, columns, uuid(1), "done", 0)[2]).not.toBe(tasks[2]);
    expect(optimisticPlace(tasks, columns, uuid(1), "backlog", 0)[0]).toBe(tasks[0]);
    expect(optimisticPlace(tasks, columns, uuid(9), "done", 0)).toEqual(tasks);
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
    expect(emptyTaskDraft()).toEqual({ name: "", description: "", status: "backlog", tags: [] });
    expect(emptyTaskDraft("ready").status).toBe("ready");
    expect(taskDraftProblems(emptyTaskDraft())).toEqual({ name: "Enter a single-line name" });
    expect(
      taskDraftProblems({
        name: "Ok",
        description: "x".repeat(10_001),
        status: "done",
        tags: ["a", "A"],
      }),
    ).toEqual({
      description: "Use at most 10,000 characters",
      tags: "Each tag can be added once",
    });
    const task = projectTask({ revision: 3, description: "Body", tags: ["ui"] });
    expect(taskDraft(task)).toEqual({
      name: "Write docs",
      description: "Body",
      status: "backlog",
      tags: ["ui"],
    });
    expect(taskDraft(task).tags).not.toBe(task.tags);
    expect(taskSaveRequest(taskDraft(task), identity)).toEqual({
      ...identity,
      name: "Write docs",
      description: "Body",
      status: "backlog",
      tags: ["ui"],
    });
    expect(taskSaveRequest(taskDraft(task), identity, task)).toMatchObject({
      id: task.id,
      revision: 3,
    });
  });

  it("adds typed tags once each and keeps what can't be added in the field", () => {
    expect(addTags([], " UI , bug,,")).toEqual({ tags: ["UI", "bug"], rest: "" });
    expect(addTags(["UI"], "ui, Docs")).toEqual({ tags: ["UI", "Docs"], rest: "" });
    expect(addTags([], "x".repeat(33))).toEqual({
      tags: [],
      rest: "x".repeat(33),
      problem: "Use at most 32 characters per tag",
    });
    const nine = Array.from({ length: 9 }, (_, n) => `t${n}`);
    expect(addTags(nine, "a, b, c")).toEqual({
      tags: [...nine, "a"],
      rest: "b, c",
      problem: "Use at most 10 tags",
    });
    const tasks = [
      projectTask({ tags: ["ui", "Bug"] }),
      projectTask({ id: uuid(2), tags: ["UI", "api"] }),
    ];
    expect(projectTags(tasks)).toEqual(["api", "Bug", "ui"]);
    expect(tagColor("UI")).toBe(tagColor("ui"));
    const colors = new Set(["alpha", "beta", "gamma", "delta", "omega", "zeta"].map(tagColor));
    expect(colors.size).toBeGreaterThan(1);
    expect(colors.has("red" as never)).toBe(false);
  });

  it("checks column names and builds column actions", () => {
    expect(columnNameProblem("Review", columns)).toBeUndefined();
    expect(columnNameProblem(" ", columns)).toBe("Enter a single-line name");
    expect(columnNameProblem("x".repeat(41), columns)).toBe("Use at most 40 characters");
    expect(columnNameProblem("done", columns)).toBe("Another column has this name");
    expect(columnNameProblem("Done", columns, "done")).toBeUndefined();
    const calls: string[] = [];
    const handlers = {
      rename: (column: { name: string }) => calls.push(`rename ${column.name}`),
      place: (column: { name: string }, index: number) =>
        calls.push(`place ${column.name} ${index}`),
      remove: (column: { name: string }) => calls.push(`remove ${column.name}`),
    };
    const ready = columns[1];
    if (!ready) throw new Error("Missing column");
    const actions = columnActions(ready, columns, false, handlers);
    expect(actions.map((group) => group.map((action) => action.label))).toEqual([
      ["Rename"],
      ["Move left", "Move right"],
      ["Delete"],
    ]);
    for (const action of actions.flat()) action.run();
    expect(calls).toEqual(["rename Ready", "place Ready 0", "place Ready 2", "remove Ready"]);
    const disabled = (column = ready, list = columns, busy = false) =>
      columnActions(column, list, busy, handlers)
        .flat()
        .filter((action) => action.disabled)
        .map((action) => action.label);
    expect(disabled(columns[0])).toEqual(["Move left"]);
    expect(disabled(columns[3])).toEqual(["Move right"]);
    expect(disabled(ready, [ready])).toEqual(["Move left", "Move right", "Delete"]);
    expect(disabled(ready, columns, true)).toHaveLength(4);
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
    expect(labels(taskMenuItems(first, columns, column))).toEqual([
      ["Edit"],
      ["Move up (disabled)", "Move down", "Move to top (disabled)", "Move to bottom"],
      ["Move to Backlog", "Move to In-Progress", "Move to Done"],
      ["Delete"],
    ]);
    // The list has no reorder group.
    expect(labels(taskMenuItems(first, columns))).toEqual([
      ["Edit"],
      ["Move to Backlog", "Move to In-Progress", "Move to Done"],
      ["Delete"],
    ]);
    // Custom column names label the moves.
    expect(
      labels(taskMenuItems(first, [...columns.slice(0, 2), { id: uuid(70), name: "Review" }])),
    ).toEqual([["Edit"], ["Move to Backlog", "Move to Review"], ["Delete"]]);
    expect(adjacentStatus(columns, "backlog", -1)).toBeUndefined();
    expect(adjacentStatus(columns, "backlog", 1)).toBe("ready");
    expect(adjacentStatus(columns, "done", 1)).toBeUndefined();
    expect(adjacentStatus(columns, "gone", 1)).toBeUndefined();
    expect(placeAnnouncement({ name: "Docs" }, 1, 5, "Ready")).toBe(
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
      keyboardPlace(column, task, { altKey, key: name }, columns);
    expect(key(last, "ArrowUp")).toEqual({ status: "ready", index: 0 });
    expect(key(first, "ArrowDown")).toEqual({ status: "ready", index: 1 });
    expect(key(first, "ArrowUp")).toBeUndefined();
    expect(key(last, "ArrowDown")).toBeUndefined();
    expect(key(last, "ArrowLeft")).toEqual({ status: "backlog", index: 0 });
    expect(key(first, "ArrowRight")).toEqual({ status: "in-progress", index: 0 });
    const done = projectTask({ status: "done" });
    expect(
      keyboardPlace([done], done, { altKey: true, key: "ArrowRight" }, columns),
    ).toBeUndefined();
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
      columns,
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
    const busy = taskActions(
      task,
      true,
      { close() {}, edit() {}, place() {}, remove() {} },
      columns,
    );
    expect(busy.flat().every((action) => action.disabled)).toBe(true);
  });
});

describe("Factory columns on the board", () => {
  const board = [
    ...columns,
    { id: "factory-spec", name: "Spec" },
    { id: "factory-queued", name: "Queued" },
    { id: "factory-building", name: "Building" },
  ];
  const locked = ["factory-spec", "factory-queued", "factory-building"];
  const labels = (task: ProjectTask) =>
    taskMenuItems(task, board, undefined, locked).map((group) =>
      group.map((item) => (item.disabled ? `${item.label} (disabled)` : item.label)),
    );

  it("offers Write spec and no move into a column only the Factory fills", () => {
    expect(labels(projectTask())).toEqual([
      ["Edit", "Write spec"],
      ["Move to Ready", "Move to In-Progress", "Move to Done"],
      ["Delete"],
    ]);
    // A task whose spec is in progress can be sent again; one being built cannot.
    expect(labels(projectTask({ status: "factory-queued" }))[0]).toEqual(["Edit", "Write spec"]);
    expect(labels(projectTask({ status: "factory-building" }))[0]).toEqual([
      "Edit",
      "Write spec (disabled)",
    ]);
    // Without locked columns the menu is the plain one.
    expect(taskMenuItems(projectTask(), board)[0]).toHaveLength(1);
  });

  it("runs Write spec only where the Factory can be reached", () => {
    const task = projectTask();
    const calls: string[] = [];
    const handlers = {
      close: () => calls.push("close"),
      edit: () => calls.push("edit"),
      place: () => calls.push("place"),
      remove: () => calls.push("remove"),
    };
    const find = (actions: { label: string; run(): void }[][]) =>
      actions.flat().find((action) => action.label === "Write spec");
    expect(find(taskActions(task, false, handlers, board, undefined, locked))).toBeUndefined();
    find(
      taskActions(
        task,
        false,
        { ...handlers, spec: (entry) => calls.push(`spec ${entry.name}`) },
        board,
        undefined,
        locked,
      ),
    )?.run();
    expect(calls).toEqual(["close", "spec Write docs"]);
  });

  it("lets a Factory column move but not be renamed or deleted", () => {
    const handlers = { rename() {}, place() {}, remove() {} };
    const spec = board[4];
    if (!spec) throw new Error("Missing column");
    expect(
      columnActions(spec, board, false, handlers, true)
        .flat()
        .filter((action) => action.disabled)
        .map((action) => action.label),
    ).toEqual(["Rename", "Delete"]);
  });
});
