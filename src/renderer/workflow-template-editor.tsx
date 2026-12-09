import { useEffect, useRef, useState } from "react";
import {
  type ApplicationClient,
  WORKFLOW_LANES,
  WORKFLOW_TEMPLATE_PARAMETER_LIMIT,
  type WorkflowTemplate,
  type WorkflowTemplateParameter,
  workflowTemplateWarnings,
} from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";
import { Checkbox as CarbonCheckbox } from "./carbon/choices.js";
import { Select as CarbonSelect, TextInput as CarbonTextInput } from "./carbon/fields.js";
import { Textarea as CarbonTextArea } from "./carbon/textarea.js";
import { ErrorNotice } from "./error-notice.js";
import { Icon } from "./icons.js";
import { WorkflowTaskEditor } from "./workflow-task-editor.js";
import {
  type WorkflowTemplateDraft,
  type WorkflowTemplateEditorActions,
  workflowTemplateBlocker,
  workflowTemplateEditorActions,
  workflowTemplateLists,
} from "./workflow-template-form.js";

const WORKFLOW_TEMPLATE_COPIES_HELP = `At the same time, the copies share one stage, each in its own lane. A stage holds ${WORKFLOW_LANES.length} tasks; more copies fill the stages after it.`;

/**
 * Write or change a workflow template: its name, the parameters a person fills in, and tasks
 * whose text may hold `{{parameter}}` placeholders. Nothing is saved until Save template.
 */
export function WorkflowTemplateEditor({
  api,
  saved,
  initial,
  onSaved,
  onClose,
}: {
  api: Pick<ApplicationClient, "workflow">;
  /** The template being edited; absent when creating one. */
  saved?: WorkflowTemplate | undefined;
  initial: WorkflowTemplateDraft;
  onSaved(template: WorkflowTemplate): void;
  onClose(): void;
}) {
  const [draft, setDraft] = useState<WorkflowTemplateDraft>(initial);
  const [literal, setLiteral] = useState("");
  const [parameterName, setParameterName] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const blocker = workflowTemplateBlocker(draft);
  const warnings = workflowTemplateWarnings(draft);
  const lists = workflowTemplateLists(draft.parameters);
  const actions = workflowTemplateEditorActions({
    api,
    saved,
    draft,
    literal,
    parameterName,
    busy,
    alive,
    selection: () => window.getSelection()?.toString() ?? "",
    setDraft,
    setLiteral,
    setParameterName,
    setNotice,
    setBusy,
    setError,
    onSaved,
  });

  return (
    <section className="workflow-form workflow-template-editor" aria-label="Workflow template">
      <fieldset disabled={busy}>
        <div>
          <CarbonTextInput
            labelText={<>Template name</>}
            helperText="Also names each workflow started from it. It may include parameters."
            value={draft.name}
            maxLength={160}
            onChange={actions.setName}
          />
        </div>
        <div>
          <CarbonTextArea
            labelText="Description (optional)"
            hideLabel={false}
            value={draft.description}
            maxLength={1_000}
            onChange={actions.setDescription}
          />
        </div>

        <h2>Parameters</h2>
        <p>
          A parameter is a value filled in each time the template runs. Write it in a task as{" "}
          <code>{"{{name}}"}</code>. Braces around any other text are left exactly as written.
        </p>
        {draft.parameters.map((parameter, index) => (
          <WorkflowTemplateParameterRow
            // biome-ignore lint/suspicious/noArrayIndexKey: Parameter names are edited in place, so position is the stable identity.
            key={index}
            parameter={parameter}
            number={index + 1}
            row={actions.parameter(index)}
          />
        ))}
        <AppButton
          type="button"
          variant="quiet"
          disabled={draft.parameters.length >= WORKFLOW_TEMPLATE_PARAMETER_LIMIT}
          onClick={actions.addParameter}
        >
          <Icon name="add" />
          Add parameter
        </AppButton>

        <h2>Make a parameter from existing text</h2>
        <p>
          Select text in a task below (or type it here), then choose Make parameter. Every place the
          text appears is replaced, and the text becomes the default value.
        </p>
        <div className="workflow-actions">
          <CarbonTextInput
            labelText={<>Text to replace</>}
            value={literal}
            onChange={actions.setLiteral}
          />
          <CarbonTextInput
            labelText={<>Parameter name (optional)</>}
            value={parameterName}
            maxLength={40}
            onChange={actions.setParameterName}
          />
          <AppButton
            type="button"
            onPointerDown={actions.captureSelection}
            onClick={actions.makeParameter}
          >
            Make parameter
          </AppButton>
        </div>
        {notice && (
          <p className="workflow-wizard-hint" role="status">
            {notice}
          </p>
        )}

        <h2>Tasks</h2>
        <WorkflowTaskEditor tasks={draft.tasks} stages onChange={actions.setTasks} />
        {lists.length > 0 && (
          <>
            <h2>Repeated tasks</h2>
            <p>
              A task can run once for each item of a list parameter. Each copy reads the parameter
              as that one item; other tasks read it as the whole list.
            </p>
            {draft.tasks.map((task, index) => (
              <div
                className="workflow-template-repeat"
                // biome-ignore lint/suspicious/noArrayIndexKey: A task has no identity but its position.
                key={index}
              >
                <CarbonSelect
                  labelText={`Task ${index + 1}: ${task.name.trim() || "Untitled task"}`}
                  value={task.repeat ?? ""}
                  onChange={actions.setRepeat(index)}
                >
                  <option value="">Runs once</option>
                  {lists.map((list) => (
                    <option key={list.key} value={list.key}>
                      Once for each item in {list.label}
                    </option>
                  ))}
                </CarbonSelect>
                {task.repeat !== undefined && (
                  <>
                    <CarbonSelect
                      labelText={`Copies of task ${index + 1} run`}
                      value={task.repeatTogether ? "together" : ""}
                      onChange={actions.setRepeatTogether(index)}
                    >
                      <option value="">One after another</option>
                      <option value="together">At the same time</option>
                    </CarbonSelect>
                    <AppButton
                      type="button"
                      className="icon-button"
                      aria-label={`About copies of task ${index + 1}`}
                      data-tooltip={WORKFLOW_TEMPLATE_COPIES_HELP}
                    >
                      <Icon name="information" />
                    </AppButton>
                  </>
                )}
              </div>
            ))}
          </>
        )}
        {warnings.length > 0 && (
          <ul className="workflow-template-warnings" aria-label="Template warnings">
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        )}
      </fieldset>
      {error && <ErrorNotice message={error} />}
      {blocker && !error && <p className="workflow-wizard-hint">{blocker}</p>}
      <div className="workflow-wizard-nav">
        <AppButton type="button" variant="quiet" disabled={busy} onClick={onClose}>
          Cancel
        </AppButton>
        <span className="workflow-wizard-spacer" />
        <AppButton
          type="button"
          variant="primary"
          disabled={busy || blocker !== null}
          onClick={actions.save}
        >
          {busy ? "Saving…" : "Save template"}
        </AppButton>
      </div>
    </section>
  );
}

