import { describe, expect, it } from "vitest";
import {
  FACTORY_COLUMN_IDS,
  NEW_PROJECT_TASK_STATUS,
  PROJECT_TASK_COLUMNS,
  PROJECT_TASK_DESCRIPTION_MAX,
  PROJECT_TASK_NAME_MAX,
  PROJECT_TASK_STATUSES,
  PROJECT_TASK_TAG_LIMIT,
  parseDeleteProjectTask,
  parsePlaceProjectTask,
  parseProjectTaskIdentity,
  parseSaveProjectTask,
  projectTaskFieldsSchema,
  projectTaskSchema,
  projectTaskTagKey,
  TASKS_METHODS,
} from "../src/bridge/index.js";

const projectId = "01900000-0000-4000-8000-000000000001";
const id = "01900000-0000-4000-8000-000000000002";
const identity = { projectId, databaseEpoch: 3 };

describe("project task contracts", () => {
  it("gives every board the Factory's fixed columns, new tasks starting in Backlog", () => {
    expect(PROJECT_TASK_COLUMNS).toEqual([
      { id: "backlog", name: "Backlog" },
      { id: "factory-spec", name: "Spec" },
      { id: "factory-queued", name: "Queued" },
      { id: "factory-building", name: "Building" },
      { id: "factory-review", name: "In review" },
      { id: "factory-deploying", name: "Deploying" },
      { id: "factory-attention", name: "Needs attention" },
      { id: "done", name: "Done" },
    ]);
    expect(PROJECT_TASK_STATUSES).toEqual(PROJECT_TASK_COLUMNS.map((column) => column.id));
    expect(NEW_PROJECT_TASK_STATUS).toBe(PROJECT_TASK_COLUMNS[0].id);
    // The Factory owns every column between Backlog and Done.
    expect(FACTORY_COLUMN_IDS).toEqual(PROJECT_TASK_STATUSES.slice(1, -1));
    // Nothing can change the columns.
    expect(Object.keys(TASKS_METHODS)).toEqual(["list", "listAll", "save", "place", "delete"]);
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
      // A task's column is not something the editor sets.
      { ...ok, status: "backlog" },
      { ...ok, tags: [" padded"] },
      { ...ok, tags: ["two\nlines"] },
      { ...ok, tags: ["x".repeat(33)] },
      { ...ok, tags: ["UI", "ui"] },
      { ...ok, tags: Array.from({ length: PROJECT_TASK_TAG_LIMIT + 1 }, (_, n) => `t${n}`) },
      { ...ok, extra: true },
    ])
      expect(projectTaskFieldsSchema.safeParse(invalid).success).toBe(false);
  });

  it("accepts only the fixed columns as a task's status", () => {
    const task = {
      id,
      name: "A",
      description: "",
      tags: [],
      position: 0,
      revision: 1,
      createdAt: "a",
      updatedAt: "a",
    };
    for (const status of PROJECT_TASK_STATUSES)
      expect(projectTaskSchema.safeParse({ ...task, status }).success).toBe(true);
    for (const status of [
      "ready",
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
    // A save never picks a column: new tasks start in Backlog and only a move changes it.
    expect(() => parseSaveProjectTask({ ...identity, name: "New", status: "done" })).toThrow();
    expect(parseSaveProjectTask({ ...identity, id, revision: 2, name: "Edit" })).toMatchObject({
      id,
      revision: 2,
    });
    expect(() => parseSaveProjectTask({ ...identity, id, name: "Edit" })).toThrow(
      "Edits need the task revision",
    );
    expect(() => parseSaveProjectTask({ ...identity, id, revision: 0, name: "Edit" })).toThrow();
    expect(
      parsePlaceProjectTask({ ...identity, id, status: "done", revision: 1, index: 0 }),
    ).toEqual({
      ...identity,
      id,
      status: "done",
      revision: 1,
      index: 0,
    });
    expect(() => parsePlaceProjectTask({ ...identity, id, status: "done", revision: 1 })).toThrow();
    expect(() =>
      parsePlaceProjectTask({ ...identity, id, status: "ready", revision: 1, index: 0 }),
    ).toThrow();
    expect(parseDeleteProjectTask({ ...identity, id })).toEqual({ ...identity, id });
    expect(() => parseDeleteProjectTask({ ...identity, id: "not-a-uuid" })).toThrow();
  });
});
