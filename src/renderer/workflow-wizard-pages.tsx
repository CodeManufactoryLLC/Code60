import { ProgressIndicator, ProgressStep } from "@carbon/react";
import {
  type ApplicationClient,
  isStagedWorkflow,
  WORKFLOW_PARALLEL_LIMIT,
  type WorkflowDraft,
  type WorkflowProviderOption,
  type WorkflowTemplate,
  type WorkflowTemplateParameter,
  type WorkflowTemplateValues,
} from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";
import { Checkbox as CarbonCheckbox } from "./carbon/choices.js";
import { Select as CarbonSelect, TextInput as CarbonTextInput } from "./carbon/fields.js";
import { Textarea as CarbonTextArea } from "./carbon/textarea.js";
import { ChatComposer } from "./chat-composer.js";
import type { TimelineItem } from "./chat-timeline.js";
import { ChatTranscript } from "./chat-transcript.js";
import { Icon } from "./icons.js";
import { Modal } from "./modal.js";
import { workflowTaskPlace } from "./workflow-task-list.js";
import { workflowStagesLabel } from "./workflow-task-stages.js";
import { workflowTemplateValueRows } from "./workflow-template-form.js";
import {
  WORKFLOW_COORDINATOR_OFF,
  type WorkflowWizardActions,
  type WorkflowWizardStep,
  workflowDisplayName,
  workflowRoleChoice,
  workflowRoleSummary,
  workflowTemplateWizardSteps,
  workflowTimeLimitLabel,
  workflowVerifierHint,
  workflowWizardSteps,
} from "./workflow-wizard.js";

export type WorkflowDraftMessage = { id: string; role: "user" | "assistant"; text: string };

export function WorkflowWizardProgress({
  step,
  template = false,
}: {
  step: WorkflowWizardStep;
  template?: boolean;
}) {
  return (
    <ProgressIndicator
      className="workflow-wizard-progress"
      currentIndex={step}
      spaceEqually
      aria-label="New workflow steps"
    >
      {(template ? workflowTemplateWizardSteps : workflowWizardSteps).map((entry) => (
        <ProgressStep key={entry.label} label={entry.label} />
      ))}
    </ProgressIndicator>
  );
}

/** Page 1: repository and provider (required) and an optional title. */
export function WorkflowSetupPage({
  formId,
  repositoryLabel,
  repositoryBusy = false,
  repositoryLocked = false,
  providers,
  selectedProvider,
  title,
  actions,
  onProvider,
}: {
  formId: string;
  repositoryLabel: string | undefined;
  repositoryBusy?: boolean;
  /** The repository is a spec's project and cannot be changed here. */
  repositoryLocked?: boolean;
  providers: readonly WorkflowProviderOption[];
  selectedProvider: string;
  title: string;
  actions: WorkflowWizardActions;
  onProvider(): void;
}) {
  const ready = providers.some((provider) => provider.ready);
  return (
    <>
      <div className="workflow-actions">
        {repositoryLocked ? (
          <span className="workflow-repository-selected">
            <Icon name="source-control" />
            <span className="workflow-repository-name">
              {repositoryLabel ?? "The spec's project"}
            </span>
          </span>
        ) : repositoryLabel ? (
          <span className="workflow-repository-selected">
            <Icon name="source-control" />
            <span className="workflow-repository-name">{repositoryLabel}</span>
            <span>
              (
              <AppButton
                type="button"
                variant="quiet"
                className="workflow-repository-change"
                aria-label="Change repository"
                onClick={actions.chooseRepository}
              >
                change
              </AppButton>
              )
            </span>
          </span>
        ) : (
          <AppButton
            type="button"
            variant="quiet"
            className="workflow-repository-link"
            onClick={actions.chooseRepository}
          >
            <Icon name="source-control" />
            Choose repository
          </AppButton>
        )}
      </div>
      {repositoryBusy && (
        <p className="workflow-wizard-hint" role="status">
          Another workflow is active in this repository. This one can start once that one ends.
        </p>
      )}
      <div className="workflow-actions">
        <CarbonSelect
          id={`${formId}-provider`}
          labelText="Provider"
          value={selectedProvider}
          disabled={!ready}
          onChange={actions.setProvider}
        >
          {!ready && <option value="">No verified provider</option>}
          {providers.map((provider) => (
            <option key={provider.id} value={provider.id} disabled={!provider.ready}>
              {provider.ready ? provider.name : `${provider.name} (connect in Providers)`}
            </option>
          ))}
        </CarbonSelect>
        {!ready && (
          <AppButton type="button" onClick={onProvider}>
            Connect a provider
          </AppButton>
        )}
      </div>
      <div>
        <CarbonTextInput
          labelText={<>Workflow title (optional)</>}
          value={title}
          maxLength={160}
          onChange={actions.setTitle}
        />
      </div>
    </>
  );
}

