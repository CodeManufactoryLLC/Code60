import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ApplicationClient, WorkflowDraft } from "../bridge/index.js";
import { WorkflowForm } from "./workflow-form.js";
import { offerProjectRepository, pinProjectRepository } from "./workflow-template-form.js";
import {
  focusWorkflowWizardPage,
  mergeGeneratedWorkflow,
  type WorkflowWizardHost,
  type WorkflowWizardStep,
  workflowDisplayName,
  workflowHasTaskContent,
  workflowTaskComplete,
  workflowTimeLimitLabel,
  workflowWizardActions,
  workflowWizardBlocker,
  workflowWizardSteps,
} from "./workflow-wizard.js";
import {
  WorkflowAdvancedSettings,
  WorkflowDescribePage,
  WorkflowSetupPage,
  WorkflowStartSummary,
  WorkflowWizardNav,
} from "./workflow-wizard-pages.js";

const task = (name: string, instructions = "Do it", verify = "Check it") => ({
  name,
  instructions,
  verify,
  checks: [],
});
const blank = task("", "", "");
const ready = { repositorySelected: true, providerSelected: true, tasks: [blank] };

describe("workflow wizard model", () => {
  it("names four pages in order", () => {
    expect(workflowWizardSteps.map((step) => step.label)).toEqual([
      "Setup",
      "Describe",
      "Tasks",
      "Start",
    ]);
  });

  it("requires a repository, then a provider, on Setup; the title is optional", () => {
    expect(workflowWizardBlocker(0, { ...ready, repositorySelected: false })).toBe(
      "Choose a repository to continue.",
    );
    expect(workflowWizardBlocker(0, { ...ready, providerSelected: false })).toBe(
      "Connect a provider to continue.",
    );
    expect(workflowWizardBlocker(0, ready)).toBeNull();
  });

  it("continues past Describe only once tasks have content", () => {
    // Blocked, with nothing to say about it.
    expect(workflowWizardBlocker(1, ready)).toBe("");
    expect(workflowWizardBlocker(1, { ...ready, tasks: [task("Parse", "", "")] })).toBeNull();
    expect(workflowHasTaskContent([blank, task("", "", "verify")])).toBe(true);
  });

  it("requires every task to be complete before review", () => {
    expect(workflowWizardBlocker(2, { ...ready, tasks: [] })).toBe("Add at least one task.");
    expect(workflowWizardBlocker(2, { ...ready, tasks: [task("A"), task("B", " ")] })).toMatch(
      /Every task needs/,
    );
    expect(workflowWizardBlocker(2, { ...ready, tasks: [task("A"), task("B")] })).toBeNull();
    expect(workflowWizardBlocker(3, ready)).toBeNull();
    expect(workflowTaskComplete(task("A", "x", " "))).toBe(false);
  });

  it("falls back from the title to the first named task", () => {
    expect(workflowDisplayName({ name: "  Mine ", tasks: [task("A")] })).toBe("Mine");
    expect(workflowDisplayName({ name: "", tasks: [blank, task(" Parse ")] })).toBe("Parse");
    expect(workflowDisplayName({ name: "", tasks: [blank] })).toBe("Untitled workflow");
    expect(workflowDisplayName({ name: "", tasks: [task("x".repeat(200))] })).toHaveLength(160);
  });

  it("describes time limits in hours and minutes", () => {
    expect(workflowTimeLimitLabel(undefined)).toBe("No limit");
    expect(workflowTimeLimitLabel(0)).toBe("No limit");
    expect(workflowTimeLimitLabel(1)).toBe("1 minute");
    expect(workflowTimeLimitLabel(45)).toBe("45 minutes");
    expect(workflowTimeLimitLabel(60)).toBe("1 hour");
    expect(workflowTimeLimitLabel(125)).toBe("2 hours 5 minutes");
  });

  it("keeps an operator title over a generated one", () => {
    const draft: WorkflowDraft = {
      name: "Mine",
      repositoryToken: crypto.randomUUID(),
      tasks: [blank],
      repairs: 2,
      retries: 2,
      autoApprove: true,
    };
    const generated = { name: "Generated", tasks: [task("A")] };
    expect(mergeGeneratedWorkflow(draft, generated, true)).toMatchObject({
      name: "Mine",
      tasks: generated.tasks,
      repairs: 2,
    });
    expect(mergeGeneratedWorkflow(draft, generated, false).name).toBe("Generated");
    expect(mergeGeneratedWorkflow({ ...draft, name: " " }, generated, true).name).toBe("Generated");
  });
});

