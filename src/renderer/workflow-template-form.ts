import {
  type ApplicationClient,
  isStagedWorkflow,
  type PluginProjectRequest,
  parameterizeWorkflowTemplate,
  type RendererAutomationActionDraft,
  renderWorkflowTemplate,
  WORKFLOW_TEMPLATE_PARAMETER_LIMIT,
  type WorkflowDraft,
  type WorkflowDraftRecord,
  type WorkflowRecord,
  type WorkflowRepository,
  type WorkflowRequest,
  type WorkflowRoleSettings,
  type WorkflowTemplate,
  type WorkflowTemplateFields,
  type WorkflowTemplateParameter,
  type WorkflowTemplateUse,
  type WorkflowTemplateValues,
  workflowRoleSettings,
  workflowStageProblems,
  workflowTasksSignature,
  workflowTemplateDefaults,
  workflowTemplateFieldsSchema,
  workflowTemplateMatches,
  workflowTemplateParameterKey,
  workflowTemplateValueIssues,
} from "../bridge/index.js";
import { errorMessage } from "./error-message.js";
import { emptyWorkflowTask, workflowTaskNeeds } from "./workflow-task-list.js";

/** A template being written: the saved fields, not yet validated. */
export type WorkflowTemplateDraft = WorkflowTemplateFields;

export const emptyWorkflowTemplate = (): WorkflowTemplateDraft => ({
  name: "",
  description: "",
  parameters: [],
  tasks: [emptyWorkflowTask()],
});

/** The editable fields of a saved template, without its identity or timestamps. */
export function workflowTemplateDraft(template: WorkflowTemplate): WorkflowTemplateDraft {
  const { name, description, parameters, tasks, settings } = template;
  return structuredClone({
    name,
    description,
    parameters,
    tasks,
    ...(settings ? { settings } : {}),
  });
}

/** Start a template from a workflow that already ran: same tasks and settings, no parameters. */
export function workflowTemplateFromRecord(
  definition: WorkflowRecord["definition"],
): WorkflowTemplateDraft {
  const { turnTimeoutMinutes, workflowTimeoutMinutes } = definition;
  const roles = workflowRoleSettings(
    isStagedWorkflow(definition.tasks),
    definition.provider,
    definition,
  );
  return {
    name: definition.name,
    description: "",
    parameters: [],
    tasks: structuredClone(definition.tasks),
    settings: {
      repairs: definition.repairs,
      retries: definition.retries,
      autoApprove: definition.autoApprove,
      ...(turnTimeoutMinutes ? { turnTimeoutMinutes } : {}),
      ...(workflowTimeoutMinutes ? { workflowTimeoutMinutes } : {}),
      ...roles,
    },
  };
}

/** Why the template cannot be saved yet, as one sentence; null when it can. */
export function workflowTemplateBlocker(draft: WorkflowTemplateDraft): string | null {
  if (!draft.name.trim()) return "Give the template a name.";
  const incomplete = draft.tasks.findIndex((task) => workflowTaskNeeds(task));
  if (!draft.tasks.length) return "Add at least one task.";
  if (incomplete >= 0)
    return `Task ${incomplete + 1}: ${workflowTaskNeeds(draft.tasks[incomplete] ?? emptyWorkflowTask())}.`;
  if (workflowStageProblems(draft.tasks).length)
    return "Fix the stage problems shown on the tasks to save.";
  const keys = draft.parameters.map((parameter) => parameter.key);
  const duplicate = keys.find((key, index) => keys.indexOf(key) !== index);
  if (duplicate) return `Two parameters are named "${duplicate}".`;
  for (const parameter of draft.parameters) {
    const name = parameter.key || "(unnamed)";
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(parameter.key))
      return `Parameter name "${name}" must start with a letter and use only lowercase letters, digits and underscores.`;
    if (!parameter.label.trim()) return `Parameter "${name}" needs a label.`;
    if (parameter.type === "choice" && !parameter.options?.length)
      return `Parameter "${name}" needs at least one option.`;
  }
  const parsed = workflowTemplateFieldsSchema.safeParse(draft);
  return parsed.success ? null : "A field is longer than its limit.";
}

