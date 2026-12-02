import { useEffect, useRef, useState } from "react";
import {
  type ApplicationClient,
  type WorkflowDraft,
  type WorkflowDraftReply,
  type WorkflowProviderOption,
  type WorkflowRecord,
  type WorkflowRepository,
  type WorkflowReview,
  workflowDraftReplySchema,
} from "../bridge/index.js";
import { randomId } from "./browser-platform.js";
import { emptyWorkflowTask, WorkflowTaskEditor } from "./workflow-task-editor.js";
import {
  focusWorkflowWizardPage,
  mergeGeneratedWorkflow,
  type WorkflowWizardStep,
  workflowWizardActions,
  workflowWizardBlocker,
  workflowWizardSteps,
} from "./workflow-wizard.js";
import {
  WorkflowAdvancedSettings,
  WorkflowDescribePage,
  type WorkflowDraftMessage,
  WorkflowSetupPage,
  WorkflowStartSummary,
  WorkflowWizardNav,
  WorkflowWizardProgress,
} from "./workflow-wizard-pages.js";

/** New workflow wizard: Setup, Describe, Tasks, then Start (with optional advanced settings). */
export function WorkflowForm({
  api,
  initialDefinition,
  providers,
  defaultProvider,
  providerReady,
  active,
  onProvider,
  onCreated,
  onClose,
}: {
  api: ApplicationClient;
  initialDefinition?: WorkflowRecord["definition"] | undefined;
  providers: readonly WorkflowProviderOption[];
  defaultProvider: string | null;
  providerReady: boolean;
  active: boolean;
  onProvider(): void;
  onCreated(record: WorkflowRecord): void;
  onClose(): void;
}) {
  const [formId] = useState(() => randomId());
  const revision = useRef(0);
  const alive = useRef(true);
  const generation = useRef<string | null>(null);
  const titleOwned = useRef(!!initialDefinition?.name.trim());
  const heading = useRef<HTMLHeadingElement>(null);
  const root = useRef<HTMLElement>(null);
  const shown = useRef(false);
  const [step, setStep] = useState<WorkflowWizardStep>(0);
  const [draft, setDraft] = useState<WorkflowDraft>(() => ({
    name: "",
    repositoryToken: randomId(),
    ...(defaultProvider ? { provider: defaultProvider } : {}),
    tasks: [emptyWorkflowTask()],
    repairs: 2,
    retries: 2,
    autoApprove: true,
    ...structuredClone(initialDefinition),
  }));
  const [repository, setRepository] = useState<WorkflowRepository | null>(null);
  const [review, setReview] = useState<WorkflowReview | null>(null);
  const [messages, setMessages] = useState<WorkflowDraftMessage[]>([]);
  const [prompt, setPrompt] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const cancelDraft = () => {
    const requestId = generation.current;
    generation.current = null;
    setGenerating(false);
    void api
      .workflow({ action: "cancelDraft", formId, ...(requestId ? { requestId } : {}) })
      .catch(() => {});
  };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current = null;
      void api.workflow({ action: "disposeForm", formId }).catch(() => {});
    };
  }, [api, formId]);
  useEffect(() => {
    if (!active || !providerReady) {
      generation.current = null;
      setGenerating(false);
      void api.workflow({ action: "cancelDraft", formId }).catch(() => {});
    }
  }, [active, providerReady, api, formId]);
  // Each page change moves focus to its heading, except the Describe page,
  // whose prompt takes focus so the operator can start typing at once. The
  // wizard owns this move because the clicked Next button still holds focus.
  useEffect(() => {
    if (shown.current) focusWorkflowWizardPage(root.current, heading.current, step, providerReady);
    shown.current = true;
  }, [step, providerReady]);
  const change = (next: WorkflowDraft) => {
    revision.current++;
    setDraft(next);
    setReview(null);
    generation.current = null;
    setGenerating(false);
    void api.workflow({ action: "invalidate", formId, revision: revision.current }).catch(() => {});
  };
  const perform = async (operation: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (cause) {
      if (alive.current)
        setError(cause instanceof Error ? cause.message : "Workflow action failed");
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const generate = async (text: string) => {
    if (generation.current || !providerReady || !text.trim() || text.length > 16_000) return false;
    const requestId = randomId();
    const ticket = revision.current;
    const conversation = [...messages, { id: randomId(), role: "user" as const, text }].slice(-20);
    setMessages(conversation);
    setPrompt("");
    setError("");
    setGenerating(true);
    generation.current = requestId;
    try {
      const result = workflowDraftReplySchema.parse(
        await api.workflow({
          action: "draft",
          formId,
          revision: ticket,
          requestId,
          ...(repository ? { repositoryToken: repository.token } : {}),
          fields: { name: draft.name, tasks: draft.tasks },
          messages: conversation.map(({ role, text }) => ({ role, text })),
        }),
      ) as WorkflowDraftReply;
      if (!alive.current || generation.current !== requestId || revision.current !== ticket)
        return false;
      setMessages(
        [
          ...conversation,
          { id: randomId(), role: "assistant" as const, text: result.message },
        ].slice(-20),
      );
      if (result.draft) change(mergeGeneratedWorkflow(draft, result.draft, titleOwned.current));
      return true;
    } catch (cause) {
      if (alive.current && generation.current === requestId) {
        setMessages(messages);
        setPrompt((current) => current || text);
        setError(cause instanceof Error ? cause.message : "Could not create workflow draft");
      }
      return false;
    } finally {
      if (alive.current && generation.current === requestId) {
        setGenerating(false);
        generation.current = null;
      }
    }
  };
  useEffect(() => {
    if (!draft.provider && defaultProvider) {
      setDraft((current) =>
        current.provider ? current : { ...current, provider: defaultProvider },
      );
    }
  }, [draft.provider, defaultProvider]);
  const selectedProvider = draft.provider ?? defaultProvider ?? "";
  const readyProviders = providers.filter((p) => p.ready);
  const providerLabel = (id: string | undefined) => {
    if (!id) return "No verified provider";
    return providers.find((p) => p.id === id)?.name ?? id;
  };
  const blocker = workflowWizardBlocker(step, {
    repositorySelected: !!repository,
    providerSelected:
      providerReady && readyProviders.some((provider) => provider.id === selectedProvider),
    tasks: draft.tasks,
  });
  const actions = workflowWizardActions({
    api,
    formId,
    draft,
    step,
    review,
    revision,
    alive,
    generation,
    titleOwned,
    change,
    cancelDraft,
    perform,
    setStep,
    setError,
    setReview,
    setRepository,
    setAdvanced,
    onCreated,
  });
  const repositoryLabel = review?.repository ?? repository?.label;

  return (
    <section ref={root} className="workflow-form workflow-wizard" aria-label="New workflow">
      <WorkflowWizardProgress step={step} />
      <h2 ref={heading} tabIndex={-1} className="workflow-wizard-heading">
        {workflowWizardSteps[step].heading}
      </h2>
      <fieldset disabled={busy}>
        {step === 0 && (
          <WorkflowSetupPage
            formId={formId}
            repositoryLabel={repository?.label}
            providers={providers}
            selectedProvider={selectedProvider}
            title={draft.name}
            actions={actions}
            onProvider={onProvider}
          />
        )}
        {step === 1 && (
          <WorkflowDescribePage
            active={active}
            providerReady={providerReady}
            messages={messages}
            generating={generating}
            prompt={prompt}
            openLink={api.openWebLink}
            onPrompt={setPrompt}
            onSend={generate}
            onStop={cancelDraft}
            onProvider={onProvider}
          />
        )}
        {step === 2 && <WorkflowTaskEditor tasks={draft.tasks} onChange={actions.setTasks} />}
        {step === 3 && (
          <WorkflowStartSummary
            formId={formId}
            draft={draft}
            repositoryLabel={repositoryLabel}
            providerLabel={providerLabel(draft.provider)}
          />
        )}
      </fieldset>
      {error && !advanced && <p role="alert">{error}</p>}
      {blocker && step > 0 && !error && <p className="workflow-wizard-hint">{blocker}</p>}
      <WorkflowWizardNav
        step={step}
        busy={busy}
        blocked={!!blocker}
        actions={actions}
        onClose={onClose}
      />
      {advanced && active && <WorkflowAdvancedSettings draft={draft} actions={actions} />}
    </section>
  );
}
