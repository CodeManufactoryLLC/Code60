import { useEffect, useRef, useState } from "react";
import {
  type ApplicationClient,
  type PluginProjectRequest,
  type WorkflowDraft,
  type WorkflowDraftReply,
  type WorkflowProviderOption,
  type WorkflowRecord,
  type WorkflowRepository,
  type WorkflowReview,
  type WorkflowTemplate,
  workflowDefaults,
  workflowDraftReplySchema,
  workflowTemplateDefaults,
} from "../bridge/index.js";
import { randomId } from "./browser-platform.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { emptyWorkflowTask, WorkflowTaskEditor } from "./workflow-task-editor.js";
import {
  applyWorkflowTemplateFill,
  offerTemplateRepository,
  pinDraftRepository,
  pinProjectRepository,
  workflowTemplateSettings,
  workflowTemplateValuesBlocker,
} from "./workflow-template-form.js";
import {
  focusWorkflowWizardPage,
  mergeGeneratedWorkflow,
  type WorkflowWizardStep,
  workflowWizardActions,
  workflowWizardBlocker,
} from "./workflow-wizard.js";
import {
  WorkflowAdvancedSettings,
  WorkflowDescribePage,
  type WorkflowDraftMessage,
  WorkflowParametersPage,
  WorkflowSetupPage,
  WorkflowStartSummary,
  WorkflowWizardNav,
  WorkflowWizardProgress,
} from "./workflow-wizard-pages.js";

/**
 * New workflow wizard: Setup, Describe, Tasks, then Start (with optional advanced settings).
 * Started from a template, the Describe page is replaced by the template's parameters.
 */
export function WorkflowForm({
  api,
  initialDefinition,
  project,
  draftId,
  template,
  providers,
  defaultProvider,
  providerReady,
  active,
  onProvider,
  onCreated,
  onClose,
}: {
  api: ApplicationClient;
  /** A past workflow's definition, or only a name and tasks written elsewhere. */
  initialDefinition?:
    | (Partial<WorkflowRecord["definition"]> & Pick<WorkflowDraft, "name" | "tasks">)
    | undefined;
  /** The project whose repository this workflow must use (a spec's); the chooser is hidden. */
  project?: PluginProjectRequest | undefined;
  /** A saved draft this form opens: its repository is fixed, and starting removes the draft. */
  draftId?: string | undefined;
  template?: WorkflowTemplate | undefined;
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
  const root = useRef<HTMLElement>(null);
  const shown = useRef(false);
  const [step, setStep] = useState<WorkflowWizardStep>(0);
  const [draft, setDraft] = useState<WorkflowDraft>(() => ({
    name: "",
    repositoryToken: randomId(),
    ...(defaultProvider ? { provider: defaultProvider } : {}),
    tasks: [emptyWorkflowTask()],
    ...workflowDefaults(),
    ...workflowTemplateSettings(template),
    ...structuredClone(initialDefinition),
  }));
  const [values, setValues] = useState(() => workflowTemplateDefaults(template?.parameters ?? []));
  const rendered = useRef<string | null>(null);
  const [editsAtRisk, setEditsAtRisk] = useState(false);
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
  // Each page change moves focus to the wizard, except the Describe page,
  // whose prompt takes focus so the operator can start typing at once. The
  // wizard owns this move because the clicked Next button still holds focus.
  useEffect(() => {
    if (shown.current) focusWorkflowWizardPage(root.current, step, providerReady);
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
      if (alive.current) setError(errorMessage(cause, "Could not complete the workflow action."));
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
        setError(errorMessage(cause, "Could not create workflow draft"));
      }
      return false;
    } finally {
      if (alive.current && generation.current === requestId) {
        setGenerating(false);
        generation.current = null;
      }
    }
  };
  // A spec's plan runs in the spec's project: its repository is offered and fixed for this form.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Runs once per form for its project.
  useEffect(() => {
    if (project)
      void pinProjectRepository(api, formId, project, {
        alive,
        setRepository,
        setDraft,
        setError,
      });
    else if (draftId)
      void pinDraftRepository(api, formId, draftId, {
        alive,
        setRepository,
        setDraft,
        setError,
      });
  }, [api, formId]);
  // A template remembers the repository it last started in; offer it again without the chooser.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Runs once per form for its template.
  useEffect(() => {
    if (project || draftId) return;
    void offerTemplateRepository(api, formId, template).then((choice) => {
      if (!alive.current || !choice) return;
      // The backend keeps one choice per form, so the offered one is now the form's repository.
      setRepository(choice);
      setDraft((latest) => ({ ...latest, repositoryToken: choice.token }));
    });
  }, [api, formId, template?.id]);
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
    ...(template ? { templateBlocker: workflowTemplateValuesBlocker(template, values) } : {}),
  });
  const fillTemplate = (replace: boolean) => {
    if (template)
      applyWorkflowTemplateFill(
        {
          template,
          values,
          draft,
          rendered,
          titleOwned,
          setEditsAtRisk,
          setError,
          change,
          setStep,
        },
        replace,
      );
  };
  const setValue = (key: string, value: string) => {
    setEditsAtRisk(false);
    setValues((current) => ({ ...current, [key]: value }));
  };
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
    draftId,
    ...(template ? { fillTemplate } : {}),
  });
  const repositoryLabel = review?.repository ?? repository?.label;

  return (
    <section
      ref={root}
      tabIndex={-1}
      className="workflow-form workflow-wizard"
      aria-label="New workflow"
    >
      <WorkflowWizardProgress step={step} template={!!template} />
      <fieldset disabled={busy}>
        {step === 0 && (
          <WorkflowSetupPage
            formId={formId}
            repositoryLabel={repository?.label}
            repositoryBusy={!!repository?.busy}
            repositoryLocked={!!project || !!draftId}
            providers={providers}
            selectedProvider={selectedProvider}
            title={draft.name}
            actions={actions}
            onProvider={onProvider}
          />
        )}
        {step === 1 && template && (
          <WorkflowParametersPage
            formId={formId}
            template={template}
            values={values}
            editsAtRisk={editsAtRisk}
            actions={actions}
            onChange={setValue}
          />
        )}
        {step === 1 && !template && (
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
        {step === 2 && (
          <WorkflowTaskEditor tasks={draft.tasks} stages onChange={actions.setTasks} />
        )}
        {step === 3 && (
          <WorkflowStartSummary
            formId={formId}
            draft={review?.draft.template ? { ...draft, template: review.draft.template } : draft}
            repositoryLabel={repositoryLabel}
            providerLabel={providerLabel(draft.provider)}
            providers={providers}
            template={template}
          />
        )}
      </fieldset>
      {error && !advanced && <ErrorNotice message={error} />}
      {blocker && step > 0 && !error && <p className="workflow-wizard-hint">{blocker}</p>}
      <WorkflowWizardNav
        step={step}
        busy={busy}
        blocked={blocker !== null}
        template={!!template}
        actions={actions}
        onClose={onClose}
      />
      {advanced && active && (
        <WorkflowAdvancedSettings
          formId={formId}
          draft={draft}
          providers={providers}
          actions={actions}
        />
      )}
    </section>
  );
}