/** A new parameter with a name that is not taken; null when the template is full. */
export function addWorkflowTemplateParameter(
  parameters: readonly WorkflowTemplateParameter[],
): WorkflowTemplateParameter[] | null {
  if (parameters.length >= WORKFLOW_TEMPLATE_PARAMETER_LIMIT) return null;
  const key = workflowTemplateParameterKey(
    "value",
    parameters.map((parameter) => parameter.key),
  );
  return [...parameters, { key, label: "Value", type: "text", required: true }];
}

/** Replace one parameter, dropping fields its type no longer uses. */
export function updateWorkflowTemplateParameter(
  parameters: readonly WorkflowTemplateParameter[],
  index: number,
  patch: Partial<WorkflowTemplateParameter>,
): WorkflowTemplateParameter[] {
  return parameters.map((parameter, at) => {
    if (at !== index) return parameter;
    const next = { ...parameter, ...patch };
    if (next.type !== "choice") delete next.options;
    if (!next.default) delete next.default;
    if (!next.help) delete next.help;
    return next;
  });
}

/**
 * Keep each task's repeat pointing at a list parameter: follow a rename, and run the task once
 * again when its parameter is removed or stops being a list.
 */
export function keepWorkflowTemplateRepeats(
  tasks: WorkflowTemplateDraft["tasks"],
  parameters: readonly WorkflowTemplateParameter[],
  renamed?: [string, string],
): WorkflowTemplateDraft["tasks"] {
  const lists = new Set(
    parameters.filter((parameter) => parameter.type === "list").map((parameter) => parameter.key),
  );
  return tasks.map((task) => {
    if (task.repeat === undefined) return task;
    const { repeat, repeatTogether: _, ...once } = task;
    const key = renamed && repeat === renamed[0] ? renamed[1] : repeat;
    if (lists.has(key)) return { ...task, repeat: key };
    return once;
  });
}

/** The list parameters a task may repeat for, as select options. */
export const workflowTemplateLists = (parameters: readonly WorkflowTemplateParameter[]) =>
  parameters
    .filter((parameter) => parameter.type === "list" && parameter.key)
    .map((parameter) => ({ key: parameter.key, label: parameter.label.trim() || parameter.key }));

/** Choice options as typed in one field: comma-separated, trimmed, without repeats. */
export const workflowTemplateOptions = (text: string) => [
  ...new Set(
    text
      .split(",")
      .map((option) => option.trim())
      .filter(Boolean),
  ),
];

export type MakeParameterResult =
  | { ok: true; draft: WorkflowTemplateDraft; message: string }
  | { ok: false; message: string };

/** "Make parameter": swap every occurrence of the chosen text for a new placeholder. */
export function makeWorkflowTemplateParameter(
  draft: WorkflowTemplateDraft,
  literal: string,
  name: string,
): MakeParameterResult {
  const text = literal.trim();
  if (!text) return { ok: false, message: "Enter or select the text to turn into a parameter." };
  const taken = draft.parameters.map((parameter) => parameter.key);
  if (taken.length >= WORKFLOW_TEMPLATE_PARAMETER_LIMIT)
    return {
      ok: false,
      message: `A template holds at most ${WORKFLOW_TEMPLATE_PARAMETER_LIMIT} parameters.`,
    };
  const key = name.trim() || workflowTemplateParameterKey(text, taken);
  if (taken.includes(key)) return { ok: false, message: `A parameter named "${key}" exists.` };
  const result = parameterizeWorkflowTemplate(draft, text, key);
  if (!result)
    return {
      ok: false,
      message: /^[a-z][a-z0-9_]{0,39}$/.test(key)
        ? "That text does not appear in the template name or its tasks."
        : "Parameter names start with a letter and use lowercase letters, digits and underscores.",
    };
  const times = result.replaced === 1 ? "1 place" : `${result.replaced} places`;
  return {
    ok: true,
    draft: result.template,
    message: `Replaced the text in ${times} with {{${key}}}.`,
  };
}

export type WorkflowTemplateFill =
  | { kind: "issues"; message: string }
  /** The operator edited the filled-in tasks; ask before replacing that work. */
  | { kind: "confirm" }
  | { kind: "apply"; draft: WorkflowDraft; rendered: string };

/**
 * Leaving the Parameters page: fill the template into the draft. `rendered` is what the last fill
 * produced, so tasks that differ from it were edited by hand and are replaced only on request.
 */
