import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type {
  ApplicationClient,
  RendererAutomationActionDraft,
  WorkflowDraft,
  WorkflowRecord,
  WorkflowTemplate,
} from "../bridge/index.js";
import { AutomationWorkflowRoles, copiedWorkflowRoles } from "./automation-workflow-roles.js";
import { emptyWorkflowClock } from "./workflow-activity.js";
import { WorkflowPlayer } from "./workflow-player.js";
import { fillScheduledTemplate, workflowTemplateFromRecord } from "./workflow-template-form.js";
import {
  WORKFLOW_COORDINATOR_OFF,
  type WorkflowWizardHost,
  withWorkflowRole,
  withWorkflowTasksAtOnce,
  workflowRoleChoice,
  workflowRoleSummary,
  workflowVerifierHint,
  workflowWizardActions,
} from "./workflow-wizard.js";
import { WorkflowAdvancedSettings, WorkflowStartSummary } from "./workflow-wizard-pages.js";

const flat = { name: "Build", instructions: "I", verify: "V", checks: [] };
const staged = { ...flat, id: "T1", stage: 1, lane: "Lane A" };
const draft = (extra: Partial<WorkflowDraft> = {}): WorkflowDraft => ({
  name: "Release",
  repositoryToken: crypto.randomUUID(),
  provider: "claude",
  tasks: [flat],
  repairs: 2,
  retries: 2,
  autoApprove: true,
  ...extra,
});
const providers = [
  { id: "claude", name: "Claude", ready: true },
  { id: "codex", name: "Codex", ready: true },
  { id: "gemini", name: "Gemini", ready: false },
];
const nameOf = (id: string | undefined) =>
  providers.find((provider) => provider.id === id)?.name ?? "None";

describe("workflow role choices", () => {
  it("shows the workflow's own provider, another provider, or off", () => {
    expect(workflowRoleChoice({}, "verifier")).toBe("");
    expect(workflowRoleChoice({ agents: { verifier: "codex" } }, "verifier")).toBe("codex");
    expect(workflowRoleChoice({ agents: { coordinator: "codex" } }, "coordinator")).toBe("codex");
    expect(workflowRoleChoice({ coordinator: false }, "coordinator")).toBe(
      WORKFLOW_COORDINATOR_OFF,
    );
  });

  it("changes one role and keeps the other", () => {
    const both = withWorkflowRole(
      withWorkflowRole(draft(), "verifier", "codex"),
      "coordinator",
      "gemini",
    );
    expect(both.agents).toEqual({ verifier: "codex", coordinator: "gemini" });
    expect(both.name).toBe("Release");
    // Back to the workflow's own provider.
    expect(withWorkflowRole(both, "verifier", "").agents).toEqual({ coordinator: "gemini" });
    expect(
      withWorkflowRole(draft({ agents: { verifier: "codex" } }), "verifier", ""),
    ).not.toHaveProperty("agents");
  });

  it("turns the coordinator off without a provider, and on again", () => {
    const off = withWorkflowRole(
      draft({ agents: { verifier: "codex", coordinator: "gemini" } }),
      "coordinator",
      WORKFLOW_COORDINATOR_OFF,
    );
    expect(off).toMatchObject({ agents: { verifier: "codex" }, coordinator: false });
    // Changing the verifier leaves the coordinator off.
    expect(withWorkflowRole(off, "verifier", "")).toMatchObject({ coordinator: false });
    expect(withWorkflowRole(off, "verifier", "")).not.toHaveProperty("agents");
    const on = withWorkflowRole(off, "coordinator", "codex");
    expect(on.agents).toEqual({ verifier: "codex", coordinator: "codex" });
    expect(on).not.toHaveProperty("coordinator");
    expect(withWorkflowRole(off, "coordinator", "")).not.toHaveProperty("coordinator");
  });

  it("keeps tasks at once between 1 and 4", () => {
    expect(withWorkflowTasksAtOnce(draft(), 2).maxParallel).toBe(2);
    expect(withWorkflowTasksAtOnce(draft(), 0).maxParallel).toBe(1);
    expect(withWorkflowTasksAtOnce(draft(), 9).maxParallel).toBe(4);
    expect(withWorkflowTasksAtOnce(draft(), 2.6).maxParallel).toBe(3);
    expect(withWorkflowTasksAtOnce(draft(), Number.NaN).maxParallel).toBe(4);
  });

  it("summarizes who verifies and, with stages, who coordinates and how much runs at once", () => {
    expect(workflowRoleSummary(draft(), nameOf)).toEqual([{ label: "Verifier", value: "Claude" }]);
    expect(
      workflowRoleSummary(draft({ agents: { verifier: "codex" }, maxParallel: 2 }), nameOf),
    ).toEqual([{ label: "Verifier", value: "Codex" }]);
    expect(workflowRoleSummary(draft({ tasks: [staged] }), nameOf)).toEqual([
      { label: "Verifier", value: "Claude" },
      { label: "Coordinator", value: "Claude" },
      { label: "Tasks at once", value: "4" },
    ]);
    expect(
      workflowRoleSummary(
        draft({ tasks: [staged], agents: { coordinator: "codex" }, maxParallel: 2 }),
        nameOf,
      ).slice(1),
    ).toEqual([
      { label: "Coordinator", value: "Codex" },
      { label: "Tasks at once", value: "2" },
    ]);
    expect(workflowRoleSummary(draft({ tasks: [staged], coordinator: false }), nameOf)[1]).toEqual({
      label: "Coordinator",
      value: "Off",
    });
  });

  it("suggests a second provider as verifier only when one is ready and none is chosen", () => {
    expect(workflowVerifierHint(draft(), providers)).toContain("different verifier");
    expect(workflowVerifierHint(draft({ agents: { verifier: "codex" } }), providers)).toBeNull();
    expect(workflowVerifierHint(draft(), providers.slice(0, 1))).toBeNull();
    // A provider that is not ready is no one to suggest.
    expect(
      workflowVerifierHint(draft(), [providers[0], providers[2]] as typeof providers),
    ).toBeNull();
  });
});

