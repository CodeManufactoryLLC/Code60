import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { type Spec, type SpecToolResult, specSchema } from "../../../bridge/index.js";
import { factoryStore } from "../factory/store.js";
import {
  HostPlugins,
  migratePlugins,
  PLUGIN_MIGRATIONS,
  type PluginHostPorts,
  sqliteStore,
} from "../index.js";
import { specStore } from "./store.js";

const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");

function memoryStore() {
  const db = new (sqlite().DatabaseSync)(":memory:");
  db.exec("CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const store = sqliteStore(db);
  migratePlugins(store, PLUGIN_MIGRATIONS);
  return store;
}

const identity = { projectId: randomUUID(), databaseEpoch: 1 };
const scope = { project: "/repo", epoch: 1 };

function host(overrides: Partial<PluginHostPorts> = {}, saved: Record<string, boolean> = {}) {
  const store = memoryStore();
  const changed = vi.fn();
  let clock = 0;
  const plugins = new HostPlugins({
    project: () => "/repo",
    knownProjects: () => [{ id: identity.projectId, path: "/repo" }],
    assertDatabase: () => undefined,
    write: (_epoch, operation) => operation(),
    storage: () => store,
    confirm: async () => true,
    now: () => new Date(Date.UTC(2026, 11, 6, 0, 0, clock++)).toISOString(),
    changed,
    switches: { read: async () => saved, write: async () => undefined },
    ...overrides,
  });
  const tool = async (name: string, args: unknown) =>
    (await plugins.specTool(name as never, args, scope)) as SpecToolResult;
  const approve = (spec: Spec, step: Spec extends never ? never : keyof Spec["steps"]) =>
    plugins.invoke("specs", "approve", { ...identity, id: spec.id, revision: spec.revision, step });
  return { plugins, store, changed, tool, approve };
}

const requirements = [
  {
    id: "REQ-1.1",
    title: "List waiting runs",
    section: "Inbox",
    text: "When a run waits, the app shall list it.",
  },
  {
    id: "REQ-2.1",
    title: "Alert on permission",
    section: "Alerts",
    text: "When an agent waits for permission, the app shall alert the user.",
  },
];
const design = {
  summary: "A store in core keeps the list.",
  sections: [
    { title: "Attention store", requirementIds: ["REQ-1.1"], body: "Builds from run events." },
  ],
};
const task = (id: string, lane: string, needs: string[] = []) => ({
  id,
  title: `Task ${id}`,
  lane,
  requirementIds: ["REQ-1.1"],
  needs,
  details: "",
});

describe("Specs", () => {
  it("finds the spec a workflow builds: the Factory's build, or a run a person started", async () => {
    const { plugins, store, tool } = host();
    const built = (await tool("code60_create_spec", { title: "Built", intent: "One." })).spec;
    const run = (await tool("code60_create_spec", { title: "Run", intent: "Two." })).spec;
    const ofWorkflow = (workflowId: string) =>
      plugins.invoke("specs", "ofWorkflow", { databaseEpoch: 1, workflowId });
    const [first, repair, manual] = [randomUUID(), randomUUID(), randomUUID()];
    factoryStore(store).saveItem(
      "/repo",
      { taskId: randomUUID(), specId: built.id, workflowId: repair, buildWorkflowId: first },
      "2026-12-06T00:00:00.000Z",
    );
    const saved = specStore(store).get("/repo", run.id);
    specStore(store).save("/repo", {
      ...saved,
      revision: saved.revision + 1,
      run: { workflowId: manual, revision: saved.revision + 1, startedAt: saved.updatedAt },
    });
    const at = { projectId: identity.projectId };
    expect(await ofWorkflow(first)).toEqual({ ...at, specId: built.id });
    expect(await ofWorkflow(repair)).toEqual({ ...at, specId: built.id });
    expect(await ofWorkflow(manual)).toEqual({ ...at, specId: run.id });
    expect(await ofWorkflow(randomUUID())).toBeNull();
    await expect(ofWorkflow("not a workflow")).rejects.toThrow();
  });

  it("names no spec for a workflow in a project the database no longer knows", async () => {
    const { plugins, store, tool } = host({ knownProjects: () => [] });
    const spec = (await tool("code60_create_spec", { title: "Gone", intent: "Old." })).spec;
    const workflowId = randomUUID();
    factoryStore(store).saveItem(
      "/repo",
      { taskId: randomUUID(), specId: spec.id, workflowId },
      "2026-12-06T00:00:00.000Z",
    );
    expect(
      await plugins.invoke("specs", "ofWorkflow", { databaseEpoch: 1, workflowId }),
    ).toBeNull();
  });

  it("walks a chat-written spec through every step with a person approving each one", async () => {
    const { plugins, tool, approve } = host();
    const created = await tool("code60_create_spec", {
      title: "Inbox alerts",
      intent: "Show every run that needs me in one inbox.",
    });
    expect(created.spec.steps).toMatchObject({
      intent: { status: "draft" },
      requirements: { status: "empty" },
    });
    expect(created.next).toContain("approve it on the Specs page");

    // The chat cannot skip ahead of the person.
    await expect(
      tool("code60_update_spec", { specId: created.spec.id, revision: 1, requirements }),
    ).rejects.toThrow("Requirements can be written only after Intent is approved");

    const intent = await approve(created.spec, "intent");
    expect(intent.steps.intent).toEqual({ status: "approved", approvedAt: expect.any(String) });
    const read = await tool("code60_read_spec", { specId: created.spec.id });
    expect(read.next).toBe(
      `Intent is approved. Write Requirements next with code60_update_spec, using revision ${intent.revision}.`,
    );

    const written = await tool("code60_update_spec", {
      specId: created.spec.id,
      revision: intent.revision,
      requirements,
    });
    expect(written.spec.steps.requirements.status).toBe("draft");
    const approvedRequirements = await approve(written.spec, "requirements");
    const withDesign = await tool("code60_update_spec", {
      specId: created.spec.id,
      revision: approvedRequirements.revision,
      design,
    });
    const approvedDesign = await approve(withDesign.spec, "design");
    const withPlan = await tool("code60_update_spec", {
      specId: created.spec.id,
      revision: approvedDesign.revision,
      plan: {
        stages: [
          { name: "Foundations", tasks: [task("T1", "Lane A"), task("T2", "Lane B")] },
          { name: "Build", tasks: [task("T3", "Lane A", ["T1", "T2"])] },
        ],
      },
    });
    const done = await approve(withPlan.spec, "plan");
    expect(Object.values(done.steps).map((step) => step.status)).toEqual([
      "approved",
      "approved",
      "approved",
      "approved",
    ]);
    expect((await tool("code60_read_spec", { specId: done.id })).next).toContain(
      "Every step is approved",
    );
    expect(await plugins.invoke("specs", "list", identity)).toMatchObject({
      specs: [{ id: done.id, title: "Inbox alerts", revision: done.revision }],
    });
    expect(plugins.revisions().specs).toBeGreaterThan(0);
  });

  it("saves the workflow that runs an approved plan and keeps it through later changes", async () => {
    const { plugins, store, changed, tool, approve } = host();
    const created = await tool("code60_create_spec", { title: "Inbox", intent: "One inbox." });
    const link = (spec: Spec, workflowId = randomUUID()) =>
      plugins.invoke("specs", "linkRun", {
        ...identity,
        id: spec.id,
        revision: spec.revision,
        workflowId,
      });
    await expect(link(created.spec)).rejects.toThrow("Approve every step first");

    let spec = await approve(created.spec, "intent");
    for (const [step, content] of [
      ["requirements", { requirements }],
      ["design", { design }],
      ["plan", { plan: { stages: [{ name: "Build", tasks: [task("T1", "Lane A")] }] } }],
    ] as const) {
      const written = await tool("code60_update_spec", {
        specId: spec.id,
        revision: spec.revision,
        ...content,
      });
      spec = await approve(written.spec, step);
    }
    const next = (await tool("code60_read_spec", { specId: spec.id })).next;
    expect(next).toContain("Add To Factory Queue");
    expect(next).toContain("Run Manually");
    expect(next).toContain("Do not do the plan's tasks yourself");
    const taskOf = () => plugins.invoke("specs", "task", { ...identity, id: spec.id });
    // Every step approved: the spec's task is Ready, to queue or to run.
    expect(await taskOf()).toMatchObject({ specId: spec.id, status: "ready", factoryOn: false });
    await expect(link({ ...spec, revision: spec.revision - 1 })).rejects.toThrow(
      "This spec changed after the plan was sent to a workflow",
    );

    changed.mockClear();
    const workflowId = randomUUID();
    const linked = await link(spec, workflowId);
    expect(linked.revision).toBe(spec.revision + 1);
    expect(linked.run).toEqual({
      workflowId,
      revision: linked.revision,
      startedAt: linked.updatedAt,
    });
    // Once for the spec and once for its task, which is now Running.
    expect(changed).toHaveBeenCalledTimes(2);
    expect(await taskOf()).toMatchObject({ status: "running" });
    expect(specStore(store).get("/repo", spec.id).run).toEqual(linked.run);
    expect((await tool("code60_read_spec", { specId: spec.id })).next).toContain(
      "started a workflow that runs the plan",
    );

    // A later change keeps the run, and its older revision shows the spec has moved on.
    const rewritten = await tool("code60_update_spec", {
      specId: spec.id,
      revision: linked.revision,
      plan: { stages: [{ name: "Build", tasks: [task("T1", "Lane B")] }] },
    });
    expect(rewritten.spec.run).toEqual(linked.run);
    expect(rewritten.spec.revision).toBeGreaterThan(linked.run?.revision ?? 0);
    // The run already started, so its task keeps Running until the workflow ends.
    expect(await taskOf()).toMatchObject({ status: "running" });
  });

  it("gives every spec a task that follows its approval", async () => {
    const { plugins, store, tool, approve } = host({}, { factory: true });
    const created = await tool("code60_create_spec", {
      title: "Inbox alerts",
      intent: "Show every run that needs me in one inbox.",
    });
    const tasks = async () => (await plugins.invoke("tasks", "list", identity)).tasks;
    // The chat's new spec is on the task list at once, named after the spec.
    expect(await tasks()).toMatchObject([
      { name: "Inbox alerts", specId: created.spec.id, status: "spec", position: 0 },
    ]);
    const taskOf = () => plugins.invoke("specs", "task", { ...identity, id: created.spec.id });
    expect(await taskOf()).toMatchObject({ status: "spec", factoryOn: false });

    let spec = await approve(created.spec, "intent");
    for (const [step, content] of [
      ["requirements", { requirements }],
      ["design", { design }],
    ] as const) {
      const written = await tool("code60_update_spec", {
        specId: spec.id,
        revision: spec.revision,
        ...content,
      });
      spec = await approve(written.spec, step);
    }
    // A step still waits, so the task stays in Spec.
    expect((await taskOf()).status).toBe("spec");
    const withPlan = await tool("code60_update_spec", {
      specId: spec.id,
      revision: spec.revision,
      plan: { stages: [{ name: "Build", tasks: [task("T1", "Lane A")] }] },
    });
    spec = await approve(withPlan.spec, "plan");
    expect(await taskOf()).toMatchObject({ status: "ready" });

    // The chat writes a step again: the task goes back to Spec for a person to approve.
    const rewritten = await tool("code60_update_spec", {
      specId: spec.id,
      revision: spec.revision,
      design: { ...design, summary: "A store in core keeps the list, newest first." },
    });
    expect(rewritten.spec.steps.design.status).toBe("draft");
    expect(await taskOf()).toMatchObject({ status: "spec" });

    // A spec saved without a task, as a damaged database might hold, has nothing to show.
    const orphan = randomUUID();
    store.run(
      "INSERT INTO code60_specs SELECT ?, project_path, 'Orphan', content, revision, created_at, updated_at FROM code60_specs WHERE id = ?",
      orphan,
      created.spec.id,
    );
    await expect(plugins.invoke("specs", "task", { ...identity, id: orphan })).rejects.toThrow(
      "This spec has no task",
    );
  });

  it("reopens later approved steps when the chat rewrites an earlier one", async () => {
    const { tool, approve } = host();
    const created = await tool("code60_create_spec", { title: "Alerts", intent: "Alert me." });
    const intent = await approve(created.spec, "intent");
    const written = await tool("code60_update_spec", {
      specId: intent.id,
      revision: intent.revision,
      requirements,
    });
    const approved = await approve(written.spec, "requirements");
    const rewritten = await tool("code60_update_spec", {
      specId: approved.id,
      revision: approved.revision,
      intent: "Alert me on the desktop.",
      title: "Desktop alerts",
    });
    expect(rewritten.spec.title).toBe("Desktop alerts");
    expect(rewritten.spec.steps.intent).toEqual({ status: "draft" });
    // Later steps with content are marked out of date; empty ones are left alone.
    expect(rewritten.spec.steps.requirements).toEqual({ status: "draft", outdated: true });
    expect(rewritten.spec.steps.design).toEqual({ status: "empty" });
    // The requirements stay as a draft to review again, not deleted.
    expect(rewritten.spec.requirements).toHaveLength(2);
    // Writing the step again clears the mark, and so does approving it as it is.
    const intentAgain = await approve(rewritten.spec, "intent");
    const rewrittenRequirements = await tool("code60_update_spec", {
      specId: intentAgain.id,
      revision: intentAgain.revision,
      requirements,
    });
    expect(rewrittenRequirements.spec.steps.requirements).toEqual({ status: "draft" });
    const again = await tool("code60_update_spec", {
      specId: intentAgain.id,
      revision: rewrittenRequirements.spec.revision,
      intent: "Alert me on the desktop and by email.",
    });
    const reapproved = await approve(await approve(again.spec, "intent"), "requirements");
    expect(reapproved.steps.requirements.outdated).toBeUndefined();
  });

  it("lets a resync write each out-of-date step in order while the earlier steps are drafts", async () => {
    const { tool, approve } = host();
    const created = await tool("code60_create_spec", { title: "Alerts", intent: "Alert me." });
    let spec = await approve(created.spec, "intent");
    spec = (
      await tool("code60_update_spec", { specId: spec.id, revision: spec.revision, requirements })
    ).spec;
    spec = await approve(spec, "requirements");
    spec = (await tool("code60_update_spec", { specId: spec.id, revision: spec.revision, design }))
      .spec;
    spec = await approve(spec, "design");
    const plan = { stages: [{ name: "Build", tasks: [task("T1", "Lane A")] }] };
    spec = (await tool("code60_update_spec", { specId: spec.id, revision: spec.revision, plan }))
      .spec;
    // The person changes the requirements; the design and the plan fall out of date.
    const changed = await tool("code60_update_spec", {
      specId: spec.id,
      revision: spec.revision,
      requirements: requirements.slice(0, 1),
    });
    expect(changed.next).toContain(
      `Design is out of date. If the person asked you to resync, write it again now with code60_update_spec, using revision ${changed.spec.revision}. Otherwise, ask the person`,
    );
    expect((await tool("code60_read_spec", { specId: spec.id })).next).toContain(
      "Requirements is a draft waiting for the person to approve it",
    );
    // The plan waits on the design, which is out of date too.
    await expect(
      tool("code60_update_spec", { specId: spec.id, revision: changed.spec.revision, plan }),
    ).rejects.toThrow("Write Design again first: it is out of date too.");
    const designed = await tool("code60_update_spec", {
      specId: spec.id,
      revision: changed.spec.revision,
      design,
    });
    expect(designed.spec.steps.design).toEqual({ status: "draft" });
    expect(designed.spec.steps.plan).toEqual({ status: "draft", outdated: true });
    expect(designed.next).toContain("Plan is out of date.");
    const planned = await tool("code60_update_spec", {
      specId: spec.id,
      revision: designed.spec.revision,
      plan,
    });
    expect(planned.spec.steps.plan).toEqual({ status: "draft" });
    expect(planned.next).not.toContain("out of date");
    // A step that is not out of date still waits for the person's approvals, and they approve in order.
    await expect(
      tool("code60_update_spec", { specId: spec.id, revision: planned.spec.revision, design }),
    ).rejects.toThrow("Design can be written only after Requirements is approved");
    await expect(approve(planned.spec, "design")).rejects.toThrow("Design cannot be approved yet");
  });

  it("refuses stale revisions from the chat and from the page", async () => {
    const { tool, approve } = host();
    const created = await tool("code60_create_spec", { title: "Alerts", intent: "Alert me." });
    const changed = await tool("code60_update_spec", {
      specId: created.spec.id,
      revision: 1,
      intent: "Alert me sooner.",
    });
    await expect(approve(created.spec, "intent")).rejects.toThrow(
      "The chat changed this spec. Review the latest version, then approve.",
    );
    await expect(
      tool("code60_update_spec", { specId: created.spec.id, revision: 1, intent: "Again." }),
    ).rejects.toThrow("This spec is at revision 2. Read it again with code60_read_spec and retry.");
    await expect(approve(changed.spec, "requirements")).rejects.toThrow(
      "Requirements cannot be approved yet",
    );
  });

  it("checks requirement references and stage order", async () => {
    const { tool, approve } = host();
    const created = await tool("code60_create_spec", { title: "Alerts", intent: "Alert me." });
    const intent = await approve(created.spec, "intent");
    const written = await tool("code60_update_spec", {
      specId: intent.id,
      revision: intent.revision,
      requirements,
    });
    const approved = await approve(written.spec, "requirements");
    await expect(
      tool("code60_update_spec", {
        specId: approved.id,
        revision: approved.revision,
        design: { ...design, sections: [{ ...design.sections[0], requirementIds: ["REQ-9"] }] },
      }),
    ).rejects.toThrow("The design names requirements the spec does not have: REQ-9");
    const withDesign = await tool("code60_update_spec", {
      specId: approved.id,
      revision: approved.revision,
      design,
    });
    const approvedDesign = await approve(withDesign.spec, "design");
    await expect(
      tool("code60_update_spec", {
        specId: approved.id,
        revision: approvedDesign.revision,
        plan: {
          stages: [{ name: "One", tasks: [task("T1", "Lane A"), task("T2", "Lane B", ["T1"])] }],
        },
      }),
    ).rejects.toThrow("T2 needs T1, which must be a task in an earlier stage");
    // Lanes are letters so a line of work keeps its lane across stages; topics are refused.
    await expect(
      tool("code60_update_spec", {
        specId: approved.id,
        revision: approvedDesign.revision,
        plan: { stages: [{ name: "One", tasks: [task("T1", "Lane A"), task("T2", "Inbox UI")] }] },
      }),
    ).rejects.toThrow('Name lanes Lane A, Lane B and so on, not by topic ("Inbox UI")');
    // Saved plans are read without the rule, so plans from before it still open.
    expect(
      specSchema.shape.plan.safeParse({
        stages: [{ name: "One", tasks: [task("T1", "Inbox UI")] }],
      }).success,
    ).toBe(true);
  });

  it("refuses requirements whose dependencies are missing, retired or circular", async () => {
    const { tool, approve } = host();
    const created = await tool("code60_create_spec", { title: "Alerts", intent: "Alert me." });
    const intent = await approve(created.spec, "intent");
    const [first, second] = requirements as [(typeof requirements)[0], (typeof requirements)[0]];
    const write = (list: unknown[]) =>
      tool("code60_update_spec", {
        specId: intent.id,
        revision: intent.revision,
        requirements: list,
      });
    await expect(write([first, { ...second, dependsOn: ["REQ-9"] }])).rejects.toThrow(
      "REQ-2.1 depends on REQ-9, which is not a requirement in this list",
    );
    await expect(write([{ ...first, dependsOn: ["REQ-1.1"] }, second])).rejects.toThrow(
      "REQ-1.1 cannot depend on itself",
    );
    await expect(
      write([
        { ...first, state: "retired" },
        { ...second, dependsOn: ["REQ-1.1"] },
      ]),
    ).rejects.toThrow("REQ-2.1 depends on REQ-1.1, which is retired");
    await expect(
      write([
        { ...first, dependsOn: ["REQ-2.1"] },
        { ...second, dependsOn: ["REQ-1.1"] },
      ]),
    ).rejects.toThrow(
      "These requirements depend on each other in a circle: REQ-1.1, REQ-2.1. Remove one dependency to break it.",
    );
    await expect(write([first, { ...second, dependsOn: ["REQ-1.1", "REQ-1.1"] }])).rejects.toThrow(
      "REQ-2.1 names a dependency more than once",
    );
    // Every problem is reported at once, so the chat can fix them in one write.
    const both = write([
      { ...first, dependsOn: ["REQ-1.1"] },
      { ...second, dependsOn: ["REQ-9"] },
    ]);
    await expect(both).rejects.toThrow(
      "REQ-1.1 cannot depend on itself. REQ-2.1 depends on REQ-9, which is not a requirement in this list.",
    );
    await expect(write([first, { ...second, state: "done" }])).rejects.toThrow(
      "Invalid spec request at requirements.1.state",
    );
    // A retired requirement may keep depending on another retired one, and a state is optional.
    const saved = await write([
      { ...first, state: "retired" },
      { ...second, state: "retired", dependsOn: ["REQ-1.1"] },
      { ...second, id: "REQ-3.1", state: "draft" },
      { ...second, id: "REQ-4.1", dependsOn: ["REQ-3.1"] },
    ]);
    expect(saved.spec.requirements.map((requirement) => requirement.state)).toEqual([
      "retired",
      "retired",
      "draft",
      undefined,
    ]);
    expect(saved.next).not.toContain("active requirements");
  });

  it("tells the chat what the design and the plan leave out, and still lets the person approve", async () => {
    const { tool, approve } = host();
    const created = await tool("code60_create_spec", { title: "Alerts", intent: "Alert me." });
    const intent = await approve(created.spec, "intent");
    const [first, second] = requirements as [(typeof requirements)[0], (typeof requirements)[0]];
    const written = await tool("code60_update_spec", {
      specId: intent.id,
      revision: intent.revision,
      requirements: [
        first,
        second,
        { ...second, id: "REQ-3.1", state: "draft" },
        { ...second, id: "REQ-4.1", state: "retired" },
      ],
    });
    // The chat is reminded of the open question before it asks for approval.
    expect(written.next).toContain(
      "These requirements are still open questions: REQ-3.1. Ask the person to answer them before they approve the requirements.",
    );
    const approved = await approve(written.spec, "requirements");
    // The design names REQ-1.1 only: REQ-2.1 is left out, and the open question is not counted.
    const withDesign = await tool("code60_update_spec", {
      specId: approved.id,
      revision: approved.revision,
      design: {
        ...design,
        sections: [{ ...design.sections[0], requirementIds: ["REQ-1.1", "REQ-4.1"] }],
      },
    });
    expect(withDesign.next).toContain(
      "The design covers no part of these active requirements: REQ-2.1. The design still names retired requirements: REQ-4.1.",
    );
    expect(withDesign.next).toContain("The person sees the same warnings on the Specs page.");
    // A warning never blocks the person.
    const approvedDesign = await approve(withDesign.spec, "design");
    expect(approvedDesign.steps.design.status).toBe("approved");
    const withPlan = await tool("code60_update_spec", {
      specId: approved.id,
      revision: approvedDesign.revision,
      plan: { stages: [{ name: "One", tasks: [task("T1", "Lane A")] }] },
    });
    expect(withPlan.next).toContain(
      "The plan covers no part of these active requirements: REQ-2.1.",
    );
    const read = await tool("code60_read_spec", { specId: approved.id });
    expect(read.next).toContain("The design covers no part of these active requirements: REQ-2.1.");
    expect(read.next).toContain("The plan covers no part of these active requirements: REQ-2.1.");
    expect(read.next).not.toContain("open questions");
    // New requirements leave the design and plan out of date, so their old gaps are not reported.
    const rewritten = await tool("code60_update_spec", {
      specId: approved.id,
      revision: withPlan.spec.revision,
      requirements: [first, second],
    });
    expect(rewritten.spec.steps.design.outdated).toBe(true);
    expect(rewritten.next).not.toContain("covers no part");
  });

  it("parses tool arguments and names the problem", async () => {
    const { tool } = host();
    const created = await tool("code60_create_spec", { title: "Alerts", intent: "Alert me." });
    await expect(
      tool("code60_update_spec", {
        specId: created.spec.id,
        revision: 1,
        intent: "One.",
        requirements,
      }),
    ).rejects.toThrow("Supply exactly one of intent, requirements, design or plan");
    await expect(tool("code60_create_spec", { title: "Two\nlines", intent: "x" })).rejects.toThrow(
      "Invalid spec request at title",
    );
  });

  it("deletes a spec and its task only after confirmation", async () => {
    let answer = false;
    const messages: string[] = [];
    const { plugins, tool } = host({
      confirm: async (_id, message) => {
        messages.push(message);
        return answer;
      },
    });
    const created = await tool("code60_create_spec", { title: "Alerts", intent: "Alert me." });
    expect(
      await plugins.invoke("specs", "delete", { ...identity, id: created.spec.id }),
    ).toBeNull();
    answer = true;
    expect(await plugins.invoke("specs", "delete", { ...identity, id: created.spec.id })).toEqual({
      deleted: true,
    });
    expect(messages).toEqual([
      'Delete the spec "Alerts" and its task? This cannot be undone.',
      'Delete the spec "Alerts" and its task? This cannot be undone.',
    ]);
    expect(await plugins.invoke("specs", "list", identity)).toEqual({ specs: [] });
    expect(await plugins.invoke("tasks", "list", identity)).toEqual({ tasks: [] });
  });

  it("keeps each project's specs apart and skips a damaged row in the list", async () => {
    const { plugins, store, tool } = host();
    await tool("code60_create_spec", { title: "Alerts", intent: "Alert me." });
    store.run(
      "INSERT INTO code60_specs VALUES (?, '/other', 'Other', '{}', 1, 'a', 'a')",
      randomUUID(),
    );
    store.run(
      "INSERT INTO code60_specs VALUES (?, '/repo', 'Broken', 'not json', 1, 'a', 'b')",
      randomUUID(),
    );
    const { specs } = await plugins.invoke("specs", "list", identity);
    expect(specs.map((spec) => spec.title)).toEqual(["Alerts"]);
  });

  it("lists every known project's specs newest first, naming each project by stored ID", async () => {
    const other = randomUUID();
    const assertDatabase = vi.fn();
    const { plugins, store, tool } = host({
      assertDatabase,
      knownProjects: () => [
        { id: identity.projectId, path: "/repo" },
        { id: other, path: "/other" },
      ],
    });
    const created = await tool("code60_create_spec", { title: "Alerts", intent: "Alert me." });
    const copy = (id: string, path: string, title: string, updatedAt: string) =>
      store.run(
        "INSERT INTO code60_specs SELECT ?, ?, ?, content, revision, created_at, ? FROM code60_specs WHERE id = ?",
        id,
        path,
        title,
        updatedAt,
        created.spec.id,
      );
    const newer = randomUUID();
    copy(newer, "/other", "Billing", "9999-01-01T00:00:00.000Z");
    // A project the database no longer knows, and a damaged row, are left out.
    copy(randomUUID(), "/forgotten", "Gone", "9999-01-02T00:00:00.000Z");
    store.run(
      "INSERT INTO code60_specs VALUES (?, '/repo', 'Broken', 'not json', 1, 'a', '9999-01-03')",
      randomUUID(),
    );
    const { specs } = await plugins.invoke("specs", "listAll", { databaseEpoch: 1 });
    expect(specs.map(({ id, title, projectId }) => ({ id, title, projectId }))).toEqual([
      { id: newer, title: "Billing", projectId: other },
      { id: created.spec.id, title: "Alerts", projectId: identity.projectId },
    ]);
    expect(assertDatabase).toHaveBeenCalledWith(1);
    await expect(plugins.invoke("specs", "listAll", identity)).rejects.toThrow();
  });

  it("answers chat tools even when Specs was switched off before it became part of the core", async () => {
    const { tool } = host({}, { specs: false });
    await expect(tool("code60_list_specs", {})).resolves.toBeDefined();
  });
});
