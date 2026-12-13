import { describe, expect, it, vi } from "vitest";
import { specWork } from "./spec-work.js";

const identity = { projectId: "01900000-0000-4000-8000-000000000001", databaseEpoch: 1 };
const id = "01900000-0000-4000-8000-000000000002";

describe("specWork", () => {
  it("sends each spec action to its plugin, and shows the Factory page", async () => {
    const client = { pluginCall: vi.fn(async () => ({})), workflow: vi.fn() };
    const openFactory = vi.fn();
    const work = specWork(client as never, openFactory);
    await work.queue({ ...identity, taskId: id, revision: 2 });
    await work.move({ ...identity, id, revision: 3, to: "ready" });
    await work.factory(identity);
    work.openFactory();
    expect(client.pluginCall.mock.calls).toEqual([
      ["factory", "queue", { ...identity, taskId: id, revision: 2 }],
      ["tasks", "move", { ...identity, id, revision: 3, to: "ready" }],
      ["factory", "get", identity],
    ]);
    expect(openFactory).toHaveBeenCalledOnce();
    expect(client.workflow).not.toHaveBeenCalled();
  });
});
