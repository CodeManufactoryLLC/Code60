import { describe, expect, it } from "vitest";
import {
  canRunManually,
  FACTORY_STATUS_IDS,
  NEW_PROJECT_TASK_STATUS,
  PROJECT_TASK_DESCRIPTION_MAX,
  PROJECT_TASK_NAME_MAX,
  PROJECT_TASK_STATUS_LIST,
  PROJECT_TASK_STATUSES,
  PROJECT_TASK_TAG_LIMIT,
  parseDeleteProjectTask,
  parseMoveProjectTask,
  parseProjectTaskIdentity,
  parseReorderProjectTask,
  parseSaveProjectTask,
  projectTaskFieldsSchema,
  projectTaskMoves,
  projectTaskSchema,
  projectTaskStatusName,
  projectTaskTagKey,
  SPEC_LIMITS,
  TASKS_METHODS,
} from "../src/bridge/index.js";

const projectId = "01900000-0000-4000-8000-000000000001";
const id = "01900000-0000-4000-8000-000000000002";
const identity = { projectId, databaseEpoch: 3 };

describe("project task contracts", () => {
  it("keeps legacy and issue creates unchanged and rejects create-only fields on edits", () => {
    const create = { ...identity, name: "New", description: "", tags: [] };
    const issue = { ...create, issue: { number: 3 } };
    expect(parseSaveProjectTask(create)).toStrictEqual(create);
    expect(parseSaveProjectTask(issue)).toStrictEqual(issue);
    expect(() => parseSaveProjectTask({ ...create, creationId: "invalid" })).toThrow();
    const edit = { ...create, id, revision: 1 };
    expect(() => parseSaveProjectTask({ ...edit, creationId: id })).toThrow(/Only a new spec/);
    expect(() => parseSaveProjectTask({ ...edit, context: [] })).toThrow(/Only a new spec/);
  });

  it("requires a valid creation ID whenever context is nonempty", () => {
    const request = { ...identity, name: "New", context: [{ kind: "file", path: "README.md" }] };
    expect(() => parseSaveProjectTask(request)).toThrow(/creation ID/);
    expect(() => parseSaveProjectTask({ ...request, creationId: "invalid" })).toThrow();
    expect(parseSaveProjectTask({ ...request, creationId: id }).creationId).toBe(id);
    expect(parseSaveProjectTask({ ...request, context: [] }).creationId).toBeUndefined();
  });

  it("rejects snapshots, saved metadata, invalid paths and non-web links", () => {
    const file = { kind: "file", path: "README.md" };
    for (const item of [
      { ...file, text: "forged" },
      { ...file, copiedAt: "2026-12-01T00:00:00.000Z" },
      { ...file, id },
      { ...file, path: "../outside" },
      { kind: "note", title: "Goal", text: "Details", addedAt: "2026-12-01T00:00:00.000Z" },
      { kind: "link", url: "file:///outside" },
    ]) {
      expect(() =>
        parseSaveProjectTask({ ...identity, name: "New", creationId: id, context: [file, item] }),
      ).toThrow();
    }
  });

  it("checks input count, item and combined note limits before file capture", () => {
    const parse = (context: unknown[]) =>
      parseSaveProjectTask({ ...identity, name: "New", creationId: id, context });
    const link = { kind: "link", url: "https://example.org" };
    const links = Array(SPEC_LIMITS.contextItems).fill(link);
    expect(parse(links).context).toEqual(links);
    expect(() => parse([...links, link])).toThrow(/context items/);
    const note = { kind: "note", title: "Note", text: "x".repeat(SPEC_LIMITS.contextItem) };
    expect(() => parse([{ ...note, text: `${note.text}x` }])).toThrow();
    const notes = Array(SPEC_LIMITS.contextTotal / SPEC_LIMITS.contextItem).fill(note);
    expect(parse(notes).context).toEqual(notes);
    expect(() => parse([...notes, { ...note, text: "x" }])).toThrow(/total/);
  });

  it("gives every task one of the fixed statuses, new tasks starting in Spec", () => {
    expect(PROJECT_TASK_STATUS_LIST).toEqual([
      { id: "spec", name: "Draft" },
      { id: "ready", name: "Ready" },
      { id: "factory-queued", name: "Queued" },
      { id: "factory-building", name: "Building" },
      { id: "factory-review", name: "In review" },
      { id: "factory-deploying", name: "Deploying" },
      { id: "running", name: "Running" },
      { id: "factory-attention", name: "Needs attention" },
      { id: "done", name: "Done" },
    ]);
    expect(PROJECT_TASK_STATUSES).toEqual(PROJECT_TASK_STATUS_LIST.map((entry) => entry.id));
    expect(NEW_PROJECT_TASK_STATUS).toBe("spec");
    expect(projectTaskStatusName("factory-review")).toBe("In review");
    expect(projectTaskStatusName("unknown")).toBe("unknown");
    expect(FACTORY_STATUS_IDS).toEqual([
      "factory-queued",
      "factory-building",
      "factory-review",
      "factory-deploying",
      "factory-attention",
    ]);
    // No method lets a person pick a status: only Back to Ready, Mark done and queue order.
    expect(Object.keys(TASKS_METHODS)).toEqual([
      "list",
      "listAll",
      "save",
      "move",
      "reorder",
      "delete",
    ]);
    // A task's name is its spec's title.
    expect(PROJECT_TASK_NAME_MAX).toBe(SPEC_LIMITS.title);
    expect(PROJECT_TASK_DESCRIPTION_MAX).toBe(SPEC_LIMITS.intent);
  });

  it("offers each status only its own moves", () => {
    expect(projectTaskMoves("spec")).toEqual([]);
    expect(projectTaskMoves("ready")).toEqual(["done"]);
    expect(projectTaskMoves("factory-queued")).toEqual(["ready"]);
    expect(projectTaskMoves("factory-building")).toEqual(["ready"]);
    expect(projectTaskMoves("running")).toEqual(["ready", "done"]);
    expect(projectTaskMoves("factory-attention")).toEqual(["ready", "done"]);
    expect(projectTaskMoves("done")).toEqual(["ready"]);
    expect(PROJECT_TASK_STATUSES.filter(canRunManually)).toEqual([
      "ready",
      "factory-attention",
      "done",
    ]);
  });

  it("bounds names and descriptions and defaults the description", () => {
    expect(projectTaskFieldsSchema.parse({ name: "A" })).toEqual({
      name: "A",
      description: "",
      tags: [],
    });
    const ok = { name: "x".repeat(PROJECT_TASK_NAME_MAX) };
    expect(projectTaskFieldsSchema.safeParse(ok).success).toBe(true);
    expect(
      projectTaskFieldsSchema.safeParse({ ...ok, tags: ["UI", "needs review", "x".repeat(32)] })
        .success,
    ).toBe(true);
    expect(projectTaskTagKey("Needs Review")).toBe(projectTaskTagKey("needs review"));
    for (const invalid of [
      { ...ok, name: "x".repeat(PROJECT_TASK_NAME_MAX + 1) },
      { ...ok, name: "  " },
      { ...ok, name: "two\nlines" },
      { ...ok, description: "x".repeat(PROJECT_TASK_DESCRIPTION_MAX + 1) },
      // A task's status is not something the editor sets.
      { ...ok, status: "spec" },
      { ...ok, tags: [" padded"] },
      { ...ok, tags: ["two\nlines"] },
      { ...ok, tags: ["x".repeat(33)] },
      { ...ok, tags: ["UI", "ui"] },
      { ...ok, tags: Array.from({ length: PROJECT_TASK_TAG_LIMIT + 1 }, (_, n) => `t${n}`) },
      { ...ok, extra: true },
    ])
      expect(projectTaskFieldsSchema.safeParse(invalid).success).toBe(false);
  });

  it("accepts only the fixed statuses as a task's status, and needs its spec", () => {
    const task = {
      id,
      specId: projectId,
      name: "A",
      tags: [],
      position: 0,
      revision: 1,
      createdAt: "a",
      updatedAt: "a",
    };
    for (const status of PROJECT_TASK_STATUSES)
      expect(projectTaskSchema.safeParse({ ...task, status }).success).toBe(true);
    expect(
      projectTaskSchema.safeParse({ ...task, status: "spec", specId: undefined }).success,
    ).toBe(false);
    // A saved task has no description: its spec's intent holds it.
    expect(projectTaskSchema.safeParse({ ...task, status: "spec", description: "" }).success).toBe(
      false,
    );
    for (const status of [
      "backlog",
      "factory-spec",
      "in-progress",
      "Backlog",
      "",
      "01900000-0000-4000-8000-000000000009",
    ])
      expect(projectTaskSchema.safeParse({ ...task, status }).success).toBe(false);
  });

  it("parses strict requests with paired project identity", () => {
    expect(parseProjectTaskIdentity(identity)).toEqual(identity);
    // Every request names its project by ID with the database epoch; none is implied.
    expect(() => parseProjectTaskIdentity({})).toThrow();
    expect(() => parseProjectTaskIdentity({ projectId })).toThrow();
    expect(() => parseProjectTaskIdentity({ databaseEpoch: 3 })).toThrow();
    expect(() => parseProjectTaskIdentity({ ...identity, path: "/repo" })).toThrow();
    expect(parseDeleteProjectTask({ ...identity, id })).toEqual({ ...identity, id });
    expect(() => parseProjectTaskIdentity({ projectPath: "/repo", databaseEpoch: 3 })).toThrow();
    expect(() => parseProjectTaskIdentity({ ...identity, projectPath: "/repo" })).toThrow();
    expect(parseSaveProjectTask({ ...identity, name: "New" })).toMatchObject({
      name: "New",
      description: "",
    });
    // A save never picks a status: new tasks start in Spec and only a move changes it.
    expect(() => parseSaveProjectTask({ ...identity, name: "New", status: "done" })).toThrow();
    expect(parseSaveProjectTask({ ...identity, id, revision: 2, name: "Edit" })).toMatchObject({
      id,
      revision: 2,
    });
    expect(() => parseSaveProjectTask({ ...identity, id, name: "Edit" })).toThrow(
      "Edits need the task revision",
    );
    expect(() => parseSaveProjectTask({ ...identity, id, revision: 0, name: "Edit" })).toThrow();
    expect(parseMoveProjectTask({ ...identity, id, revision: 1, to: "done" })).toEqual({
      ...identity,
      id,
      revision: 1,
      to: "done",
    });
    expect(() => parseMoveProjectTask({ ...identity, id, revision: 1 })).toThrow();
    expect(parseReorderProjectTask({ ...identity, id, revision: 1, index: 0 })).toEqual({
      ...identity,
      id,
      revision: 1,
      index: 0,
    });
    expect(() =>
      parseReorderProjectTask({ ...identity, id, status: "done", revision: 1, index: 0 }),
    ).toThrow();
    expect(parseDeleteProjectTask({ ...identity, id })).toEqual({ ...identity, id });
    expect(() => parseDeleteProjectTask({ ...identity, id: "not-a-uuid" })).toThrow();
  });
});