it("opens on the Setup page with a step indicator and no advanced fields", () => {
  const markup = renderToStaticMarkup(
    <WorkflowForm
      api={{} as ApplicationClient}
      providers={[{ id: "claude", name: "Claude", ready: true }]}
      defaultProvider="claude"
      providerReady
      active={false}
      onProvider={() => {}}
      onCreated={() => {}}
      onClose={() => {}}
    />,
  );
  expect(markup).toContain('aria-label="New workflow"');
  expect(markup).toContain("cds--progress");
  for (const label of ["Setup", "Describe", "Tasks", "Start"]) expect(markup).toContain(label);
  expect(markup).toContain("Choose repository");
  expect(markup).toContain("Workflow title (optional)");
  expect(markup).toContain(">Next<");
  expect(markup).toContain(">Cancel<");
  expect(markup).not.toContain(">Back<");
  expect(markup).not.toContain("Repairs per worker");
  expect(markup).not.toContain("Start workflow</button>");
});

it("opens a spec's workflow without the repository chooser", () => {
  const markup = renderToStaticMarkup(
    <WorkflowForm
      api={{} as ApplicationClient}
      project={{ projectId: crypto.randomUUID(), databaseEpoch: 2 }}
      initialDefinition={{ name: "Spec plan", tasks: [task("Parse")] }}
      providers={[{ id: "claude", name: "Claude", ready: true }]}
      defaultProvider="claude"
      providerReady
      active={false}
      onProvider={() => {}}
      onCreated={() => {}}
      onClose={() => {}}
    />,
  );
  expect(markup).toContain("The spec&#x27;s project");
  expect(markup).not.toContain("Choose repository");
});

it("asks the backend for the spec's project repository by identity, never by choosing", async () => {
  const sent: unknown[] = [];
  const api = {
    workflow: async (request: unknown) => {
      sent.push(request);
      return { token: crypto.randomUUID(), label: "/work/spec-project" };
    },
  } as unknown as ApplicationClient;
  const formId = crypto.randomUUID();
  const projectId = crypto.randomUUID();
  await expect(
    offerProjectRepository(api, formId, { projectId, databaseEpoch: 4 }),
  ).resolves.toMatchObject({ label: "/work/spec-project" });
  await offerProjectRepository(api, formId, { projectPath: "/work/recent", databaseEpoch: 4 });
  expect(sent).toEqual([
    { action: "projectRepository", formId, databaseEpoch: 4, projectId },
    { action: "projectRepository", formId, databaseEpoch: 4, projectPath: "/work/recent" },
  ]);
  await expect(offerProjectRepository(api, formId, { projectId })).rejects.toThrow(
    "Connect to a database first.",
  );
  expect(sent).toHaveLength(2);
});

it("makes the spec's project the form's repository, or says why it cannot", async () => {
  const token = crypto.randomUUID();
  const choice = { token, label: "/work/spec-project" };
  const calls: string[] = [];
  let draft = { name: "Plan", repositoryToken: crypto.randomUUID() } as WorkflowDraft;
  const form = (alive = true) => ({
    alive: { current: alive },
    setRepository: (repository: { label: string }) => calls.push(`repository:${repository.label}`),
    setDraft: (update: (latest: WorkflowDraft) => WorkflowDraft) => {
      draft = update(draft);
    },
    setError: (message: string) => calls.push(`error:${message}`),
  });
  const project = { projectId: crypto.randomUUID(), databaseEpoch: 1 };
  const offering = { workflow: async () => choice } as unknown as ApplicationClient;
  await pinProjectRepository(offering, crypto.randomUUID(), project, form());
  expect(calls).toEqual(["repository:/work/spec-project"]);
  expect(draft.repositoryToken).toBe(token);

  calls.length = 0;
  await pinProjectRepository(offering, crypto.randomUUID(), project, form(false));
  const refusing = {
    workflow: async () => {
      throw new Error("Open the project first");
    },
  } as unknown as ApplicationClient;
  await pinProjectRepository(refusing, crypto.randomUUID(), project, form(false));
  expect(calls).toEqual([]);
  await pinProjectRepository(refusing, crypto.randomUUID(), project, form());
  expect(calls).toEqual(["error:Open the project first."]);
});