export function fillWorkflowTemplate(input: {
  template: WorkflowTemplate;
  values: WorkflowTemplateValues;
  draft: WorkflowDraft;
  rendered: string | null;
  replace: boolean;
  keepTitle: boolean;
}): WorkflowTemplateFill {
  const { template, values, draft } = input;
  const result = renderWorkflowTemplate(template, values);
  if (!result.ok)
    return { kind: "issues", message: result.issues.map((issue) => issue.message).join(" ") };
  if (
    input.rendered !== null &&
    workflowTasksSignature(draft.tasks) !== input.rendered &&
    !input.replace
  )
    return { kind: "confirm" };
  const declared = new Set(template.parameters.map((parameter) => parameter.key));
  const use: WorkflowTemplateUse = {
    templateId: template.id,
    templateName: template.name,
    templateRevision: template.revision,
    values: Object.fromEntries(Object.entries(values).filter(([key]) => declared.has(key))),
    modified: false,
  };
  return {
    kind: "apply",
    rendered: workflowTasksSignature(result.tasks),
    draft: {
      ...draft,
      name: input.keepTitle && draft.name.trim() ? draft.name : result.name,
      tasks: result.tasks,
      template: use,
    },
  };
}

/** Why the Parameters page cannot continue; null when every value is acceptable. */
export function workflowTemplateValuesBlocker(
  template: WorkflowTemplate,
  values: WorkflowTemplateValues,
): string | null {
  return workflowTemplateValueIssues(template.parameters, values)[0]?.message ?? null;
}

/** The values a run used, labelled for the approval summary and filled with defaults. */
export function workflowTemplateValueRows(
  use: WorkflowTemplateUse,
  template: WorkflowTemplate | undefined,
): { label: string; value: string }[] {
  const parameters = template?.id === use.templateId ? template.parameters : [];
  const known = new Map(parameters.map((parameter) => [parameter.key, parameter]));
  return Object.entries(use.values).map(([key, value]) => ({
    label: known.get(key)?.label ?? key,
    value: value.trim() ? value : (known.get(key)?.default ?? ""),
  }));
}

/** Where a workflow came from, for the history table. */
export function workflowOriginLabel(record: Pick<WorkflowRecord, "origin" | "definition">) {
  const base =
    record.origin?.kind === "scheduled"
      ? "Scheduled"
      : record.origin?.kind === "chat"
        ? "Chat"
        : record.origin?.kind === "factory"
          ? "Factory"
          : "Manual";
  const use = record.definition.template;
  return use ? `${base}, from template ${use.templateName}` : base;
}

/** The draft settings a template supplies to a new workflow form. */
export function workflowTemplateSettings(
  template: WorkflowTemplate | undefined,
): Partial<WorkflowDraft> {
  return template?.settings ? structuredClone(template.settings) : {};
}

export type ScheduledTemplateFill =
  | {
      ok: true;
      tasks: WorkflowDraft["tasks"];
      template: WorkflowTemplateUse;
      settings: Partial<Pick<WorkflowDraft, "repairs" | "retries" | "autoApprove">> &
        WorkflowRoleSettings;
    }
  | { ok: false; message: string };

/** Fill a template into a scheduled job: concrete tasks plus the record of where they came from. */
export function fillScheduledTemplate(
  template: WorkflowTemplate,
  values: WorkflowTemplateValues,
): ScheduledTemplateFill {
  const result = renderWorkflowTemplate(template, values);
  if (!result.ok)
    return { ok: false, message: result.issues.map((issue) => issue.message).join(" ") };
  const { repairs, retries, autoApprove, agents, coordinator, maxParallel } =
    template.settings ?? {};
  return {
    ok: true,
    tasks: result.tasks,
    template: {
      templateId: template.id,
      templateName: template.name,
      templateRevision: template.revision,
      values: { ...values },
      modified: false,
    },
    settings: {
      ...(repairs === undefined ? {} : { repairs }),
      ...(retries === undefined ? {} : { retries }),
      ...(autoApprove === undefined ? {} : { autoApprove }),
      ...(agents === undefined ? {} : { agents: { ...agents } }),
      ...(coordinator === undefined ? {} : { coordinator }),
      ...(maxParallel === undefined ? {} : { maxParallel }),
    },
  };
}