function WorkflowTemplateParameterRow({
  parameter,
  number,
  row,
}: {
  parameter: WorkflowTemplateParameter;
  number: number;
  row: ReturnType<WorkflowTemplateEditorActions["parameter"]>;
}) {
  return (
    <div className="workflow-template-parameter">
      <div className="workflow-actions">
        <CarbonTextInput
          labelText={<>Name</>}
          value={parameter.key}
          maxLength={40}
          onChange={row.setKey}
        />
        <CarbonTextInput
          labelText={<>Label</>}
          value={parameter.label}
          maxLength={80}
          onChange={row.setLabel}
        />
        <CarbonSelect labelText="Type" value={parameter.type} onChange={row.setType}>
          <option value="text">Single line</option>
          <option value="multiline">Several lines</option>
          <option value="choice">Choice</option>
          <option value="list">List, one item per line</option>
        </CarbonSelect>
      </div>
      <div className="workflow-actions">
        {parameter.type === "choice" && (
          <CarbonTextInput
            labelText={<>Options, separated by commas</>}
            defaultValue={(parameter.options ?? []).join(", ")}
            onBlur={row.setOptions}
          />
        )}
        {parameter.type === "list" || parameter.type === "multiline" ? (
          <CarbonTextArea
            labelText={
              parameter.type === "list"
                ? "Default items, one per line (optional)"
                : "Default value (optional)"
            }
            hideLabel={false}
            value={parameter.default ?? ""}
            maxLength={16_000}
            onChange={row.setDefault}
          />
        ) : (
          <CarbonTextInput
            labelText={<>Default value (optional)</>}
            value={parameter.default ?? ""}
            maxLength={16_000}
            onChange={row.setDefault}
          />
        )}
        <CarbonTextInput
          labelText={<>Help text (optional)</>}
          value={parameter.help ?? ""}
          maxLength={400}
          onChange={row.setHelp}
        />
      </div>
      <div className="workflow-actions">
        <CarbonCheckbox
          labelText={<>Required</>}
          checked={parameter.required}
          onChange={row.setRequired}
        />
        <AppButton
          type="button"
          variant="quiet"
          aria-label={`Remove parameter ${parameter.key || number}`}
          onClick={row.remove}
        >
          <Icon name="trash-can" />
          Remove
        </AppButton>
      </div>
    </div>
  );
}
