import { describe, expect, it, vi } from "vitest";
import type { Spec } from "../../bridge/index.js";
import { specWork, taskSpecs, workflowSpecs } from "./spec-work.js";

const identity = { projectId: "01900000-0000-4000-8000-000000000001", databaseEpoch: 1 };
const id = "01900000-0000-4000-8000-000000000002";
const approved = { status: "approved", approvedAt: "2026-12-08T10:00:00.000Z" } as const;
const ready = {
  id,
  title: "CSV export",
  intent: "Let people export rows.",
  requirements: [
    { id: "REQ-1", title: "Export", section: "Export", text: "When asked, the app shall export." },
  ],
  design: {
    summary: "One module writes the file.",
    sections: [{ title: "Writer", requirementIds: ["REQ-1"], body: "Stream rows to disk." }],
  },
  plan: {
    stages: [
      {
        name: "Build",
        tasks: [
          {
            id: "T1",
            title: "Write rows",
            lane: "Lane A",
            needs: [],
            requirementIds: ["REQ-1"],
            details: "Write each row.",
          },
        ],
      },
    ],
  },
  steps: { intent: approved, requirements: approved, design: approved, plan: approved },
  context: [],
  revision: 7,
  createdAt: "2026-12-08T09:00:00.000Z",
  updatedAt: "2026-12-08T10:00:00.000Z",
} satisfies Spec;

const client = (answer: (plugin: string, method: string) => unknown = () => ({})) => ({
  pluginCall: vi.fn(async (plugin: string, method: string) => answer(plugin, method)),
  workflow: vi.fn(),
  openWebLink: vi.fn(),
});

describe("specWork", () => {
  it("sends each spec action to its plugin, and reads every spec's status for the list", async () => {
    const fake = client();
    const work = specWork(fake as never);
    await work.queue({ ...identity, taskId: id, revision: 2 });
    await work.move({ ...identity, id, revision: 3, to: "ready" });
    await work.factory(identity);
    await work.statuses({ databaseEpoch: identity.databaseEpoch });
    expect(fake.pluginCall.mock.calls).toEqual([
      ["factory", "queue", { ...identity, taskId: id, revision: 2 }],
      ["tasks", "move", { ...identity, id, revision: 3, to: "ready" }],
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
    const specs = taskSpecs(fake as never, openSpec, vi.fn());
    specs.open({ project: identity.projectId, specId: id });
    expect(openSpec).toHaveBeenCalledExactlyOnceWith(identity.projectId, id);
    await specs.queue({ ...identity, taskId: id, revision: 2 });
    expect(fake.pluginCall).toHaveBeenCalledExactlyOnceWith("factory", "queue", {
      ...identity,
      taskId: id,
      revision: 2,
    });
  });

  it("opens the wizard with an approved plan and links the workflow it starts", async () => {
    const fake = client(() => ready);
    const start = vi.fn();
    await taskSpecs(fake as never, vi.fn(), start).run(identity, id);
    expect(fake.pluginCall).toHaveBeenCalledWith("specs", "get", { ...identity, id });
    expect(start).toHaveBeenCalledOnce();
    const [draft, created, project] = start.mock.calls[0] ?? [];
    expect(draft).toMatchObject({
      name: "CSV export",
      tasks: [{ id: "T1", name: "T1: Write rows" }],
    });
    expect(project).toEqual(identity);
    const workflowId = "01900000-0000-4000-8000-000000000009";
    await created({ id: workflowId });
    expect(fake.pluginCall).toHaveBeenLastCalledWith("specs", "linkRun", {
      ...identity,
      id,
      revision: 7,
      workflowId,
    });
  });

  it("says why a plan cannot run, and opens nothing", async () => {
    const draft = { ...ready, steps: { ...ready.steps, plan: { status: "draft" as const } } };
    const start = vi.fn();
    await expect(
      taskSpecs(client(() => draft) as never, vi.fn(), start).run(identity, id),
    ).rejects.toThrow("Approve every step first. Not approved: Plan.");
    expect(start).not.toHaveBeenCalled();
  });
});

describe("workflowSpecs", () => {
  it("asks Specs which spec a workflow builds, in the open database, and opens it", async () => {
    const fake = client(() => ({ projectId: identity.projectId, specId: id }));
    const openSpec = vi.fn();
    expect(workflowSpecs(fake as never, undefined, openSpec)).toBeUndefined();
    const specs = workflowSpecs(fake as never, 4, openSpec);
    const workflowId = "01900000-0000-4000-8000-000000000009";
    await expect(specs?.find(workflowId)).resolves.toEqual({
      projectId: identity.projectId,
      specId: id,
    });
    expect(fake.pluginCall).toHaveBeenCalledExactlyOnceWith("specs", "ofWorkflow", {
      databaseEpoch: 4,
      workflowId,
    });
    specs?.open(identity.projectId, id);
    expect(openSpec).toHaveBeenCalledExactlyOnceWith(identity.projectId, id);
  });
});
