import {
  type ApplicationClient,
  isStagedWorkflow,
  WORKFLOW_PARALLEL_LIMIT,
  type WorkflowDraft,
  type WorkflowProviderOption,
  type WorkflowRecord,
  type WorkflowRepository,
  type WorkflowReview,
  type WorkflowRoleSettings,
  workflowRolePlan,
  workflowStageProblems,
} from "../bridge/index.js";

type Task = WorkflowDraft["tasks"][number];

/** The New workflow wizard pages, in order. */
export const workflowWizardSteps = [
  { label: "Setup" },
  { label: "Describe" },
  { label: "Tasks" },
  { label: "Start" },
] as const;

/** Started from a template, the Describe page gives way to the template's parameters. */
export const workflowTemplateWizardSteps = [
  { label: "Setup" },
  { label: "Parameters" },
  { label: "Tasks" },
  { label: "Start" },
] as const;

export type WorkflowWizardStep = 0 | 1 | 2 | 3;

export type WorkflowWizardState = {
  repositorySelected: boolean;
  providerSelected: boolean;
  tasks: readonly Task[];
  /** Set when the wizard runs a template: why its values are not acceptable yet, or null. */
  templateBlocker?: string | null;
};

const filled = (value: string) => value.trim().length > 0;

/** A task the backend will accept: every required field has text. */
export const workflowTaskComplete = (task: Task) =>
  filled(task.name) && filled(task.instructions) && filled(task.verify);

/** True once the description page has produced (or been given) any task content. */
export const workflowHasTaskContent = (tasks: readonly Task[]) =>
  tasks.some((task) => filled(task.name) || filled(task.instructions) || filled(task.verify));

/** Why the current page cannot continue (an empty string when nothing needs saying), or null when Next is available. */
export function workflowWizardBlocker(
  step: WorkflowWizardStep,
  state: WorkflowWizardState,
): string | null {
  switch (step) {
    case 0:
      if (!state.repositorySelected) return "Choose a repository to continue.";
      if (!state.providerSelected) return "Connect a provider to continue.";
      return null;
    case 1:
      if (state.templateBlocker !== undefined) return state.templateBlocker;
      return workflowHasTaskContent(state.tasks) ? null : "";
    case 2:
      if (!state.tasks.length) return "Add at least one task.";
      if (!state.tasks.every(workflowTaskComplete))
        return "Every task needs a name, instructions and verification criteria.";
      return workflowStageProblems(state.tasks).length
        ? "Fix the stage problems shown on the tasks to continue."
        : null;
    case 3:
      return null;
  }
}

/** The name sent for review: the operator's title, else the first task's name. */
export function workflowDisplayName(draft: Pick<WorkflowDraft, "name" | "tasks">) {
  const title = draft.name.trim();
  if (title) return title;
  const first = draft.tasks.find((task) => filled(task.name));
  return (first?.name.trim() ?? "Untitled workflow").slice(0, 160);
}

/**
 * Apply a provider-generated draft. A title the operator typed on the Setup
 * page wins over the generated one; otherwise the generated name is used.
 */
export function mergeGeneratedWorkflow(
  draft: WorkflowDraft,
  generated: Pick<WorkflowDraft, "name" | "tasks">,
  keepTitle: boolean,
): WorkflowDraft {
  return {
    ...draft,
    tasks: generated.tasks,
    name: keepTitle && filled(draft.name) ? draft.name : generated.name,
  };
}

/** A time limit for display: "No limit", "45 minutes", "2 hours 5 minutes". */
export function workflowTimeLimitLabel(minutes: number | undefined) {
  if (!minutes) return "No limit";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const part = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"}`;
  return [hours ? part(hours, "hour") : "", rest ? part(rest, "minute") : ""]
    .filter(Boolean)
    .join(" ");
}

export type WorkflowRoleName = "verifier" | "coordinator";
/** The Coordinator choice that turns the coordinator off. It can never be a provider's ID. */
export const WORKFLOW_COORDINATOR_OFF = ":off";

/** What a role's choice shows: empty for the workflow's own provider, a provider, or "off". */
export function workflowRoleChoice(settings: WorkflowRoleSettings, role: WorkflowRoleName): string {
  if (role === "coordinator" && settings.coordinator === false) return WORKFLOW_COORDINATOR_OFF;
  return settings.agents?.[role] ?? "";
}

