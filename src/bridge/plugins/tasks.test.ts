import { describe, expect, it } from "vitest";
import { PROJECT_TASK_LIMIT } from "../../contracts/index.js";
import { parsePluginCall, pluginMethodOf } from "./index.js";
import { parseMoveProjectTask, parseReorderProjectTask, TASKS_METHODS } from "./tasks.js";

const identity = { projectId: crypto.randomUUID(), databaseEpoch: 1 } as const;

describe("parseReorderProjectTask", () => {
  const request = { ...identity, id: crypto.randomUUID(), revision: 2, index: 3 } as const;

  it("accepts an exact position in the Factory's queue of a project named by ID", () => {
    expect(parseReorderProjectTask(request)).toEqual(request);
    for (const index of [0, PROJECT_TASK_LIMIT])
      expect(parseReorderProjectTask({ ...request, index }).index).toBe(index);
  });

  it("rejects bad indexes, revisions, identities, statuses and extra fields", () => {
    for (const index of [-1, 0.5, PROJECT_TASK_LIMIT + 1, "1", null, undefined])
      expect(() => parseReorderProjectTask({ ...request, index })).toThrow();
    // A reorder never names a status: it only works inside Queued.
    expect(() => parseReorderProjectTask({ ...request, status: "factory-queued" })).toThrow();
    expect(() => parseReorderProjectTask({ ...request, revision: 0 })).toThrow();
    expect(() => parseReorderProjectTask({ ...request, id: "not-a-uuid" })).toThrow();
    expect(() => parseReorderProjectTask({ ...request, databaseEpoch: undefined })).toThrow();
    // A project is named by ID only: never by path, and never left implied.
    expect(() => parseReorderProjectTask({ ...request, projectPath: "/repo" })).toThrow();
    expect(() =>
      parseReorderProjectTask({ ...request, projectId: undefined, projectPath: "/repo" }),
    ).toThrow();
    expect(() => parseReorderProjectTask({ ...request, position: 1 })).toThrow();
  });
});

describe("parseMoveProjectTask", () => {
  const request = { ...identity, id: crypto.randomUUID(), revision: 2, to: "ready" } as const;

  it("accepts Back to Ready and Mark done only", () => {
    expect(parseMoveProjectTask(request)).toEqual(request);
    expect(parseMoveProjectTask({ ...request, to: "done" }).to).toBe("done");
    // A person never moves a task into the Factory's statuses, Spec or Running by hand.
    for (const to of ["factory-queued", "factory-building", "spec", "running", "backlog", ""])
      expect(() => parseMoveProjectTask({ ...request, to })).toThrow();
    expect(() => parseMoveProjectTask({ ...request, index: 0 })).toThrow();
    expect(() => parseMoveProjectTask({ ...request, revision: 0 })).toThrow();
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