const review = (approvalId = crypto.randomUUID()) => ({
  approvalId,
  repository: "/work/project",
  draft: {} as WorkflowDraft,
});

/** A host whose state changes are recorded and whose API replies are scripted per action. */
function harness(
  overrides: Partial<WorkflowWizardHost> = {},
  replies: Record<string, (request: { action: string }) => unknown> = {},
) {
  const requests: { action: string; [key: string]: unknown }[] = [];
  const calls: string[] = [];
  const host: WorkflowWizardHost = {
    api: {
      workflow: async (request) => {
        requests.push(request as (typeof requests)[number]);
        return replies[request.action]?.(request) ?? null;
      },
    } as WorkflowWizardHost["api"],
    formId: crypto.randomUUID(),
    draft: {
      name: "",
      repositoryToken: crypto.randomUUID(),
      provider: "claude",
      tasks: [task("Parse")],
      repairs: 2,
      retries: 2,
      autoApprove: true,
    },
    step: 2,
    review: null,
    revision: { current: 0 },
    alive: { current: true },
    generation: { current: null },
    titleOwned: { current: false },
    change: (next) => {
      host.revision.current++;
      host.draft = next;
      calls.push(`change:${JSON.stringify(next)}`);
    },
    cancelDraft: () => calls.push("cancelDraft"),
    perform: (operation) => operation(),
    setStep: (step) => calls.push(`step:${step}`),
    setError: (message) => calls.push(`error:${message}`),
    setReview: (next) => calls.push(`review:${next.approvalId}`),
    setRepository: (repository) => calls.push(`repository:${repository.label}`),
    setAdvanced: (open) => calls.push(`advanced:${open}`),
    onCreated: (record) => calls.push(`created:${record.id}`),
    ...overrides,
  };
  return { host, requests, calls, actions: () => workflowWizardActions(host) };
}

