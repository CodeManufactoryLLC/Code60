import { describe, expect, it } from "vitest";
import { PROJECT_TASK_LIMIT } from "../contracts/index.js";
import { parsePlaceProjectTask } from "./project-tasks.js";

describe("parsePlaceProjectTask", () => {
  const request = {
    projectId: crypto.randomUUID(),
    databaseEpoch: 1,
    id: crypto.randomUUID(),
    status: "ready",
    revision: 2,
    index: 3,
  } as const;

  it("accepts an exact position in a column for an open or recent project", () => {
    expect(parsePlaceProjectTask(request)).toEqual(request);
    const recent = { ...request, projectId: undefined, projectPath: "/repo" };
    expect(parsePlaceProjectTask(recent)).toMatchObject({ projectPath: "/repo", index: 3 });
    for (const index of [0, PROJECT_TASK_LIMIT])
      expect(parsePlaceProjectTask({ ...request, index }).index).toBe(index);
  });

  it("rejects bad indexes, statuses, revisions, identities and extra fields", () => {
    for (const index of [-1, 0.5, PROJECT_TASK_LIMIT + 1, "1", null, undefined])
      expect(() => parsePlaceProjectTask({ ...request, index })).toThrow();
    expect(() => parsePlaceProjectTask({ ...request, status: "archived" })).toThrow();
    expect(() => parsePlaceProjectTask({ ...request, revision: 0 })).toThrow();
    expect(() => parsePlaceProjectTask({ ...request, id: "not-a-uuid" })).toThrow();
    expect(() => parsePlaceProjectTask({ ...request, databaseEpoch: undefined })).toThrow();
    expect(() => parsePlaceProjectTask({ ...request, projectPath: "/repo" })).toThrow();
    expect(() => parsePlaceProjectTask({ ...request, position: 1 })).toThrow();
  });
});
