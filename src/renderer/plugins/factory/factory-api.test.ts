import { describe, expect, it, vi } from "vitest";
import { factoryApi } from "./factory-api.js";

const runId = "01900000-0000-4000-8000-000000000001";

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