/** The settings after a role's choice changes; every other field is kept. */
export function withWorkflowRole<T extends WorkflowRoleSettings>(
  settings: T,
  role: WorkflowRoleName,
  choice: string,
): T {
  const { agents, coordinator, ...rest } = settings;
  const off = role === "coordinator" ? choice === WORKFLOW_COORDINATOR_OFF : coordinator === false;
  const next: { verifier?: string; coordinator?: string } = {};
  for (const name of ["verifier", "coordinator"] as const) {
    const provider = name === role ? choice : agents?.[name];
    // A coordinator that is off has no provider.
    if (provider && provider !== WORKFLOW_COORDINATOR_OFF && !(name === "coordinator" && off))
      next[name] = provider;
  }
  return {
    ...rest,
    ...(Object.keys(next).length ? { agents: next } : {}),
    ...(off ? { coordinator: false } : {}),
  } as T;
}

/** The settings after "Tasks at once" changes; a value outside 1 to the limit is brought inside. */
export function withWorkflowTasksAtOnce<T extends WorkflowRoleSettings>(
  settings: T,
  value: number,
): T {
  const count = Number.isFinite(value) ? Math.round(value) : WORKFLOW_PARALLEL_LIMIT;
  return { ...settings, maxParallel: Math.min(WORKFLOW_PARALLEL_LIMIT, Math.max(1, count)) };
}

type RoleSubject = WorkflowRoleSettings &
  Pick<WorkflowDraft, "tasks"> & { provider?: string | undefined };

/** Who verifies and, for a plan with stages, who coordinates and how many tasks run at once. */
export function workflowRoleSummary(
  subject: RoleSubject,
  providerName: (id: string | undefined) => string,
): { label: string; value: string }[] {
  const staged = isStagedWorkflow(subject.tasks);
  const plan = workflowRolePlan(staged, subject.provider, subject);
  const rows = [
    { label: "Verifier", value: providerName(plan.agents?.verifier ?? subject.provider) },
  ];
  if (!staged) return rows;
  return [
    ...rows,
    {
      label: "Coordinator",
      value: plan.coordinator ? providerName(plan.agents?.coordinator ?? subject.provider) : "Off",
    },
    { label: "Tasks at once", value: String(plan.maxParallel ?? WORKFLOW_PARALLEL_LIMIT) },
  ];
}

/** A suggestion to let a second provider check the work, when one is ready and none is chosen. */
export function workflowVerifierHint(
  subject: RoleSubject,
  providers: readonly WorkflowProviderOption[],
): string | null {
  const plan = workflowRolePlan(isStagedWorkflow(subject.tasks), subject.provider, subject);
  if (plan.agents?.verifier || providers.filter((provider) => provider.ready).length < 2)
    return null;
  return "The same provider writes and checks the work. You can choose a different verifier in Advanced settings.";
}

/** Move focus for a newly shown page: the Describe prompt when it is available, else the wizard itself. */
export function focusWorkflowWizardPage(
  root: (Pick<ParentNode, "querySelector"> & { focus(): void }) | null,
  step: WorkflowWizardStep,
  providerReady: boolean,
) {
  const prompt =
    step === 1 && providerReady
      ? root?.querySelector<HTMLTextAreaElement>(".chat-composer-input")
      : null;
  (prompt ?? root)?.focus();
}

type Ref<T> = { current: T };

/** What the wizard's actions read and write; the form supplies its state, refs and setters. */
export interface WorkflowWizardHost {
  api: Pick<ApplicationClient, "workflow">;
  formId: string;
  draft: WorkflowDraft;
  step: WorkflowWizardStep;
  review: WorkflowReview | null;
  revision: Ref<number>;
  alive: Ref<boolean>;
  generation: Ref<string | null>;
  titleOwned: Ref<boolean>;
  change(next: WorkflowDraft): void;
  cancelDraft(): void;
  perform(operation: () => Promise<void>): unknown;
  setStep(step: WorkflowWizardStep): void;
  setError(message: string): void;
  setReview(review: WorkflowReview): void;
  setRepository(repository: WorkflowRepository): void;
  setAdvanced(open: boolean): void;
  onCreated(record: WorkflowRecord): void;
  /** The saved draft the wizard was opened from; the backend deletes it once the Workflow exists. */
  draftId?: string | undefined;
  /** Present when the wizard runs a template: fill it into the draft, then show the tasks. */
  fillTemplate?(replace: boolean): void;
}

