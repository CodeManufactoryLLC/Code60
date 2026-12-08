import { Select, SelectItem, TextInput } from "@carbon/react";
import {
  isStagedWorkflow,
  type RendererAutomationActionDraft,
  WORKFLOW_PARALLEL_LIMIT,
  type WorkflowRecord,
  type WorkflowRoleSettings,
  workflowRoleSettings,
} from "../bridge/index.js";
import {
  WORKFLOW_COORDINATOR_OFF,
  withWorkflowRole,
  withWorkflowTasksAtOnce,
  workflowRoleChoice,
} from "./workflow-wizard.js";

type WorkflowAction = Extract<RendererAutomationActionDraft, { type: "workflow" }>;

/**
 * The role settings a scheduled job takes from a saved workflow. A role whose provider the job
 * may not use falls back to the job's own provider.
 */
export function copiedWorkflowRoles(
  definition: WorkflowRecord["definition"],
  agents: readonly string[],
): Required<{ [K in keyof WorkflowRoleSettings]: WorkflowRoleSettings[K] | undefined }> {
  const roles = workflowRoleSettings(
    isStagedWorkflow(definition.tasks),
    definition.provider,
    definition,
  );
  const usable = Object.fromEntries(
    Object.entries(roles.agents ?? {}).filter(([, provider]) => agents.includes(provider ?? "")),
  );
  // Every field is named, so copying replaces what the job held before.
  return {
    agents: Object.keys(usable).length ? usable : undefined,
    coordinator: roles.coordinator,
    maxParallel: roles.maxParallel,
  };
}

/** Scheduled Jobs: who verifies and coordinates a workflow job, and how many tasks run at once. */
export function AutomationWorkflowRoles({
  id,
  action,
  agents,
  onAction,
}: {
  id: string;
  action: WorkflowAction;
  /** The enabled, verified providers a job may use. */
  agents: readonly string[];
  onAction(action: WorkflowAction): void;
}) {
  const others = agents.filter((agent) => agent !== action.provider);
  const options = others.map((agent) => <SelectItem key={agent} value={agent} text={agent} />);
  return (
    <>
      <Select
        id={`${id}-verifier`}
        labelText="Verifier"
        helperText="The provider that checks each task. The job's provider does the work."
        value={workflowRoleChoice(action, "verifier")}
        onChange={(event) => onAction(withWorkflowRole(action, "verifier", event.target.value))}
      >
        <SelectItem value="" text="Same as the provider" />
        {options}
      </Select>
      {isStagedWorkflow(action.tasks) && (
        <>
          <Select
            id={`${id}-coordinator`}
            labelText="Coordinator"
            helperText="Briefs each stage, settles merge conflicts and checks each finished stage."
            value={workflowRoleChoice(action, "coordinator")}
            onChange={(event) =>
              onAction(withWorkflowRole(action, "coordinator", event.target.value))
            }
          >
            <SelectItem value="" text="Same as the provider" />
            {options}
            <SelectItem value={WORKFLOW_COORDINATOR_OFF} text="Off" />
          </Select>
          <TextInput
            id={`${id}-tasks-at-once`}
            labelText="Tasks at once"
            helperText={`1 to ${WORKFLOW_PARALLEL_LIMIT}`}
            type="number"
            min={1}
            max={WORKFLOW_PARALLEL_LIMIT}
            value={action.maxParallel ?? WORKFLOW_PARALLEL_LIMIT}
            onChange={(event) =>
              onAction(withWorkflowTasksAtOnce(action, Number(event.target.value)))
            }
          />
        </>
      )}
    </>
  );
}
