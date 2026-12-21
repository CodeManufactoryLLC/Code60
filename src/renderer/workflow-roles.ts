import {
  isStagedWorkflow,
  WORKFLOW_PARALLEL_LIMIT,
  type WorkflowDraft,
  type WorkflowRoleSettings,
  workflowRolePlan,
} from "../bridge/index.js";

type RoleSubject = WorkflowRoleSettings &
  Pick<WorkflowDraft, "tasks"> & { provider?: string | undefined };

/** Who verifies and, for a plan with stages, who coordinates and how many tasks run at once. */
export function workflowRoleSummary(
  subject: RoleSubject,
  providerName: (id: string | undefined) => string,
  skipIndependentVerification = false,
): { label: string; value: string }[] {
  const staged = isStagedWorkflow(subject.tasks);
  const plan = workflowRolePlan(staged, subject.provider, subject);
  const rows = [
    {
      label: "Verifier",
      value: skipIndependentVerification
        ? "Off"
        : providerName(plan.agents?.verifier ?? subject.provider),
    },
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