type ValueEvent = { target: { value: string } };
type CheckEvent = { target: { checked: boolean } };

export type WorkflowWizardActions = ReturnType<typeof workflowWizardActions>;

/** Every operator action in the wizard, as plain functions over the host's current state. */
export function workflowWizardActions(host: WorkflowWizardHost) {
  const { api, formId, draft } = host;
  const go = (step: WorkflowWizardStep) => {
    // Leaving the Describe page abandons any draft still in flight.
    if (host.generation.current) host.cancelDraft();
    host.setError("");
    host.setStep(step);
  };
  /** Ask the backend to approve the current draft; null when an edit superseded it. */
  const requestReview = async () => {
    let next = draft;
    const name = workflowDisplayName(draft);
    if (name !== draft.name) {
      next = { ...draft, name };
      host.change(next);
    }
    const ticket = host.revision.current;
    const result = (await api.workflow({
      action: "review",
      formId,
      revision: ticket,
      draft: next,
    })) as WorkflowReview;
    if (!host.alive.current || host.revision.current !== ticket) return null;
    host.setReview(result);
    return result;
  };
  return {
    back: () => go(Math.max(0, host.step - 1) as WorkflowWizardStep),
    next: () => {
      if (host.step === 1 && host.fillTemplate) host.fillTemplate(false);
      else go(Math.min(3, host.step + 1) as WorkflowWizardStep);
    },
    replaceTemplateEdits: () => host.fillTemplate?.(true),
    keepTemplateEdits: () => go(2),
    writeTasks: () => go(2),
    review: () =>
      host.perform(async () => {
        if (await requestReview()) go(3);
      }),
    start: () =>
      host.perform(async () => {
        // Advanced settings invalidate the earlier approval, so review again first.
        const approval = host.review ?? (await requestReview());
        if (!approval || !host.alive.current) return;
        const record = (await api.workflow({
          action: "start",
          formId,
          revision: host.revision.current,
          approvalId: approval.approvalId,
          ...(host.draftId ? { draftId: host.draftId } : {}),
        })) as WorkflowRecord;
        if (host.alive.current) host.onCreated(record);
      }),
    chooseRepository: () =>
      host.perform(async () => {
        const choice = (await api.workflow({
          action: "pickRepository",
          formId,
        })) as WorkflowRepository | null;
        if (!host.alive.current || !choice) return;
        host.setRepository(choice);
        host.change({ ...draft, repositoryToken: choice.token });
      }),
    openAdvanced: () => host.setAdvanced(true),
    closeAdvanced: () => host.setAdvanced(false),
    setTitle: (event: ValueEvent) => {
      host.titleOwned.current = !!event.target.value.trim();
      host.change({ ...draft, name: event.target.value });
    },
    setProvider: (event: ValueEvent) =>
      host.change({ ...draft, provider: event.target.value || undefined }),
    setTasks: (tasks: Task[]) => host.change({ ...draft, tasks }),
    setRepairs: (event: ValueEvent) =>
      host.change({ ...draft, repairs: Number(event.target.value) }),
    setRetries: (event: ValueEvent) =>
      host.change({ ...draft, retries: Number(event.target.value) }),
    setTurnTimeout: (event: ValueEvent) =>
      host.change({ ...draft, turnTimeoutMinutes: Number(event.target.value) }),
    setWorkflowTimeout: (event: ValueEvent) =>
      host.change({ ...draft, workflowTimeoutMinutes: Number(event.target.value) }),
    setAutoApprove: (event: CheckEvent) =>
      host.change({ ...draft, autoApprove: event.target.checked }),
    setAskAtLimits: (event: CheckEvent) => {
      const { askAtLimits: _was, ...rest } = draft;
      host.change(event.target.checked ? { ...rest, askAtLimits: true } : rest);
    },
    setVerifier: (event: ValueEvent) =>
      host.change(withWorkflowRole(draft, "verifier", event.target.value)),
    setCoordinator: (event: ValueEvent) =>
      host.change(withWorkflowRole(draft, "coordinator", event.target.value)),
    setTasksAtOnce: (event: ValueEvent) =>
      host.change(withWorkflowTasksAtOnce(draft, Number(event.target.value))),
  };
}