/** How saved tasks relate to their template today, as one sentence; null when in step. */
export function workflowTemplateStanding(
  use: WorkflowTemplateUse,
  templates: readonly WorkflowTemplate[] | null,
  tasks: WorkflowDraft["tasks"],
): string | null {
  if (!templates) return null;
  const current = templates.find((template) => template.id === use.templateId);
  if (!current) return "The template has since been deleted.";
  if (current.revision > use.templateRevision)
    return "A newer revision of the template is available. Fill in the tasks again to apply it.";
  if (use.modified || !workflowTemplateMatches(current, use.values, tasks))
    return "The tasks were edited after the template was filled in.";
  return null;
}

type Ref<T> = { current: T };
type ValueEvent = { target: { value: string } };
type CheckEvent = { target: { checked: boolean } };
type Api = Pick<ApplicationClient, "workflow">;

/** What the template editor's actions read and write; the component supplies state and setters. */
export interface WorkflowTemplateEditorHost {
  api: Api;
  saved: WorkflowTemplate | undefined;
  draft: WorkflowTemplateDraft;
  literal: string;
  parameterName: string;
  busy: boolean;
  alive: Ref<boolean>;
  /** The text currently selected on the page, if any. */
  selection(): string;
  setDraft(next: WorkflowTemplateDraft): void;
  setLiteral(text: string): void;
  setParameterName(text: string): void;
  setNotice(text: string): void;
  setBusy(busy: boolean): void;
  setError(message: string): void;
  onSaved(template: WorkflowTemplate): void;
}

/** Every operator action in the template editor, as plain functions over the host's state. */
export function workflowTemplateEditorActions(host: WorkflowTemplateEditorHost) {
  const { draft } = host;
  /** `renamed` carries a parameter's old name so tasks repeating for it follow the rename. */
  const setParameters = (parameters: WorkflowTemplateParameter[], renamed?: [string, string]) =>
    host.setDraft({
      ...draft,
      parameters,
      tasks: keepWorkflowTemplateRepeats(draft.tasks, parameters, renamed),
    });
  const patch = (index: number, change: Partial<WorkflowTemplateParameter>) => {
    const old = draft.parameters[index]?.key;
    setParameters(
      updateWorkflowTemplateParameter(draft.parameters, index, change),
      old !== undefined && change.key !== undefined ? [old, change.key] : undefined,
    );
  };
  return {
    setName: (event: ValueEvent) => host.setDraft({ ...draft, name: event.target.value }),
    setDescription: (event: ValueEvent) =>
      host.setDraft({ ...draft, description: event.target.value }),
    setTasks: (tasks: WorkflowDraft["tasks"]) => host.setDraft({ ...draft, tasks }),
    /** Run task `index` once (empty value) or once for each item of the named list parameter. */
    setRepeat: (index: number) => (event: ValueEvent) =>
      host.setDraft({
        ...draft,
        tasks: draft.tasks.map((task, at) => {
          if (at !== index) return task;
          const { repeat: _, repeatTogether, ...once } = task;
          if (!event.target.value) return once;
          return {
            ...once,
            repeat: event.target.value,
            ...(repeatTogether ? { repeatTogether } : {}),
          };
        }),
      }),
    /** The copies of repeating task `index` run one after another (empty value) or together. */
    setRepeatTogether: (index: number) => (event: ValueEvent) =>
      host.setDraft({
        ...draft,
        tasks: draft.tasks.map((task, at) => {
          if (at !== index || task.repeat === undefined) return task;
          const { repeatTogether: _, ...sequence } = task;
          return event.target.value ? { ...sequence, repeatTogether: true } : sequence;
        }),
      }),
    setLiteral: (event: ValueEvent) => host.setLiteral(event.target.value),
    setParameterName: (event: ValueEvent) => host.setParameterName(event.target.value),
    /** The edits offered on one parameter row. */
    parameter: (index: number) => ({
      setKey: (event: ValueEvent) => patch(index, { key: event.target.value }),
      setLabel: (event: ValueEvent) => patch(index, { label: event.target.value }),
      setType: (event: ValueEvent) =>
        patch(index, { type: event.target.value as WorkflowTemplateParameter["type"] }),
      setOptions: (event: ValueEvent) =>
        patch(index, { options: workflowTemplateOptions(event.target.value) }),
      setDefault: (event: ValueEvent) => patch(index, { default: event.target.value }),
      setHelp: (event: ValueEvent) => patch(index, { help: event.target.value }),
      setRequired: (event: CheckEvent) => patch(index, { required: event.target.checked }),
      remove: () => setParameters(draft.parameters.filter((_, at) => at !== index)),
    }),
    addParameter: () => {
      const next = addWorkflowTemplateParameter(draft.parameters);
      if (next) setParameters(next);
    },
    /** Text selected in a task is captured on pointer down, before the button takes focus. */
    captureSelection: () => {
      const selected = host.selection().trim();
      if (selected) host.setLiteral(selected);
    },
    makeParameter: () => {
      const result = makeWorkflowTemplateParameter(draft, host.literal, host.parameterName);
      host.setNotice(result.message);
      if (!result.ok) return;
      host.setDraft(result.draft);
      host.setLiteral("");
      host.setParameterName("");
    },
    save: async () => {
      if (host.busy || workflowTemplateBlocker(draft)) return;
      host.setBusy(true);
      host.setError("");
      try {
        const result = (await host.api.workflow({
          action: "saveTemplate",
          ...(host.saved ? { id: host.saved.id } : {}),
          revision: host.saved?.revision ?? 0,
          template: draft,
        })) as WorkflowTemplate;
        if (host.alive.current) host.onSaved(result);
      } catch (cause) {
        if (host.alive.current) host.setError(errorMessage(cause, "Could not save the template."));
      } finally {
        if (host.alive.current) host.setBusy(false);
      }
    },
  };
}
export type WorkflowTemplateEditorActions = ReturnType<typeof workflowTemplateEditorActions>;