describe("workflow roles in the wizard", () => {
  const host = (initial: WorkflowDraft) => {
    const state = { draft: initial };
    const actions = () =>
      workflowWizardActions({
        draft: state.draft,
        change: (next: WorkflowDraft) => {
          state.draft = next;
        },
      } as unknown as WorkflowWizardHost);
    return { state, actions };
  };

  it("applies the role and limit edits to the draft", () => {
    const { state, actions } = host(draft({ tasks: [staged] }));
    actions().setVerifier({ target: { value: "codex" } });
    actions().setCoordinator({ target: { value: WORKFLOW_COORDINATOR_OFF } });
    actions().setTasksAtOnce({ target: { value: "2" } });
    expect(state.draft).toMatchObject({
      agents: { verifier: "codex" },
      coordinator: false,
      maxParallel: 2,
    });
  });

  it("offers the verifier always, and the coordinator and the limit for a plan with stages", () => {
    const actions = host(draft()).actions();
    const plain = renderToStaticMarkup(
      <WorkflowAdvancedSettings
        formId="form"
        draft={draft({ agents: { verifier: "codex" } })}
        providers={providers}
        actions={actions}
      />,
    );
    expect(plain).toContain("Verifier");
    expect(plain).toContain("Same as the workflow (Claude)");
    expect(plain).toMatch(/<option[^>]*value="codex"[^>]*selected=""[^>]*>Codex<\/option>/);
    expect(plain).toMatch(/<option[^>]*disabled=""[^>]*>Gemini \(connect in Providers\)<\/option>/);
    // The workflow's own provider is the first choice, not a second entry.
    expect(plain).not.toContain(">Claude</option>");
    expect(plain).not.toContain("Coordinator");
    expect(plain).not.toContain("Tasks at once");

    const withStages = renderToStaticMarkup(
      <WorkflowAdvancedSettings
        formId="form"
        draft={draft({ tasks: [staged], coordinator: false, maxParallel: 3 })}
        providers={providers}
        actions={actions}
      />,
    );
    expect(withStages).toContain("Coordinator");
    expect(withStages).toMatch(/<option[^>]*selected=""[^>]*>Off<\/option>/);
    expect(withStages).toContain("Tasks at once");
    expect(withStages).toContain("1 to 4");
    expect(withStages).toMatch(/<input[^>]*value="3"/);
    // Without a provider list the choice still names the default.
    expect(
      renderToStaticMarkup(<WorkflowAdvancedSettings draft={draft()} actions={actions} />),
    ).toContain(">Same as the workflow</option>");
  });

  it("shows the roles and the suggestion on Start", () => {
    const summary = (value: WorkflowDraft) =>
      renderToStaticMarkup(
        <WorkflowStartSummary
          formId="form"
          draft={value}
          repositoryLabel="/work/project"
          providerLabel="Claude"
          providers={providers}
        />,
      );
    const one = summary(draft());
    expect(one).toContain("<dt>Verifier</dt><dd>Claude</dd>");
    expect(one).toContain("You can choose a different verifier in Advanced settings.");
    expect(one).not.toContain("Coordinator");
    const roles = summary(
      draft({
        tasks: [staged],
        agents: { verifier: "codex", coordinator: "unlisted" },
        maxParallel: 2,
      }),
    );
    expect(roles).toContain("<dt>Verifier</dt><dd>Codex</dd>");
    // A provider that is no longer listed is shown by its ID.
    expect(roles).toContain("<dt>Coordinator</dt><dd>unlisted</dd>");
    expect(roles).toContain("<dt>Tasks at once</dt><dd>2</dd>");
    expect(roles).not.toContain("different verifier");
  });

  it("lists the roles in a workflow's details", () => {
    const record = {
      id: "workflow-1",
      name: "Release",
      repository: "/repo",
      worktree: "/repo-worktree",
      branch: "code60/release",
      baseline: "a".repeat(40),
      definition: { name: "Release", tasks: [] },
      state: "submitted",
      createdAt: "2026-12-08T12:00:00.000Z",
      snapshot: { status: "paused", tasks: [], accepted: [], attempts: [] },
    } as unknown as WorkflowRecord;
    const html = renderToStaticMarkup(
      <WorkflowPlayer
        api={{} as ApplicationClient}
        record={record}
        providerLabel="Claude"
        roles={[{ label: "Verifier", value: "Codex" }]}
        active
        polling={false}
        connected
        actionError=""
        activity={{ events: [], trimmed: false, clock: emptyWorkflowClock }}
        busy=""
        act={async () => true}
      />,
    );
    expect(html).toContain("<dt>Provider</dt><dd>Claude</dd>");
    expect(html).toContain("<dt>Verifier</dt><dd>Codex</dd>");
  });
});