/** Page 2: describe the workflow to the provider, which drafts editable tasks. */
export function WorkflowDescribePage({
  active,
  providerReady,
  messages,
  generating,
  prompt,
  openLink,
  onPrompt,
  onSend,
  onStop,
  onProvider,
}: {
  active: boolean;
  providerReady: boolean;
  messages: readonly WorkflowDraftMessage[];
  generating: boolean;
  prompt: string;
  openLink: ApplicationClient["openWebLink"];
  onPrompt(text: string): void;
  onSend(text: string): Promise<boolean>;
  onStop(): void;
  onProvider(): void;
}) {
  if (!providerReady)
    return (
      <div className="workflow-actions">
        <span>No verified provider</span>
        <AppButton type="button" onClick={onProvider}>
          Connect a provider
        </AppButton>
      </div>
    );
  const items: TimelineItem[] = messages.map((message, index) =>
    message.role === "user"
      ? {
          kind: "prompt",
          id: message.id,
          block: { key: message.id, type: "prompt", text: message.text },
        }
      : {
          kind: "reply",
          id: message.id,
          index,
          at: undefined,
          block: { key: message.id, type: "message", text: message.text },
        },
  );
  if (generating)
    items.push({
      kind: "status",
      id: "status",
      status: {
        state: "planning",
        label: "Drafting",
        active: true,
        detail: "Host activity: Drafting",
      },
    });
  return (
    <div className="workflow-draft-chat chat-surface" data-compact>
      <ChatTranscript
        scrollKey="workflow-draft"
        active={active}
        plain
        label="Workflow draft conversation"
        openLink={openLink}
        items={items}
        follow={messages.length}
      />
      <ChatComposer
        active={active}
        label="Describe the workflow"
        draft={prompt}
        onEdit={onPrompt}
        onSend={onSend}
        canSend={!generating}
        disabled={false}
        focus
        limit={16_000}
        stop={generating ? onStop : undefined}
      />
    </div>
  );
}

/** Page 2 when started from a template: one field per parameter. */
export function WorkflowParametersPage({
  formId,
  template,
  values,
  editsAtRisk,
  actions,
  onChange,
}: {
  formId: string;
  template: WorkflowTemplate;
  values: WorkflowTemplateValues;
  /** True when filling the template again would replace tasks the operator edited. */
  editsAtRisk: boolean;
  actions: Pick<WorkflowWizardActions, "replaceTemplateEdits" | "keepTemplateEdits">;
  onChange(key: string, value: string): void;
}) {
  return (
    <section aria-label="Template parameters" className="workflow-template-values">
      {template.description && <p>{template.description}</p>}
      {!template.parameters.length && <p>This template has no parameters. Choose Next.</p>}
      {template.parameters.map((parameter) => (
        <WorkflowParameterField
          key={parameter.key}
          id={`${formId}-parameter-${parameter.key}`}
          parameter={parameter}
          value={values[parameter.key] ?? ""}
          onChange={(value) => onChange(parameter.key, value)}
        />
      ))}
      {editsAtRisk && (
        <div className="workflow-template-notice" role="alert">
          <p>
            You edited the tasks after filling in this template. Filling it in again replaces those
            edits.
          </p>
          <div className="workflow-actions">
            <AppButton type="button" onClick={actions.keepTemplateEdits}>
              Keep my edits
            </AppButton>
            <AppButton type="button" variant="primary" onClick={actions.replaceTemplateEdits}>
              Replace my edits
            </AppButton>
          </div>
        </div>
      )}
    </section>
  );
}

