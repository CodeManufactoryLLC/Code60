import { describe, expect, it } from "vitest";
import { PROJECT_TASK_LIMIT } from "../../contracts/index.js";
import { parsePluginCall, pluginMethodOf } from "./index.js";
import { parsePlaceProjectTask, TASKS_METHODS } from "./tasks.js";

describe("parsePlaceProjectTask", () => {
  const request = {
    projectId: crypto.randomUUID(),
    databaseEpoch: 1,
    id: crypto.randomUUID(),
    status: "factory-spec",
    revision: 2,
    index: 3,
  } as const;

  it("accepts an exact position in a column of a project named by ID", () => {
    expect(parsePlaceProjectTask(request)).toEqual(request);
    for (const index of [0, PROJECT_TASK_LIMIT])
      expect(parsePlaceProjectTask({ ...request, index }).index).toBe(index);
  });

  it("rejects bad indexes, statuses, revisions, identities and extra fields", () => {
    for (const index of [-1, 0.5, PROJECT_TASK_LIMIT + 1, "1", null, undefined])
      expect(() => parsePlaceProjectTask({ ...request, index })).toThrow();
    // Only the board's fixed columns exist; Ready and In-Progress were removed.
    for (const status of ["Archived", "ready", "in-progress", ""])
      expect(() => parsePlaceProjectTask({ ...request, status })).toThrow();
    expect(() => parsePlaceProjectTask({ ...request, revision: 0 })).toThrow();
    expect(() => parsePlaceProjectTask({ ...request, id: "not-a-uuid" })).toThrow();
    expect(() => parsePlaceProjectTask({ ...request, databaseEpoch: undefined })).toThrow();
    // A project is named by ID only: never by path, and never left implied.
    expect(() => parsePlaceProjectTask({ ...request, projectPath: "/repo" })).toThrow();
    expect(() =>
      parsePlaceProjectTask({ ...request, projectId: undefined, projectPath: "/repo" }),
    ).toThrow();
    expect(() =>
      parsePlaceProjectTask({ ...request, projectId: undefined, databaseEpoch: undefined }),
    ).toThrow();
    expect(() => parsePlaceProjectTask({ ...request, position: 1 })).toThrow();
  });
});

describe("plugin calls", () => {
  it("names a known plugin and method and leaves input to the method's parser", () => {
    const call = { plugin: "tasks", method: "list", input: { anything: true } };
    expect(parsePluginCall(call)).toEqual(call);
    expect(pluginMethodOf(parsePluginCall(call)).parse).toBe(TASKS_METHODS.list.parse);
    for (const invalid of [
      { ...call, plugin: "openspec" },
      { ...call, method: "rename" },
      { ...call, method: "toString" },
      { ...call, method: "" },
      { ...call, extra: true },
    ])
      expect(() => parsePluginCall(invalid)).toThrow();
  });
});
