import { describe, expect, it } from "vitest";
import {
  DEFAULT_PROJECT_TASK_COLUMNS,
  PROJECT_TASK_COLUMN_LIMIT,
  PROJECT_TASK_COLUMN_NAME_MAX,
  PROJECT_TASK_DESCRIPTION_MAX,
  PROJECT_TASK_NAME_MAX,
  PROJECT_TASK_STATUS_LABELS,
  PROJECT_TASK_STATUSES,
  PROJECT_TASK_TAG_LIMIT,
  parseDeleteProjectTask,
  parseDeleteProjectTaskColumn,
  parsePlaceProjectTask,
  parsePlaceProjectTaskColumn,
  parseProjectTaskIdentity,
  parseSaveProjectTask,
  parseSaveProjectTaskColumn,
  projectTaskFieldsSchema,
  projectTaskTagKey,
} from "../src/bridge/index.js";

const projectId = "01900000-0000-4000-8000-000000000001";
const id = "01900000-0000-4000-8000-000000000002";
const identity = { projectId, databaseEpoch: 3 };

describe("project task contracts", () => {
  it("names the four default columns in board order", () => {
    expect(PROJECT_TASK_STATUSES).toEqual(["backlog", "ready", "in-progress", "done"]);
    expect(PROJECT_TASK_STATUSES.map((status) => PROJECT_TASK_STATUS_LABELS[status])).toEqual([
      "Backlog",
      "Ready",
      "In-Progress",
      "Done",
    ]);
    expect(DEFAULT_PROJECT_TASK_COLUMNS).toEqual([
      { id: "backlog", name: "Backlog" },
      { id: "ready", name: "Ready" },
      { id: "in-progress", name: "In-Progress" },
      { id: "done", name: "Done" },
    ]);
  });

  it("bounds names and descriptions and defaults the description", () => {
    expect(projectTaskFieldsSchema.parse({ name: "A", status: "ready" })).toEqual({
      name: "A",
      description: "",
      status: "ready",
      tags: [],
    });
    const ok = { name: "x".repeat(PROJECT_TASK_NAME_MAX), status: "done" as const };
    expect(projectTaskFieldsSchema.safeParse(ok).success).toBe(true);
    // Custom columns have generated ids; tags are any single-line text.
    for (const valid of [
      { ...ok, status: "01900000-0000-4000-8000-000000000009" },
      { ...ok, tags: ["UI", "needs review", "x".repeat(32)] },
    ])
      expect(projectTaskFieldsSchema.safeParse(valid).success).toBe(true);
    expect(projectTaskTagKey("Needs Review")).toBe(projectTaskTagKey("needs review"));
    for (const invalid of [
      { ...ok, name: "x".repeat(PROJECT_TASK_NAME_MAX + 1) },
      { ...ok, name: "  " },
      { ...ok, name: "two\nlines" },
      { ...ok, description: "x".repeat(PROJECT_TASK_DESCRIPTION_MAX + 1) },
      { ...ok, status: "Blocked" },
      { ...ok, status: "" },
      { ...ok, status: "a b" },
      { ...ok, tags: [" padded"] },
      { ...ok, tags: ["two\nlines"] },
      { ...ok, tags: ["x".repeat(33)] },
      { ...ok, tags: ["UI", "ui"] },
      { ...ok, tags: Array.from({ length: PROJECT_TASK_TAG_LIMIT + 1 }, (_, n) => `t${n}`) },
      { ...ok, extra: true },
    ])
      expect(projectTaskFieldsSchema.safeParse(invalid).success).toBe(false);
  });

  it("parses strict requests with paired project identity", () => {
    expect(parseProjectTaskIdentity(identity)).toEqual(identity);
    expect(parseProjectTaskIdentity({})).toEqual({});
    expect(() => parseProjectTaskIdentity({ projectId })).toThrow();
    expect(() => parseProjectTaskIdentity({ ...identity, path: "/repo" })).toThrow();
    // Recent projects that are not open are addressed by path, always with the database epoch.
    const recent = { projectPath: "/repo", databaseEpoch: 3 };
    expect(parseProjectTaskIdentity(recent)).toEqual(recent);
    expect(parseDeleteProjectTask({ ...recent, id })).toEqual({ ...recent, id });
    expect(() => parseProjectTaskIdentity({ projectPath: "/repo" })).toThrow();
    expect(() => parseProjectTaskIdentity({ ...identity, projectPath: "/repo" })).toThrow();
    expect(() => parseProjectTaskIdentity({ projectPath: "", databaseEpoch: 3 })).toThrow();
    expect(parseSaveProjectTask({ ...identity, name: "New", status: "backlog" })).toMatchObject({
      name: "New",
      description: "",
    });
    expect(
      parseSaveProjectTask({ ...identity, id, revision: 2, name: "Edit", status: "ready" }),
    ).toMatchObject({ id, revision: 2 });
    expect(() => parseSaveProjectTask({ ...identity, id, name: "Edit", status: "ready" })).toThrow(
      "Edits need the task revision",
    );
    expect(() =>
      parseSaveProjectTask({ ...identity, id, revision: 0, name: "Edit", status: "ready" }),
    ).toThrow();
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
    expect(parseDeleteProjectTask({ ...identity, id })).toEqual({ ...identity, id });
    expect(() => parseDeleteProjectTask({ ...identity, id: "not-a-uuid" })).toThrow();
  });

  it("parses column requests with bounded names and indexes", () => {
    expect(parseSaveProjectTaskColumn({ ...identity, name: "Review" })).toEqual({
      ...identity,
      name: "Review",
    });
    expect(parseSaveProjectTaskColumn({ ...identity, id: "done", name: "Shipped" })).toMatchObject({
      id: "done",
    });
    for (const name of ["", " ", "two\nlines", "x".repeat(PROJECT_TASK_COLUMN_NAME_MAX + 1)])
      expect(() => parseSaveProjectTaskColumn({ ...identity, name })).toThrow();
    expect(() => parseSaveProjectTaskColumn({ name: "Review" })).not.toThrow();
    expect(() => parseSaveProjectTaskColumn({ projectId, name: "Review" })).toThrow();
    expect(parsePlaceProjectTaskColumn({ ...identity, id: "ready", index: 0 })).toMatchObject({
      index: 0,
    });
    for (const index of [-1, 0.5, PROJECT_TASK_COLUMN_LIMIT + 1])
      expect(() => parsePlaceProjectTaskColumn({ ...identity, id: "ready", index })).toThrow();
    expect(parseDeleteProjectTaskColumn({ ...identity, id: "ready" })).toEqual({
      ...identity,
      id: "ready",
    });
    expect(() => parseDeleteProjectTaskColumn({ ...identity, id: "Ready" })).toThrow();
    expect(() =>
      parseDeleteProjectTaskColumn({ ...identity, id: "ready", moveTo: "done" }),
    ).toThrow();
  });
});
