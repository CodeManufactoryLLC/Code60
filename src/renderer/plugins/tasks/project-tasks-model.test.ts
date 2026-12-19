import { describe, expect, it } from "vitest";
import {
  NEW_PROJECT_TASK_STATUS,
  PROJECT_TASK_STATUS_LIST,
  type ProjectTask,
  parseSaveProjectTask,
  SPEC_LIMITS,
  type SpecContextItemInput,
} from "../../../bridge/index.js";
import {
  addTags,
  detailsTask,
  emptyTaskDraft,
  groupIndex,
  issueSpecRequest,
  optimisticPlace,
  placeAnnouncement,
  projectTags,
  queuedTasks,
  reorderTarget,
  samePlace,
  specOfIssue,
  statusTasks,
  tagColor,
  taskActions,
  taskDetails,
  taskDraft,
  taskDraftProblems,
  taskMenuItems,
  taskSaveRequest,
  tasksByStatus,
} from "./project-tasks-model.js";

const uuid = (n: number) => `01900000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const projectTask = (overrides: Partial<ProjectTask> = {}): ProjectTask => ({
  id: uuid(1),
  specId: uuid(101),
  name: "Write docs",
  status: "spec",
  tags: [],
  position: 0,
  revision: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...overrides,
});
const identity = { projectId: uuid(90), databaseEpoch: 2 };
const labels = (groups: { label: string; disabled?: boolean }[][]) =>
  groups.map((group) =>
    group.map((item) => (item.disabled ? `${item.label} (disabled)` : item.label)),
  );

describe("project task model", () => {
  it("groups tasks by status in status order", () => {
    const tasks = [
      projectTask({ id: uuid(1), position: 1 }),
      projectTask({ id: uuid(2), position: 0 }),
      projectTask({ id: uuid(3), status: "done", position: 4 }),
    ];
    const grouped = tasksByStatus(tasks);
    expect(Object.keys(grouped)).toEqual([
      "spec",
      "ready",
      "factory-queued",
      "factory-building",
      "factory-review",
      "factory-deploying",
      "running",
      "factory-attention",
      "done",
    ]);
    expect(grouped.spec?.map((task) => task.id)).toEqual([uuid(2), uuid(1)]);
    expect(grouped.ready).toEqual([]);
    expect(statusTasks(grouped, "done")).toHaveLength(1);
    // A task whose status is not among those given shows with the first status.
    const some = [PROJECT_TASK_STATUS_LIST[0], PROJECT_TASK_STATUS_LIST[8]].filter(
      (entry) => entry !== undefined,
    );
    const orphan = projectTask({ id: uuid(4), status: "ready", position: 9 });
    const regrouped = tasksByStatus([...tasks, orphan], some);
    expect(Object.keys(regrouped)).toEqual(["spec", "done"]);
    expect(regrouped.spec?.map((task) => task.id)).toEqual([uuid(2), uuid(1), uuid(4)]);
    expect(statusTasks(regrouped, "ready")).toEqual([]);
  });

  it("lists the Factory's queue in build order", () => {
    const tasks = [
      projectTask({ id: uuid(1), status: "factory-queued", position: 1 }),
      projectTask({ id: uuid(2), status: "ready" }),
      projectTask({ id: uuid(3), status: "factory-queued", position: 0 }),
    ];
    expect(queuedTasks(tasks).map((task) => task.id)).toEqual([uuid(3), uuid(1)]);
    expect(groupIndex(queuedTasks(tasks), { id: uuid(1) })).toBe(1);
    expect(groupIndex(queuedTasks(tasks), { id: uuid(2) })).toBe(-1);
  });

  it("places tasks optimistically at an exact index and renumbers both groups", () => {
    const tasks = [
      projectTask({ id: uuid(1), name: "A", position: 0 }),
      projectTask({ id: uuid(2), name: "B", position: 3 }),
      projectTask({ id: uuid(3), name: "C", position: 7 }),
      projectTask({ id: uuid(4), name: "D", status: "done", position: 0 }),
    ];
    const order = (list: ProjectTask[], status: ProjectTask["status"]) =>
      statusTasks(tasksByStatus(list), status).map((task) => `${task.name}${task.position}`);
    expect(order(optimisticPlace(tasks, uuid(3), "spec", 0), "spec")).toEqual(["C0", "A1", "B2"]);
    expect(order(optimisticPlace(tasks, uuid(1), "spec", 1), "spec")).toEqual(["B0", "A1", "C2"]);
    const across = optimisticPlace(tasks, uuid(2), "done", 1);
    expect(order(across, "spec")).toEqual(["A0", "C1"]);
    expect(order(across, "done")).toEqual(["D0", "B1"]);
    // Past the end lands at the end; untouched tasks keep their objects; unknown ids change nothing.
    expect(order(optimisticPlace(tasks, uuid(1), "ready", 9), "ready")).toEqual(["A0"]);
    expect(optimisticPlace(tasks, uuid(2), "done", 0)[3]).toEqual({ ...tasks[3], position: 1 });
    expect(optimisticPlace(tasks, uuid(1), "spec", 0)[0]).toBe(tasks[0]);
    expect(optimisticPlace(tasks, uuid(9), "done", 0)).toEqual(tasks);
  });

  it("finds reorder targets and leaves the edges disabled", () => {
    const group = [1, 2, 3].map((n) => projectTask({ id: uuid(n), position: n - 1 }));
    const [first, middle, last] = group as [ProjectTask, ProjectTask, ProjectTask];
    expect(reorderTarget(group, middle, "up")).toBe(0);
    expect(reorderTarget(group, middle, "down")).toBe(2);
    expect(reorderTarget(group, middle, "top")).toBe(0);
    expect(reorderTarget(group, middle, "bottom")).toBe(2);
    expect(reorderTarget(group, first, "up")).toBeUndefined();
    expect(reorderTarget(group, first, "top")).toBeUndefined();
    expect(reorderTarget(group, last, "down")).toBeUndefined();
    expect(reorderTarget(group, last, "bottom")).toBeUndefined();
    expect(reorderTarget(group, projectTask({ id: uuid(9) }), "up")).toBeUndefined();
    expect(samePlace(group, middle, 1)).toBe(true);
    expect(samePlace(group, last, 99)).toBe(true);
    expect(samePlace(group, middle, 0)).toBe(false);
    expect(samePlace(group, projectTask({ id: uuid(9) }), 0)).toBe(false);
  });

  it("validates drafts and builds create and edit requests", () => {
    // A draft has no status: new tasks start in Spec and edits never move a task.
    expect(emptyTaskDraft()).toEqual({
      name: "",
      description: "",
      tags: [],
      context: [],
      creationId: expect.any(String),
    });
    expect(NEW_PROJECT_TASK_STATUS).toBe(PROJECT_TASK_STATUS_LIST[0]?.id);
    expect(taskDraftProblems(emptyTaskDraft())).toEqual({ name: "Enter a single-line name" });
    expect(
      taskDraftProblems({ name: "Ok", description: "x".repeat(2_001), tags: ["a", "A"] }),
    ).toEqual({
      description: "Use at most 2,000 characters",
      tags: "Each tag can be added once",
    });
    const task = projectTask({ revision: 3, tags: ["ui"], status: "factory-review" });
    // A saved task has no description: the editor starts it empty.
    expect(taskDraft(task)).toEqual({ name: "Write docs", description: "", tags: ["ui"] });
    expect(taskDraft(task).tags).not.toBe(task.tags);
    const draft = { name: "Write docs", description: "Body", tags: ["ui"] };
    // A new task's description becomes its spec's intent.
    expect(taskSaveRequest(draft, identity)).toEqual({ ...identity, ...draft });
    // An edit sends no description: it changes the name and tags only.
    expect(taskSaveRequest(draft, identity, task)).toEqual({
      ...identity,
      name: "Write docs",
      description: "",
      tags: ["ui"],
      id: task.id,
      revision: 3,
    });
    expect(taskSaveRequest(draft, identity, task)).not.toHaveProperty("status");
  });

  it("refuses to map attachments without a valid draft creation ID", () => {
    const context: SpecContextItemInput[] = [{ kind: "file", path: "README.md" }];
    const draft = { name: "Docs", description: "", tags: [], context };
    // @ts-expect-error A draft with attachments must also carry its retry key.
    expect(() => taskSaveRequest(draft, identity)).toThrow(/creation ID/);
    expect(() => taskSaveRequest({ ...draft, creationId: "invalid" }, identity)).toThrow();
  });

  it("keeps ordered inputs and one retry ID per draft, leaving confirmation local", () => {
    const context: SpecContextItemInput[] = [
      { kind: "link", url: "https://example.org", label: "Guide" },
      { kind: "file", path: "docs/guide.md" },
      { kind: "note", title: "Goal", text: "Keep examples" },
      { kind: "link", url: "http://example.org" },
    ];
    const draft = {
      ...emptyTaskDraft(),
      name: "Docs",
      context,
      confirmedProjectId: identity.projectId,
    };
    const fields = { ...identity, name: "Docs", description: "", tags: [] };
    expect(taskDraftProblems(draft)).toEqual({});
    const first = taskSaveRequest(draft, identity);
    expect(parseSaveProjectTask(first)).toStrictEqual({
      ...fields,
      context,
      creationId: draft.creationId,
    });
    expect(taskSaveRequest({ ...draft, name: "Corrected" }, identity).creationId).toBe(
      first.creationId,
    );
    expect(emptyTaskDraft().creationId).not.toBe(first.creationId);
    expect(taskSaveRequest({ ...draft, context: [] }, identity)).toStrictEqual({
      ...fields,
      creationId: first.creationId,
    });
    const task = projectTask();
    expect(taskSaveRequest(draft, identity, task)).toStrictEqual({
      ...fields,
      id: task.id,
      revision: task.revision,
    });
    expect(
      taskDraftProblems({ ...draft, context: Array(SPEC_LIMITS.contextItems + 1).fill(context[0]) })
        .context,
    ).toMatch(/at most/);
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

  it("looks up and follows the task the details panel shows", () => {
    const tasks = [projectTask(), projectTask({ id: uuid(2), name: "Other" })];
    expect(detailsTask(tasks, uuid(2))?.name).toBe("Other");
    expect(detailsTask(tasks, uuid(3))).toBeUndefined();
    expect(detailsTask(tasks, undefined)).toBeUndefined();
    const open = taskDetails(undefined, { type: "open", task: { id: uuid(2) }, focus: true });
    expect(open).toEqual({ id: uuid(2), focus: true });
    expect(taskDetails(open, { type: "tasks", tasks, loaded: true })).toBe(open);
    expect(taskDetails(open, { type: "tasks", tasks: [], loaded: false })).toBe(open);
    expect(taskDetails(open, { type: "tasks", tasks: [], loaded: true })).toBeUndefined();
    expect(taskDetails(open, { type: "close" })).toBeUndefined();
    expect(taskDetails(open, { type: "project" })).toBeUndefined();
    expect(placeAnnouncement({ name: "Docs" }, 1, 5, "Queued")).toBe(
      "Moved Docs to position 2 of 5 in Queued.",
    );
  });
});

describe("project task menu", () => {
  const all = { spec: true, queue: true };

  it("offers what each status allows", () => {
    expect(labels(taskMenuItems(projectTask(), [], all))).toEqual([
      ["Edit", "Open spec"],
      [],
      [],
      ["Delete"],
    ]);
    expect(labels(taskMenuItems(projectTask({ status: "ready" }), [], all))).toEqual([
      ["Edit", "Open spec"],
      ["Add to Factory queue", "Mark done"],
      [],
      ["Delete"],
    ]);
    expect(labels(taskMenuItems(projectTask({ status: "factory-attention" }), [], all))[1]).toEqual(
      ["Back to Ready", "Mark done"],
    );
    expect(labels(taskMenuItems(projectTask({ status: "done" }), [], all))[1]).toEqual([
      "Back to Ready",
    ]);
    expect(labels(taskMenuItems(projectTask({ status: "running" }), [], all))[1]).toEqual([
      "Back to Ready",
      "Mark done",
    ]);
    expect(labels(taskMenuItems(projectTask({ status: "factory-building" }), [], all))[1]).toEqual([
      "Back to Ready",
    ]);
    // Without the other plugins, only the task's own actions remain.
    expect(labels(taskMenuItems(projectTask({ status: "ready" })))).toEqual([
      ["Edit"],
      ["Mark done"],
      [],
      ["Delete"],
    ]);
  });

  it("reorders only within the queue, with the ends disabled", () => {
    const queue = [1, 2].map((n) =>
      projectTask({ id: uuid(n), status: "factory-queued", position: n - 1 }),
    );
    const [first, last] = queue as [ProjectTask, ProjectTask];
    expect(labels(taskMenuItems(first, queue, all))).toEqual([
      ["Edit", "Open spec"],
      ["Back to Ready"],
      ["Move up (disabled)", "Move down", "Move to top (disabled)", "Move to bottom"],
      ["Delete"],
    ]);
    expect(labels(taskMenuItems(last, queue))[2]).toEqual([
      "Move up",
      "Move down (disabled)",
      "Move to top",
      "Move to bottom (disabled)",
    ]);
    expect(taskMenuItems(last, queue)[2]?.[0]).toMatchObject({ kind: "reorder", index: 0 });
  });

  it("runs each action after closing the menu", () => {
    const calls: string[] = [];
    const queue = [1, 2].map((n) =>
      projectTask({ id: uuid(n), status: "factory-queued", position: n - 1 }),
    );
    const handlers = {
      close: () => calls.push("close"),
      edit: (entry: ProjectTask) => calls.push(`edit ${entry.name}`),
      move: (_entry: ProjectTask, to: string) => calls.push(`move ${to}`),
      reorder: (_entry: ProjectTask, index: number) => calls.push(`reorder ${index}`),
      remove: () => calls.push("remove"),
      spec: () => calls.push("spec"),
      queue: () => calls.push("queue"),
    };
    const actions = taskActions(queue[0] as ProjectTask, false, handlers, queue);
    for (const action of actions.flat()) action.run();
    expect(calls.filter((call) => call !== "close")).toEqual([
      "edit Write docs",
      "spec",
      "move ready",
      // Move up and Move to top are disabled at the top; running them does nothing.
      "reorder 1",
      "reorder 1",
      "remove",
    ]);
    expect(calls.filter((call) => call === "close")).toHaveLength(8);
    const flat = actions.flat();
    expect(flat.at(-1)).toMatchObject({ label: "Delete", danger: true });
    expect(flat[0]).not.toHaveProperty("danger");
    expect(flat[0]).not.toHaveProperty("places");
    expect(flat.filter((action) => action.places).map((action) => action.label)).toEqual([
      "Back to Ready",
      "Move up",
      "Move down",
      "Move to top",
      "Move to bottom",
    ]);
    expect(flat.filter((action) => action.disabled).map((action) => action.label)).toEqual([
      "Move up",
      "Move to top",
    ]);

    calls.length = 0;
    const ready = taskActions(projectTask({ status: "ready" }), false, handlers);
    for (const action of ready.flat()) action.run();
    expect(calls.filter((call) => call !== "close")).toEqual([
      "edit Write docs",
      "spec",
      "queue",
      "move done",
      "remove",
    ]);
    // Empty groups are dropped.
    expect(ready).toHaveLength(3);

    const busy = taskActions(projectTask(), true, {
      close() {},
      edit() {},
      move() {},
      reorder() {},
      remove() {},
    });
    expect(busy.flat().every((action) => action.disabled)).toBe(true);
    expect(busy.flat().map((action) => action.label)).toEqual(["Edit", "Delete"]);
  });
});

describe("Make spec on a GitHub issue", () => {
  const identity = { projectId: uuid(90), databaseEpoch: 1 };

  it("names the spec for the issue and starts its intent from the body, linked to the issue", () => {
    expect(issueSpecRequest(identity, { number: 8, title: " Fix login " }, "\nSteps\n")).toEqual({
      ...identity,
      name: "Fix login",
      description: "Steps",
      tags: [],
      issue: { number: 8 },
    });
  });

  it("keeps the name to one line within the limit, and the body within the description limit", () => {
    const request = issueSpecRequest(
      identity,
      { number: 9, title: `Line one\r\nline two\u2028${"x".repeat(200)}` },
      "y".repeat(5_000),
    );
    expect(request.name).toBe(`Line one  line two ${"x".repeat(101)}`);
    expect(request.name).toHaveLength(120);
    expect(request.description).toHaveLength(2_000);
    expect(issueSpecRequest(identity, { number: 9, title: "\t " }, "").name).toBe("Issue #9");
  });

  it("finds the spec made from an issue by its stored number", () => {
    const tasks = [
      projectTask({ id: uuid(1) }),
      projectTask({ id: uuid(2), issue: { number: 4 } }),
    ];
    expect(specOfIssue(tasks, 4)?.id).toBe(uuid(2));
    expect(specOfIssue(tasks, 5)).toBeUndefined();
  });
});