describe("workflow wizard actions", () => {
  it("moves between pages, cancelling an in-flight draft only when one exists", () => {
    const quiet = harness({ step: 1 });
    quiet.actions().next();
    quiet.actions().back();
    quiet.actions().writeTasks();
    expect(quiet.calls).toEqual(["error:", "step:2", "error:", "step:0", "error:", "step:2"]);

    const drafting = harness({ step: 1, generation: { current: crypto.randomUUID() } });
    drafting.actions().back();
    expect(drafting.calls).toEqual(["cancelDraft", "error:", "step:0"]);
    expect(harness({ step: 0 }).actions().back()).toBeUndefined();
  });

  it("reviews with the first task's name when no title was given, then shows Start", async () => {
    const approval = review();
    const { actions, requests, calls, host } = harness({}, { review: () => approval });
    await actions().review();
    expect(requests).toEqual([
      expect.objectContaining({
        action: "review",
        revision: 1,
        draft: expect.objectContaining({ name: "Parse" }),
      }),
    ]);
    expect(host.draft.name).toBe("Parse");
    expect(calls.slice(1)).toEqual([`review:${approval.approvalId}`, "error:", "step:3"]);
  });

  it("drops a review that an edit superseded", async () => {
    const { actions, calls, host } = harness(
      { draft: { ...harness().host.draft, name: "Mine" } },
      {
        review: () => {
          host.revision.current++;
          return review();
        },
      },
    );
    await actions().review();
    expect(calls).toEqual([]);
  });

  it("starts with the existing approval", async () => {
    const approval = review();
    const record = { id: crypto.randomUUID() };
    const { actions, requests, calls } = harness(
      { review: approval, step: 3 },
      { start: () => record },
    );
    await actions().start();
    expect(requests).toEqual([
      expect.objectContaining({ action: "start", approvalId: approval.approvalId }),
    ]);
    expect(calls).toEqual([`created:${record.id}`]);
  });

  it("reviews again before starting after advanced settings changed", async () => {
    const approval = review();
    const record = { id: crypto.randomUUID() };
    const { actions, requests, calls } = harness(
      { step: 3, draft: { ...harness().host.draft, name: "Mine" } },
      { review: () => approval, start: () => record },
    );
    await actions().start();
    expect(requests.map((request) => request.action)).toEqual(["review", "start"]);
    expect(calls).toEqual([`review:${approval.approvalId}`, `created:${record.id}`]);
  });

  it("does not report a start after the form closed", async () => {
    const alive = { current: true };
    const approval = review();
    const { actions, calls } = harness(
      { step: 3, review: approval, alive },
      {
        start: () => {
          alive.current = false;
          return { id: "late" };
        },
      },
    );
    await actions().start();
    expect(calls).toEqual([]);
    alive.current = false;
    const stale = harness({ step: 3, alive }, { review: () => review() });
    await stale.actions().start();
    expect(stale.requests.map((request) => request.action)).toEqual(["review"]);
  });

  it("records a chosen repository and ignores a dismissed chooser", async () => {
    const token = crypto.randomUUID();
    const chosen = harness({ step: 0 }, { pickRepository: () => ({ token, label: "project" }) });
    await chosen.actions().chooseRepository();
    expect(chosen.calls[0]).toBe("repository:project");
    expect(chosen.host.draft.repositoryToken).toBe(token);

    const dismissed = harness({ step: 0 });
    await dismissed.actions().chooseRepository();
    expect(dismissed.calls).toEqual([]);
  });

  it("applies field edits and remembers whether the operator owns the title", () => {
    const { actions, host, calls } = harness({ step: 0 });
    actions().setTitle({ target: { value: "Mine" } });
    expect(host.titleOwned.current).toBe(true);
    actions().setTitle({ target: { value: " " } });
    expect(host.titleOwned.current).toBe(false);
    actions().setProvider({ target: { value: "" } });
    expect(host.draft.provider).toBeUndefined();
    actions().setTasks([task("A"), task("B")]);
    expect(host.draft.tasks).toHaveLength(2);
    actions().setRepairs({ target: { value: "5" } });
    actions().setRetries({ target: { value: "0" } });
    actions().setAutoApprove({ target: { checked: false } });
    actions().setTurnTimeout({ target: { value: "45" } });
    actions().setWorkflowTimeout({ target: { value: "120" } });
    expect(host.draft).toMatchObject({
      repairs: 5,
      retries: 0,
      autoApprove: false,
      turnTimeoutMinutes: 45,
      workflowTimeoutMinutes: 120,
    });
    actions().openAdvanced();
    actions().closeAdvanced();
    expect(calls.slice(-2)).toEqual(["advanced:true", "advanced:false"]);
  });

  it("focuses the prompt on Describe and the wizard elsewhere", () => {
    const focused: string[] = [];
    const prompt = { focus: () => focused.push("prompt") };
    const root = {
      querySelector: () => prompt,
      focus: () => focused.push("wizard"),
    } as unknown as ParentNode & { focus(): void };
    focusWorkflowWizardPage(root, 1, true);
    focusWorkflowWizardPage(root, 1, false);
    focusWorkflowWizardPage(root, 2, true);
    focusWorkflowWizardPage(null, 1, true);
    expect(focused).toEqual(["prompt", "wizard", "wizard"]);
  });
});