/** The saved templates, or why they could not be read. */
export async function readWorkflowTemplates(
  api: Api,
): Promise<{ templates: WorkflowTemplate[] } | { error: string }> {
  try {
    const result = (await api.workflow({ action: "templates" })) as {
      templates: WorkflowTemplate[];
    };
    return { templates: result.templates };
  } catch (cause) {
    return { error: errorMessage(cause, "Could not load workflow templates.") };
  }
}

/** The repository a template last started in, offered to this form; null when it has none. */
export async function offerTemplateRepository(
  api: Api,
  formId: string,
  template: WorkflowTemplate | undefined,
): Promise<WorkflowRepository | null> {
  if (!template?.lastRepositoryLabel) return null;
  try {
    return (await api.workflow({
      action: "templateRepository",
      formId,
      templateId: template.id,
    })) as WorkflowRepository | null;
  } catch {
    return null;
  }
}

/** What the Workflows page's list actions change; the page supplies its setters. */
/** Another page's tasks for the workflow wizard (a spec's plan), or a draft a chat saved. */
export interface WorkflowDraftRequest {
  draft: Pick<WorkflowDraft, "name" | "tasks"> & Partial<Omit<WorkflowDraft, "repositoryToken">>;
  nonce: number;
  /** Hears which workflow the person started from the draft. */
  created(record: WorkflowRecord): Promise<unknown>;
  /** The project whose repository the workflow must use; the wizard does not let it change. */
  project?: PluginProjectRequest | undefined;
  /** A saved draft: its repository is fixed, and the backend removes it once started. */
  draftId?: string;
}

/** The wizard request that opens a saved draft, pre-filled and fixed to its repository. */
export const workflowDraftSeed = (draft: WorkflowDraftRecord): WorkflowDraftRequest => ({
  draft: structuredClone(draft.definition),
  nonce: Date.now(),
  created: async () => {},
  draftId: draft.id,
});

/** Offer a saved draft's repository to this form and fix it there, or show why it cannot be. */
export async function pinDraftRepository(
  api: Api,
  formId: string,
  draftId: string,
  form: {
    alive: { current: boolean };
    setRepository(choice: WorkflowRepository): void;
    setDraft(update: (latest: WorkflowDraft) => WorkflowDraft): void;
    setError(message: string): void;
  },
): Promise<void> {
  try {
    const choice = (await api.workflow({
      action: "draftRepository",
      formId,
      draftId,
    })) as WorkflowRepository;
    if (!form.alive.current) return;
    form.setRepository(choice);
    form.setDraft((latest) => ({ ...latest, repositoryToken: choice.token }));
  } catch (cause) {
    if (form.alive.current)
      form.setError(errorMessage(cause, "Could not use the draft's project as the repository."));
  }
}