export function WorkflowParameterField({
  id,
  parameter,
  value,
  onChange,
}: {
  id: string;
  parameter: WorkflowTemplateParameter;
  value: string;
  onChange(value: string): void;
}) {
  const label = parameter.required ? parameter.label : `${parameter.label} (optional)`;
  const change = (event: { target: { value: string } }) => onChange(event.target.value);
  if (parameter.type === "choice")
    return (
      <div>
        <CarbonSelect
          id={id}
          labelText={label}
          helperText={parameter.help}
          value={value}
          onChange={change}
        >
          <option value="">Choose…</option>
          {(parameter.options ?? []).map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </CarbonSelect>
      </div>
    );
  if (parameter.type === "multiline" || parameter.type === "list")
    return (
      <div>
        <CarbonTextArea
          id={id}
          labelText={label}
          hideLabel={false}
          helperText={
            parameter.type === "list"
              ? ["One item per line.", parameter.help].filter(Boolean).join(" ")
              : parameter.help
          }
          value={value}
          maxLength={16_000}
          onChange={change}
        />
      </div>
    );
  return (
    <div>
      <CarbonTextInput
        id={id}
        labelText={label}
        helperText={parameter.help}
        value={value}
        maxLength={16_000}
        onChange={change}
      />
    </div>
  );
}

/** Page 4: the facts the operator is about to approve. */
export function WorkflowStartSummary({
  formId,
  draft,
  repositoryLabel,
  providerLabel,
  providers = [],
  template,
}: {
  formId: string;
  draft: WorkflowDraft;
  repositoryLabel: string | undefined;
  providerLabel: string;
  /** The providers a role may use; the names shown for the verifier and the coordinator. */
  providers?: readonly WorkflowProviderOption[];
  template?: WorkflowTemplate | undefined;
}) {
  const use = draft.template;
  const providerName = (id: string | undefined) =>
    id === draft.provider || !id
      ? providerLabel
      : (providers.find((provider) => provider.id === id)?.name ?? id);
  const hint = workflowVerifierHint(draft, providers);
  const stages = workflowStagesLabel(draft.tasks);
  return (
    <section aria-label="Workflow approval" className="workflow-review">
      <dl>
        <dt>Workflow</dt>
        <dd>{workflowDisplayName(draft)}</dd>
        {use && (
          <>
            <dt>Template</dt>
            <dd>
              {use.templateName}
              {use.modified && " (tasks edited after filling in)"}
            </dd>
            {workflowTemplateValueRows(use, template).map((row) => (
              <div key={row.label} className="workflow-review-value">
                <dt>{row.label}</dt>
                <dd>{row.value || "(empty)"}</dd>
              </div>
            ))}
          </>
        )}
        <dt>Repository</dt>
        <dd>{repositoryLabel}</dd>
        <dt>Baseline</dt>
        <dd>Current saved files</dd>
        {stages && (
          <>
            <dt>Stages</dt>
            <dd>{stages}</dd>
          </>
        )}
        <dt>Execution</dt>
        <dd>
          {stages
            ? "Each lane works in its own copy of the project. Accepted work is merged into one branch for review. Continues while the browser is closed."
            : "Dedicated worktree; continues while the browser is closed"}
        </dd>
        <dt>Provider</dt>
        <dd>{providerLabel}</dd>
        {workflowRoleSummary(draft, providerName).map((row) => (
          <div key={row.label} className="workflow-review-value">
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
        <dt>Automatic permission approvals</dt>
        <dd>{draft.autoApprove ? "Enabled" : "Disabled"}</dd>
        <dt>When a limit is reached</dt>
        <dd>{draft.askAtLimits ? "Ask me" : "The workflow decides"}</dd>
        <dt>Repairs / retries</dt>
        <dd>
          {draft.repairs} / {draft.retries}
        </dd>
        <dt>Agent turn timeout</dt>
        <dd>{workflowTimeLimitLabel(draft.turnTimeoutMinutes)}</dd>
        <dt>Workflow time limit</dt>
        <dd>{workflowTimeLimitLabel(draft.workflowTimeoutMinutes)}</dd>
      </dl>
      {hint && <p className="workflow-wizard-hint">{hint}</p>}
      <ol className="workflow-review-tasks">
        {draft.tasks.map((task, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: Reviewed task indices are immutable and task names may repeat.
          <li key={`${formId}-review-${index}`}>
            <details>
              <summary>
                {stages ? (
                  <span>
                    {task.name}
                    <span className="workflow-review-place">{workflowTaskPlace(task)}</span>
                  </span>
                ) : (
                  task.name
                )}
              </summary>
              <h4>Implementation instructions</h4>
              <p className="workflow-review-text">{task.instructions}</p>
              <h4>Verification criteria</h4>
              <p className="workflow-review-text">{task.verify}</p>
              <h4>Check commands</h4>
              {task.checks.length ? (
                <pre className="workflow-task-commands">{task.checks.join("\n")}</pre>
              ) : (
                <p>None</p>
              )}
            </details>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Cancel on the left; Back and the page's forward actions on the right. */
export function WorkflowWizardNav({
  step,
  busy,
  blocked,
  template = false,
  actions,
  onClose,
}: {
  step: WorkflowWizardStep;
  busy: boolean;
  blocked: boolean;
  /** Started from a template: the tasks come from its parameters, not a description. */
  template?: boolean;
  actions: WorkflowWizardActions;
  onClose(): void;
}) {
  return (
    <div className="workflow-wizard-nav">
      <AppButton type="button" variant="quiet" disabled={busy} onClick={onClose}>
        Cancel
      </AppButton>
      <span className="workflow-wizard-spacer" />
      {step > 0 && (
        <AppButton type="button" variant="secondary" disabled={busy} onClick={actions.back}>
          Back
        </AppButton>
      )}
      {step === 1 && !template && (
        <AppButton type="button" disabled={busy} onClick={actions.writeTasks}>
          Write tasks myself
        </AppButton>
      )}
      {step < 3 && (
        <AppButton
          type="button"
          variant="primary"
          disabled={busy || blocked}
          onClick={step === 2 ? actions.review : actions.next}
        >
          {busy && step === 2 ? "Reviewing…" : "Next"}
        </AppButton>
      )}
      {step === 3 && (
        <>
          <AppButton type="button" disabled={busy} onClick={actions.openAdvanced}>
            Advanced settings
          </AppButton>
          <AppButton type="button" variant="primary" disabled={busy} onClick={actions.start}>
            {busy ? "Starting…" : "Start workflow"}
          </AppButton>
        </>
      )}
    </div>
  );
}

/**
 * Advanced settings: who verifies and coordinates, repair and retry allowances, time limits and
 * automatic approvals.
 */
export function WorkflowAdvancedSettings({
  formId = "workflow",
  draft,
  providers = [],
  actions,
}: {
  formId?: string;
  draft: WorkflowDraft;
  providers?: readonly WorkflowProviderOption[];
  actions: WorkflowWizardActions;
}) {
  const own = providers.find((provider) => provider.id === draft.provider)?.name;
  const same = own ? `Same as the workflow (${own})` : "Same as the workflow";
  // A role keeps showing its saved provider even when that provider is no longer ready.
  const others = providers.filter((provider) => provider.id !== draft.provider);
  const options = others.map((provider) => (
    <option key={provider.id} value={provider.id} disabled={!provider.ready}>
      {provider.ready ? provider.name : `${provider.name} (connect in Providers)`}
    </option>
  ));
  const staged = isStagedWorkflow(draft.tasks);
  return (
    <Modal
      title="Advanced settings"
      busy={false}
      closeLabel="Close advanced settings"
      onClose={actions.closeAdvanced}
      footer={
        <AppButton type="button" variant="primary" onClick={actions.closeAdvanced}>
          Done
        </AppButton>
      }
    >
      <div className="workflow-actions">
        <CarbonSelect
          id={`${formId}-verifier`}
          labelText="Verifier"
          helperText="The provider that checks each task. The workflow's provider does the work."
          value={workflowRoleChoice(draft, "verifier")}
          onChange={actions.setVerifier}
        >
          <option value="">{same}</option>
          {options}
        </CarbonSelect>
      </div>
      {staged && (
        <div className="workflow-actions">
          <CarbonSelect
            id={`${formId}-coordinator`}
            labelText="Coordinator"
            helperText="Briefs each stage, settles merge conflicts and checks each finished stage."
            value={workflowRoleChoice(draft, "coordinator")}
            onChange={actions.setCoordinator}
          >
            <option value="">{same}</option>
            {options}
            <option value={WORKFLOW_COORDINATOR_OFF}>Off</option>
          </CarbonSelect>
          <div>
            <CarbonTextInput
              labelText={<>Tasks at once</>}
              helperText={`1 to ${WORKFLOW_PARALLEL_LIMIT}`}
              type="number"
              min={1}
              max={WORKFLOW_PARALLEL_LIMIT}
              value={draft.maxParallel ?? WORKFLOW_PARALLEL_LIMIT}
              onChange={actions.setTasksAtOnce}
            />
          </div>
        </div>
      )}
      <div className="workflow-actions">
        <div>
          <CarbonTextInput
            labelText={<>Repairs per worker</>}
            type="number"
            min={0}
            max={30}
            value={draft.repairs}
            onChange={actions.setRepairs}
          />
        </div>
        <div>
          <CarbonTextInput
            labelText={<>Fresh-session retries</>}
            type="number"
            min={0}
            max={30}
            value={draft.retries}
            onChange={actions.setRetries}
          />
        </div>
      </div>
      <div className="workflow-actions">
        <div>
          <CarbonTextInput
            labelText={<>Agent turn timeout (minutes)</>}
            helperText="0 for no limit"
            type="number"
            min={0}
            max={1_440}
            value={draft.turnTimeoutMinutes ?? 0}
            onChange={actions.setTurnTimeout}
          />
        </div>
        <div>
          <CarbonTextInput
            labelText={<>Workflow time limit (minutes)</>}
            helperText="0 for no limit"
            type="number"
            min={0}
            max={10_080}
            value={draft.workflowTimeoutMinutes ?? 0}
            onChange={actions.setWorkflowTimeout}
          />
        </div>
      </div>
      <div className="workflow-check">
        <CarbonCheckbox
          labelText={<>Automatically approve harness permissions</>}
          checked={draft.autoApprove}
          onChange={actions.setAutoApprove}
        />
      </div>
      <div className="workflow-check">
        <CarbonCheckbox
          labelText={<>Ask me before raising a limit (retries, running time)</>}
          checked={draft.askAtLimits === true}
          onChange={actions.setAskAtLimits}
        />
      </div>
    </Modal>
  );
}
