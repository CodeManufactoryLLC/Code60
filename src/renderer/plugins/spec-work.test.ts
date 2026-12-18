import { describe, expect, it, vi } from "vitest";
import { lineRuns, specWork, taskSpecs, workflowFactoryItem, workflowSpec } from "./spec-work.js";

const identity = { projectId: "01900000-0000-4000-8000-000000000001", databaseEpoch: 1 };
const id = "01900000-0000-4000-8000-000000000002";
const client = (answer: (plugin: string, method: string) => unknown = () => ({})) => ({
  pluginCall: vi.fn(async (plugin: string, method: string) => answer(plugin, method)),
  workflow: vi.fn(),
  openWebLink: vi.fn(),
});

describe("specWork", () => {
  it("continues, queues and pulls a spec, reads its Factory, and every spec's status", async () => {
    const fake = client();
    const providers = [{ id: "claude", name: "Claude" }];
    const work = specWork(fake as never, providers);
    expect(work.providers).toBe(providers);
    await work.resume({ ...identity, taskId: id, revision: 2 });
    await work.queue({ ...identity, taskId: id, revision: 2 });
    await work.pullNow(identity);
    await work.factory(identity);
    await work.statuses({ databaseEpoch: identity.databaseEpoch });
    expect(fake.pluginCall.mock.calls).toEqual([
      ["factory", "resume", { ...identity, taskId: id, revision: 2 }],
      ["factory", "queue", { ...identity, taskId: id, revision: 2 }],
      ["factory", "pullNow", identity],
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
    expect(openSpec).toHaveBeenCalledExactlyOnceWith(identity.projectId, id, undefined);
    // Play on a draft's card opens the spec and has the page take its next step.
    specs.open({ project: identity.projectId, specId: id, play: true });
    expect(openSpec).toHaveBeenLastCalledWith(identity.projectId, id, true);
    await specs.queue({ ...identity, taskId: id, revision: 2 });
    expect(fake.pluginCall).toHaveBeenCalledExactlyOnceWith("factory", "queue", {
      ...identity,
      taskId: id,
      revision: 2,
    });
  });

  it("reads every spec, approves one and continues one for the line's play", async () => {
    const fake = client();
    const specs = taskSpecs(fake as never, vi.fn());
    await specs.summaries({ databaseEpoch: 1 });
    await specs.approve({ ...identity, id, revision: 3 });
    await specs.resume({ ...identity, taskId: id, revision: 2 });
    expect(fake.pluginCall.mock.calls).toEqual([
      ["specs", "listAll", { databaseEpoch: 1 }],
      ["specs", "approve", { ...identity, id, revision: 3 }],
      ["factory", "resume", { ...identity, taskId: id, revision: 2 }],
    ]);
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

describe("workflowFactoryItem", () => {
  const workflowId = "01900000-0000-4000-8000-000000000003";
  const specId = "01900000-0000-4000-8000-000000000004";
  const reader = (
    items: object[],
    spec: object | null = { projectId: identity.projectId, specId },
  ) =>
    client((plugin, method) => (plugin === "specs" && method === "ofWorkflow" ? spec : { items }));

  it("reads the Factory item of the build a workflow is", async () => {
    const fake = reader([
      { specId, workflowId: id, asked: false },
      { specId, workflowId, asked: true },
    ]);
    const read = workflowFactoryItem(fake as never, 1);
    expect(await read?.({ id: workflowId })).toEqual({ asked: true });
    expect(fake.pluginCall.mock.calls).toEqual([
      ["specs", "ofWorkflow", { databaseEpoch: 1, workflowId }],
      ["factory", "get", { databaseEpoch: 1, projectId: identity.projectId }],
    ]);
  });

  it("answers nothing without a database, a spec or the build's item", async () => {
    expect(workflowFactoryItem(client() as never, undefined)).toBeUndefined();
    expect(await workflowFactoryItem(reader([], null) as never, 1)?.({ id: workflowId })).toBe(
      undefined,
    );
    expect(
      await workflowFactoryItem(
        reader([{ specId, workflowId: id, asked: true }]) as never,
        1,
      )?.({
        id: workflowId,
      }),
    ).toBeUndefined();
  });
});

describe("lineRuns", () => {
  it("answers a build's question through the workflow service", async () => {
    const fake = client();
    const request = {
      action: "answer" as const,
      id,
      questionId: id,
      answer: "Back to Ready",
      choice: "ready",
    };
    await lineRuns(fake as never, 1)?.answer?.(request);
    expect(fake.workflow).toHaveBeenCalledExactlyOnceWith(request);
    expect(lineRuns(fake as never, undefined)).toBeUndefined();
  });
});
