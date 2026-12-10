import { Button, Select, SelectItem } from "@carbon/react";
import { useEffect, useState } from "react";
import type {
  ApplicationClient,
  RendererAutomationActionDraft,
  WorkflowTemplate,
} from "../bridge/index.js";
import { ErrorNotice } from "./error-notice.js";
import {
  chooseScheduledTemplate,
  fillScheduledAction,
  readWorkflowTemplates,
  workflowTemplateStanding,
} from "./workflow-template-form.js";
import { WorkflowParameterField } from "./workflow-wizard-pages.js";

type WorkflowAction = Extract<RendererAutomationActionDraft, { type: "workflow" }>;

/**
 * Scheduled Jobs: fill a job's tasks from a workflow template. The job stores the filled-in
 * tasks, so a later template edit never changes an approved job; this section says when the
 * job has fallen behind and lets the operator fill it in again.
 */
export function AutomationTemplateFill({
  api,
  id,
  active,
  action,
  disabled,
  onAction,
}: {
  api: Pick<ApplicationClient, "workflow">;
  id: string;
  active: boolean;
  action: WorkflowAction;
  disabled: boolean;
  onAction(next: WorkflowAction): void;
}) {
  const [templates, setTemplates] = useState<WorkflowTemplate[] | null>(null);
  const [chosen, setChosen] = useState(action.template?.templateId ?? "");
  const [values, setValues] = useState<Record<string, string>>(action.template?.values ?? {});
  const [error, setError] = useState("");
  useEffect(() => {
    if (!active) return;
    let current = true;
    void readWorkflowTemplates(api).then((result) => {
      if (current) setTemplates("templates" in result ? result.templates : []);
    });
    return () => {
      current = false;
    };
  }, [api, active]);
  const template = templates?.find((entry) => entry.id === chosen);
  const standing = action.template
    ? workflowTemplateStanding(action.template, templates, action.tasks)
    : null;
  if (!templates?.length && !action.template) return null;
  return (
    <div className="workflow-template-values">
      {action.template && (
        <p role="status">
          Tasks filled in from template {action.template.templateName}.{standing && ` ${standing}`}
        </p>
      )}
      {templates && templates.length > 0 && (
        <Select
          id={`${id}-template`}
          labelText="Fill tasks from a template"
          value={chosen}
          disabled={disabled}
          onChange={(event) => {
            const next = chooseScheduledTemplate(templates, event.target.value, action.template);
            setChosen(next.chosen);
            setValues(next.values);
            setError("");
          }}
        >
          <SelectItem value="" text="Choose a template…" />
          {templates.map((entry) => (
            <SelectItem key={entry.id} value={entry.id} text={entry.name} />
          ))}
        </Select>
      )}
      {template?.parameters.map((parameter) => (
        <WorkflowParameterField
          key={parameter.key}
          id={`${id}-template-${parameter.key}`}
          parameter={parameter}
          value={values[parameter.key] ?? ""}
          onChange={(value) => setValues((current) => ({ ...current, [parameter.key]: value }))}
        />
      ))}
      {template && (
        <div>
          <Button
            type="button"
            kind="ghost"
            className="carbon-link-button"
            size="md"
            disabled={disabled}
            onClick={() => {
              const filled = fillScheduledAction(action, template, values);
              setError("error" in filled ? filled.error : "");
              if ("action" in filled) onAction(filled.action);
            }}
          >
            Fill in tasks
          </Button>
        </div>
      )}
      {error && <ErrorNotice message={error} />}
    </div>
  );
}