describe("workflow wizard pages", () => {
  const { actions, host } = harness();
  const providers = [
    { id: "claude", name: "Claude", ready: true },
    { id: "codex", name: "Codex", ready: false },
  ];

  it("renders Setup with ready and unavailable providers", () => {
    const setup = renderToStaticMarkup(
      <WorkflowSetupPage
        formId={host.formId}
        repositoryLabel="project"
        providers={providers}
        selectedProvider="claude"
        title="Mine"
        actions={actions()}
        onProvider={() => {}}
      />,
    );
    expect(setup).toContain("project");
    expect(setup).toContain("Codex (connect in Providers)");
    // A chosen repository shows its name with an inline "(change)" link instead of the chooser.
    expect(setup).toMatch(
      /workflow-repository-name">project<\/span><span>\(<button[^>]*>change<\/button>\)<\/span>/,
    );
    expect(setup).toContain('aria-label="Change repository"');
    expect(setup).not.toContain("Choose repository");
    expect(setup).not.toContain("Connect a provider");
    const none = renderToStaticMarkup(
      <WorkflowSetupPage
        formId={host.formId}
        repositoryLabel={undefined}
        providers={[]}
        selectedProvider=""
        title=""
        actions={actions()}
        onProvider={() => {}}
      />,
    );
    expect(none).toMatch(
      /workflow-repository-link[^>]*cds--btn--ghost|cds--btn--ghost[^>]*workflow-repository-link/,
    );
    expect(none).toMatch(/<svg class="carbon-icon"[^>]*>.*<\/svg>Choose repository/);
    expect(none).not.toContain("Change repository");
    expect(none).toContain("No verified provider");
    expect(none).toContain("Connect a provider");
  });

  it("shows a spec's project as the fixed repository, with no way to change it (#613)", () => {
    const locked = renderToStaticMarkup(
      <WorkflowSetupPage
        formId={host.formId}
        repositoryLabel="/work/spec-project"
        repositoryLocked
        providers={providers}
        selectedProvider="claude"
        title=""
        actions={actions()}
        onProvider={() => {}}
      />,
    );
    expect(locked).toContain('workflow-repository-name">/work/spec-project</span>');
    expect(locked).not.toContain("Change repository");
    expect(locked).not.toContain("Choose repository");
    const pending = renderToStaticMarkup(
      <WorkflowSetupPage
        formId={host.formId}
        repositoryLabel={undefined}
        repositoryLocked
        providers={providers}
        selectedProvider="claude"
        title=""
        actions={actions()}
        onProvider={() => {}}
      />,
    );
    expect(pending).toContain("The spec&#x27;s project");
    expect(pending).not.toContain("Choose repository");
  });

  it("renders the Describe conversation, drafting status and the no-provider path", () => {
    const props = {
      active: true,
      prompt: "",
      openLink: async () => true,
      onPrompt: () => {},
      onSend: async () => true,
      onStop: () => {},
      onProvider: () => {},
    };
    const chat = renderToStaticMarkup(
      <WorkflowDescribePage
        {...props}
        providerReady
        generating
        messages={[
          { id: "a", role: "user", text: "Fix parsing" },
          { id: "b", role: "assistant", text: "Prepared workflow draft" },
        ]}
      />,
    );
    expect(chat).toContain("Fix parsing");
    expect(chat).toContain("Prepared workflow draft");
    expect(chat).toContain("Drafting");
    expect(chat).toContain("Describe the workflow");
    const offline = renderToStaticMarkup(
      <WorkflowDescribePage {...props} providerReady={false} generating={false} messages={[]} />,
    );
    expect(offline).toContain("Connect a provider");
    expect(offline).not.toContain("Describe the workflow");
  });

  it("summarizes the approval facts and tasks on Start", () => {
    const summary = renderToStaticMarkup(
      <WorkflowStartSummary
        formId={host.formId}
        draft={{
          ...host.draft,
          autoApprove: false,
          turnTimeoutMinutes: 30,
          tasks: [task("A"), task("B")],
        }}
        repositoryLabel="/work/project"
        providerLabel="Claude"
      />,
    );
    for (const text of [
      "A",
      "B",
      "/work/project",
      "Claude",
      "Disabled",
      "2 / 2",
      "Agent turn timeout",
      "30 minutes",
      "No limit",
    ])
      expect(summary).toContain(text);
    expect(summary).toContain("Dedicated worktree; continues while the browser is closed");
  });

  it("offers the right buttons on each page", () => {
    const nav = (step: WorkflowWizardStep, busy = false) =>
      renderToStaticMarkup(
        <WorkflowWizardNav
          step={step}
          busy={busy}
          blocked={false}
          actions={actions()}
          onClose={() => {}}
        />,
      );
    expect(nav(0)).not.toContain(">Back<");
    expect(nav(1)).toContain("Write tasks myself");
    expect(nav(2)).toContain(">Next<");
    expect(nav(2, true)).toContain("Reviewing…");
    expect(nav(3)).toContain("Advanced settings");
    expect(nav(3)).toContain("Start workflow");
    expect(nav(3, true)).toContain("Starting…");
    expect(nav(3)).not.toContain(">Next<");
  });

  it("renders the advanced settings dialog", () => {
    const markup = renderToStaticMarkup(
      <WorkflowAdvancedSettings draft={host.draft} actions={actions()} />,
    );
    expect(markup).toContain("Advanced settings");
    expect(markup).toContain("Repairs per worker");
    expect(markup).toContain("Fresh-session retries");
    expect(markup).toContain("Agent turn timeout (minutes)");
    expect(markup).toContain("Workflow time limit (minutes)");
    expect(markup).toContain("0 for no limit");
    expect(markup).toContain("Automatically approve harness permissions");
  });
});
