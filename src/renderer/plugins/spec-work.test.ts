import { describe, expect, it, vi } from "vitest";
import { specWork, taskSpecs, workflowSpec } from "./spec-work.js";

const identity = { projectId: "01900000-0000-4000-8000-000000000001", databaseEpoch: 1 };
const id = "01900000-0000-4000-8000-000000000002";
const client = (answer: (plugin: string, method: string) => unknown = () => ({})) => ({
  pluginCall: vi.fn(async (plugin: string, method: string) => answer(plugin, method)),
  workflow: vi.fn(),
  openWebLink: vi.fn(),
});

describe("specWork", () => {
  it("continues a spec, reads its Factory, and every spec's status for the list", async () => {
    const fake = client();
    const work = specWork(fake as never);
    await work.resume({ ...identity, taskId: id, revision: 2 });
    await work.factory(identity);
    await work.statuses({ databaseEpoch: identity.databaseEpoch });
    expect(fake.pluginCall.mock.calls).toEqual([
      ["factory", "resume", { ...identity, taskId: id, revision: 2 }],
      ["factory", "get", identity],
      ["tasks", "listAll", { databaseEpoch: identity.databaseEpoch }],
    ]);
    expect(fake.workflow).not.toHaveBeenCalled();
  });
});

describe("taskSpecs", () => {
  it("opens a row's spec on the Specs page and queues it with the Factory", async () => {
    const fake = client();
    const openSpec = vi.fn();
    const specs = taskSpecs(fake as never, openSpec);
    specs.open({ project: identity.projectId, specId: id });
    expect(openSpec).toHaveBeenCalledExactlyOnceWith(identity.projectId, id);
    await specs.queue({ ...identity, taskId: id, revision: 2 });
    expect(fake.pluginCall).toHaveBeenCalledExactlyOnceWith("factory", "queue", {
      ...identity,
      taskId: id,
      revision: 2,
    });
  });
});

describe("workflowSpec", () => {
  it("asks Specs which spec a workflow builds, in the open database", async () => {
    const fake = client(() => ({ projectId: identity.projectId, specId: id }));
    const workflowId = "01900000-0000-4000-8000-000000000009";
    await expect(workflowSpec(fake as never, 4, workflowId)).resolves.toEqual({
      projectId: identity.projectId,
      specId: id,
    });
    expect(fake.pluginCall).toHaveBeenCalledExactlyOnceWith("specs", "ofWorkflow", {
      databaseEpoch: 4,
      workflowId,
    });
  });
});
