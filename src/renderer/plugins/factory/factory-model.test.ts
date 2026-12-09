import { describe, expect, it, vi } from "vitest";
import type { Factory } from "../../../bridge/index.js";
import { factoryApi } from "./factory-api.js";
import { FACTORY_STEPS, factorySummary } from "./factory-model.js";

const uuid = (n: number) => `01900000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const factory = (fields: Partial<Factory> = {}): Factory => ({
  enabled: false,
  revision: 0,
  items: [],
  ...fields,
});

describe("factory summary", () => {
  it("says what turning it on does before the first time, and after", () => {
    expect(factorySummary(factory())).toEqual({
      state: "The Factory is off for this project.",
      detail:
        "Turning it on adds the columns Spec, Queued, Building, In review, Deploying and Needs attention to this project's board.",
      action: "Turn on",
      enable: true,
    });
    expect(factorySummary(factory({ revision: 2 })).detail).toBe(
      "The Factory columns stay on the board as ordinary columns. Turning it on locks them again.",
    );
  });

  it("counts specs in progress and approved specs while it is on", () => {
    const summary = factorySummary(
      factory({
        enabled: true,
        revision: 1,
        items: [
          { taskId: uuid(1), specId: uuid(2) },
          { taskId: uuid(3), specId: uuid(4), approvedRevision: 9 },
          { taskId: uuid(5), specId: uuid(6), approvedRevision: 4 },
        ],
      }),
    );
    expect(summary).toMatchObject({
      state: "The Factory is on for this project.",
      action: "Turn off",
      enable: false,
    });
    expect(summary.detail).toContain(
      "1 task with a spec in progress and 2 tasks with an approved spec.",
    );
    expect(FACTORY_STEPS).toHaveLength(4);
  });
});

describe("factoryApi", () => {
  it("sends each request through plugin-call and keeps one adapter per client", async () => {
    const client = { pluginCall: vi.fn(async () => factory()) };
    const api = factoryApi(client as never);
    expect(factoryApi(client as never)).toBe(api);
    const identity = { projectId: uuid(9), databaseEpoch: 1 };
    await api.get(identity);
    await api.setEnabled({ ...identity, enabled: true, revision: 0 });
    await api.startSpec({ ...identity, taskId: uuid(1) });
    const calls = client.pluginCall.mock.calls as unknown as [string, string][];
    expect(calls.map(([plugin, method]) => [plugin, method])).toEqual([
      ["factory", "get"],
      ["factory", "setEnabled"],
      ["factory", "startSpec"],
    ]);
  });
});
