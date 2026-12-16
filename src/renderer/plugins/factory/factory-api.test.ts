import { describe, expect, it, vi } from "vitest";
import type { WorkflowRead } from "../../../bridge/index.js";
import { factoryApi } from "./factory-api.js";

const runId = "01900000-0000-4000-8000-000000000001";
const read = { record: { id: runId } } as unknown as WorkflowRead;

function client(workflow: (request: unknown) => Promise<unknown>) {
  return { pluginCall: vi.fn(), workflow: vi.fn(workflow) };
}

describe("factoryApi.readWorkflow", () => {
  it("returns the run when the record exists, through a read and nothing else", async () => {
    const fake = client(async () => read);
    await expect(factoryApi(fake as never).readWorkflow(runId)).resolves.toBe(read);
    expect(fake.workflow).toHaveBeenCalledExactlyOnceWith({ action: "read", id: runId });
    expect(fake.pluginCall).not.toHaveBeenCalled();
  });

  it.each(["Unknown workflow", "Unknown workflow."])(
    "returns null when the record is missing (%s)",
    async (message) => {
      const fake = client(async () => {
        throw new Error(message);
      });
      await expect(factoryApi(fake as never).readWorkflow(runId)).resolves.toBeNull();
    },
  );

  it("lets any other failure throw", async () => {
    const fake = client(async () => {
      throw new Error("Could not reach Code60. Check that it is running.");
    });
    await expect(factoryApi(fake as never).readWorkflow(runId)).rejects.toThrow(
      "Could not reach Code60. Check that it is running.",
    );
  });
});

describe("factoryApi.reviewStream", () => {
  it("reads one task's live review through the Factory plugin", async () => {
    const fake = { pluginCall: vi.fn(async () => null), workflow: vi.fn() };
    const request = { databaseEpoch: 2, projectId: runId, taskId: runId };
    await expect(factoryApi(fake as never).reviewStream(request)).resolves.toBeNull();
    expect(fake.pluginCall).toHaveBeenCalledExactlyOnceWith("factory", "reviewStream", request);
  });
});

describe("factoryApi tokens", () => {
  it("reads every spec's tokens and one spec's tokens by stage through the Factory plugin", async () => {
    const fake = { pluginCall: vi.fn(async () => ({})), workflow: vi.fn() };
    const api = factoryApi(fake as never);
    await api.tokens({ databaseEpoch: 2 });
    const request = { databaseEpoch: 2, projectId: runId, taskId: runId };
    await api.specTokens(request);
    expect(fake.pluginCall.mock.calls).toEqual([
      ["factory", "tokens", { databaseEpoch: 2 }],
      ["factory", "specTokens", request],
    ]);
  });
});