/**
 * Offer a project's repository to this form and fix it there: the backend resolves the project,
 * checks it is a Git repository root and refuses the chooser for the rest of the form.
 */
export async function offerProjectRepository(
  api: Api,
  formId: string,
  project: PluginProjectRequest,
): Promise<WorkflowRepository> {
  if (project.databaseEpoch === undefined) throw new Error("Connect to a database first.");
  return (await api.workflow({
    action: "projectRepository",
    formId,
    databaseEpoch: project.databaseEpoch,
    projectId: project.projectId,
  })) as WorkflowRepository;
}

/**
 * Offer the project's repository to the form and make it the form's repository, or show why it
 * cannot be used. Nothing changes once the form has closed.
 */
export async function pinProjectRepository(
  api: Api,
  formId: string,
  project: PluginProjectRequest,
  form: {
    alive: { current: boolean };
    setRepository(choice: WorkflowRepository): void;
    setDraft(update: (latest: WorkflowDraft) => WorkflowDraft): void;
    setError(message: string): void;
  },
): Promise<void> {
  try {
    const choice = await offerProjectRepository(api, formId, project);
    if (!form.alive.current) return;
    form.setRepository(choice);
    form.setDraft((latest) => ({ ...latest, repositoryToken: choice.token }));
  } catch (cause) {
    if (form.alive.current)
      form.setError(errorMessage(cause, "Could not use the spec's project as the repository."));
  }
}
/**
 * What another page asks of the Workflows page: open one workflow, open a saved draft in the
 * wizard (a chat's Open in Workflows), or the wizard with tasks.
 */
export type WorkflowPageRequest =
  | { id: string; nonce: number }
  | { draftId: string; nonce: number }
  | WorkflowDraftRequest;

export interface WorkflowsPageHost {
  /** Tasks another page wrote, seeding the wizard until it closes. */
  setSeed(seed: WorkflowDraftRequest | undefined): void;
  setActionError(message: string): void;
  setUsing(template: WorkflowTemplate | undefined): void;
  setCopied(record: WorkflowRecord | undefined): void;
  setCreating(creating: boolean): void;
  setEditing(editing: { saved?: WorkflowTemplate; initial: WorkflowTemplateDraft } | null): void;
  setView(view: number): void;
  setSelected(id: string | null): void;
  act(request: WorkflowRequest): unknown;
  refresh(): unknown;
  /** The saved draft with this id, read fresh; undefined once it was started or deleted. */
  findDraft?(draftId: string): Promise<WorkflowDraftRecord | undefined>;
}