describe("workflow roles in templates and scheduled jobs", () => {
  type WorkflowAction = Extract<RendererAutomationActionDraft, { type: "workflow" }>;
  const action = (extra: Partial<WorkflowAction> = {}): WorkflowAction => ({
    type: "workflow",
    provider: "claude",
    baseBranch: "main",
    tasks: [flat],
    repairs: 2,
    retries: 2,
    autoApprove: true,
    ...extra,
  });
  const definition = (extra: Partial<WorkflowDraft> = {}) => {
    const { repositoryToken: _token, ...rest } = draft(extra);
    return rest as WorkflowRecord["definition"];
  };
  /** Every element of a rendered tree, in order. */
  const elements = (node: ReactNode): ReactElement<Record<string, unknown>>[] => {
    if (Array.isArray(node)) return node.flatMap(elements);
    if (!node || typeof node !== "object" || !("props" in node)) return [];
    const element = node as ReactElement<Record<string, unknown>>;
    return [element, ...elements(element.props.children as ReactNode)];
  };

  it("saves a workflow's roles in a template made from it and fills them into a job", () => {
    const seed = workflowTemplateFromRecord(
      definition({ tasks: [staged], agents: { verifier: "codex" }, maxParallel: 2 }),
    );
    expect(seed.settings).toMatchObject({ agents: { verifier: "codex" }, maxParallel: 2 });
    // What does not apply to the workflow is not saved with its template.
    expect(
      workflowTemplateFromRecord(definition({ coordinator: false, maxParallel: 2 })).settings,
    ).toEqual({ repairs: 2, retries: 2, autoApprove: true });

    const template = {
      id: crypto.randomUUID(),
      revision: 1,
      createdAt: "2026-12-08T12:00:00.000Z",
      updatedAt: "2026-12-08T12:00:00.000Z",
      name: "Release",
      description: "",
      parameters: [],
      tasks: [flat],
      settings: {
        repairs: 1,
        retries: 1,
        autoApprove: false,
        agents: { verifier: "codex" },
        coordinator: false,
        maxParallel: 2,
      },
    } satisfies WorkflowTemplate;
    expect(fillScheduledTemplate(template, {})).toMatchObject({
      ok: true,
      settings: { agents: { verifier: "codex" }, coordinator: false, maxParallel: 2 },
    });
    const { settings: _settings, ...bare } = template;
    expect(fillScheduledTemplate(bare, {})).toMatchObject({ ok: true, settings: {} });
  });

  it("copies a saved workflow's roles into a job, without a provider the job may not use", () => {
    const saved = definition({
      tasks: [staged],
      agents: { verifier: "codex", coordinator: "gemini" },
      maxParallel: 2,
    });
    expect(copiedWorkflowRoles(saved, ["claude", "codex"])).toEqual({
      agents: { verifier: "codex" },
      coordinator: undefined,
      maxParallel: 2,
    });
    // Copying names every field, so it clears what the job held before.
    expect({
      ...action({ agents: { verifier: "codex" }, coordinator: false }),
      ...copiedWorkflowRoles(definition(), ["claude"]),
    }).toMatchObject({ agents: undefined, coordinator: undefined, maxParallel: undefined });
  });

  it("edits a scheduled job's roles", () => {
    const changes: WorkflowAction[] = [];
    const tree = (value: WorkflowAction) =>
      elements(
        AutomationWorkflowRoles({
          id: "job",
          action: value,
          agents: ["claude", "codex"],
          onAction: (next) => changes.push(next),
        }),
      );
    const change = (value: WorkflowAction, id: string, text: string) => {
      const field = tree(value).find((element) => element.props.id === id);
      if (!field) throw new Error(`No field ${id}`);
      (field.props.onChange as (event: { target: { value: string } }) => void)({
        target: { value: text },
      });
    };

    // A plan without stages has a verifier and nothing else to choose.
    expect(
      tree(action())
        .map((element) => element.props.id)
        .filter(Boolean),
    ).toEqual(["job-verifier"]);
    change(action(), "job-verifier", "codex");
    const stagedJob = action({ tasks: [staged] });
    change(stagedJob, "job-coordinator", WORKFLOW_COORDINATOR_OFF);
    change(stagedJob, "job-tasks-at-once", "2");
    expect(changes).toMatchObject([
      { agents: { verifier: "codex" } },
      { coordinator: false },
      { maxParallel: 2 },
    ]);

    const markup = renderToStaticMarkup(
      <AutomationWorkflowRoles
        id="job"
        action={action({ tasks: [staged], agents: { verifier: "codex" } })}
        agents={["claude", "codex"]}
        onAction={() => {}}
      />,
    );
    expect(markup).toContain("Same as the provider");
    expect(markup).toMatch(/<option[^>]*value="codex"[^>]*selected=""/);
    // The job's own provider is the first choice, not a second entry.
    expect(markup).not.toContain('value="claude"');
    expect(markup).toContain(">Off</option>");
    expect(markup).toContain("Tasks at once");
  });
});
