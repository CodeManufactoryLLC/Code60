import { describe, expect, it } from "vitest";
import {
  PROJECT_TASK_DESCRIPTION_MAX,
  PROJECT_TASK_NAME_MAX,
  PROJECT_TASK_STATUS_LABELS,
  PROJECT_TASK_STATUSES,
  parseDeleteProjectTask,
  parsePlaceProjectTask,
  parseProjectTaskIdentity,
  parseSaveProjectTask,
  projectTaskFieldsSchema,
} from "../src/bridge/index.js";

const projectId = "01900000-0000-4000-8000-000000000001";
const id = "01900000-0000-4000-8000-000000000002";
const identity = { projectId, databaseEpoch: 3 };

describe("project task contracts", () => {
  it("names the four statuses in board order", () => {
    expect(PROJECT_TASK_STATUSES).toEqual(["backlog", "ready", "in-progress", "done"]);
    expect(PROJECT_TASK_STATUSES.map((status) => PROJECT_TASK_STATUS_LABELS[status])).toEqual([
      "Backlog",
      "Ready",
      "In-Progress",
      "Done",
    ]);
  });

  it("bounds names and descriptions and defaults the description", () => {
    expect(projectTaskFieldsSchema.parse({ name: "A", status: "ready" })).toEqual({
      name: "A",
      description: "",
      status: "ready",
    });
    const ok = { name: "x".repeat(PROJECT_TASK_NAME_MAX), status: "done" as const };
    expect(projectTaskFieldsSchema.safeParse(ok).success).toBe(true);
    for (const invalid of [
      { ...ok, name: "x".repeat(PROJECT_TASK_NAME_MAX + 1) },
      { ...ok, name: "  " },
      { ...ok, name: "two\nlines" },
      { ...ok, description: "x".repeat(PROJECT_TASK_DESCRIPTION_MAX + 1) },
      { ...ok, status: "blocked" },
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
});