/** Opening, closing and row actions of the Workflows page, as plain functions. */
export function workflowsPageActions(host: WorkflowsPageHost) {
  const open = (using: WorkflowTemplate | undefined, copied: WorkflowRecord | undefined) => {
    host.setUsing(using);
    host.setCopied(copied);
    host.setCreating(true);
  };
  const closeForm = () => {
    host.setCreating(false);
    host.setCopied(undefined);
    host.setUsing(undefined);
  };
  return {
    newWorkflow: () => open(undefined, undefined),
    closeForm,
    created: (record: WorkflowRecord, seed?: WorkflowDraftRequest) => {
      closeForm();
      host.setSeed(undefined);
      host.setSelected(record.id);
      // The workflow runs either way; only the other page's record of it can fail.
      seed
        ?.created(record)
        .catch((cause) =>
          host.setActionError(
            `The workflow started, but its source could not record it. ${errorMessage(cause, "Try again.")}`,
          ),
        );
    },
    requested: (request: WorkflowPageRequest) => {
      host.setEditing(null);
      host.setCopied(undefined);
      host.setUsing(undefined);
      if ("draftId" in request && !("draft" in request)) {
        const find = host.findDraft;
        if (!find) return;
        void find(request.draftId).then(
          (draft) => {
            if (!draft) {
              host.setActionError("That draft was started or deleted.");
              host.setView(1);
              return;
            }
            host.setSeed(workflowDraftSeed(draft));
            host.setSelected(null);
            host.setCreating(true);
          },
          (cause: unknown) => host.setActionError(errorMessage(cause, "Could not open the draft.")),
        );
        return;
      }
      if ("draft" in request) {
        host.setSeed(request);
        host.setSelected(null);
        host.setCreating(true);
        return;
      }
      host.setSeed(undefined);
      host.setCreating(false);
      host.setView(1);
      if ("id" in request) host.setSelected(request.id);
    },
    newTemplate: () => host.setEditing({ initial: emptyWorkflowTemplate() }),
    closeEditor: () => host.setEditing(null),
    templateSaved: () => {
      host.setEditing(null);
      host.setView(0);
      void host.refresh();
    },
    template: (template: WorkflowTemplate) => ({
      use: () => open(template, undefined),
      edit: () => host.setEditing({ saved: template, initial: workflowTemplateDraft(template) }),
      remove: () =>
        void host.act({ action: "deleteTemplate", id: template.id, revision: template.revision }),
    }),
    draft: (draft: WorkflowDraftRecord) => ({
      open: () => {
        host.setSeed(workflowDraftSeed(draft));
        host.setSelected(null);
        host.setCreating(true);
      },
      remove: () =>
        void host.act({ action: "deleteDraft", draftId: draft.id, revision: draft.revision }),
    }),
    record: (record: WorkflowRecord) => ({
      open: () => host.setSelected(record.id),
      copy: () => open(undefined, record),
      saveAsTemplate: () =>
        host.setEditing({ initial: workflowTemplateFromRecord(record.definition) }),
    }),
  };
}

type WorkflowAction = Extract<RendererAutomationActionDraft, { type: "workflow" }>;

/** Scheduled Jobs: the values to show when a template is chosen (the job's own, if it used it). */
export function chooseScheduledTemplate(
  templates: readonly WorkflowTemplate[],
  id: string,
  used: WorkflowTemplateUse | undefined,
): { chosen: string; values: Record<string, string> } {
  const next = templates.find((entry) => entry.id === id);
  if (!next) return { chosen: "", values: {} };
  return {
    chosen: next.id,
    values: workflowTemplateDefaults(
      next.parameters,
      next.id === used?.templateId ? used.values : {},
    ),
  };
}

/** Scheduled Jobs: the job action after "Fill in tasks", or why the values are not acceptable. */
export function fillScheduledAction(
  action: WorkflowAction,
  template: WorkflowTemplate,
  values: WorkflowTemplateValues,
): { action: WorkflowAction } | { error: string } {
  const filled = fillScheduledTemplate(template, values);
  if (!filled.ok) return { error: filled.message };
  return {
    action: { ...action, ...filled.settings, tasks: filled.tasks, template: filled.template },
  };
}

/** Editing a scheduled job's tasks by hand: they no longer match what the template produces. */
export function editScheduledTasks(
  action: WorkflowAction,
  tasks: WorkflowDraft["tasks"],
): WorkflowAction {
  return {
    ...action,
    tasks,
    ...(action.template ? { template: { ...action.template, modified: true } } : {}),
  };
}

/** What leaving the Parameters page needs from the wizard form. */
export interface WorkflowTemplateFillHost {
  template: WorkflowTemplate;
  values: WorkflowTemplateValues;
  draft: WorkflowDraft;
  rendered: Ref<string | null>;
  titleOwned: Ref<boolean>;
  setEditsAtRisk(risk: boolean): void;
  setError(message: string): void;
  change(next: WorkflowDraft): void;
  setStep(step: 2): void;
}

/** Fill the template into the wizard's draft and show the tasks, or say why not. */
export function applyWorkflowTemplateFill(host: WorkflowTemplateFillHost, replace: boolean) {
  const result = fillWorkflowTemplate({
    template: host.template,
    values: host.values,
    draft: host.draft,
    rendered: host.rendered.current,
    replace,
    keepTitle: host.titleOwned.current,
  });
  host.setEditsAtRisk(result.kind === "confirm");
  if (result.kind === "issues") host.setError(result.message);
  if (result.kind !== "apply") return;
  host.rendered.current = result.rendered;
  host.change(result.draft);
  host.setError("");
  host.setStep(2);
}
