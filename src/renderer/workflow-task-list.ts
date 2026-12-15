import type { WorkflowSnapshot } from "../bridge/index.js";
/** "Stage 2, Lane A" for a task of a plan with stages; empty for other plans. */
export const workflowTaskPlace = (
  task: { stage?: number | undefined; lane?: string | undefined } | undefined,
): string =>
  task?.stage === undefined ? "" : `Stage ${task.stage}${task.lane ? `, ${task.lane}` : ""}`;

/** True while a task is being worked on or waits for an answer. */
export const workflowTaskIsCurrent = (state: string | undefined): boolean =>
  ["implementing", "verifying", "repairing", "needs_input", "pausing", "paused"].includes(
    state ?? "",
  );

type Decision = NonNullable<WorkflowSnapshot["decision"]>;
export type WorkflowOpenDecision = Decision & {
  task: string;
  /** Whether the task asks for permission, which only the person answers; absent when unknown. */
  kind?: "permission" | "question" | undefined;
};

/**
 * The permission requests' choices, as buttons only the person may press beside the chat: the
 * assistant cannot answer a permission request (`code60_answer_workflow` refuses one).
 */
export function workflowPermissionActions(
  decisions: readonly WorkflowOpenDecision[],
  enabled: boolean,
  answer: (questionId: string, optionId: string) => void,
) {
  return decisions.flatMap((decision) =>
    decision.kind === "permission"
      ? (decision.options ?? []).map((option) => ({
          id: `${decision.id}:${option.id}`,
          label: decision.task ? `${option.name} (${decision.task})` : option.name,
          disabled: !enabled,
          reason: decision.text,
          run: () => answer(decision.id, option.id),
        }))
      : [],
  );
}

/**
 * Every question that waits for an answer, each with the name of the task that asked it when
 * more than one task could have. A workflow saved before questions were listed has one.
 */
export function workflowOpenDecisions(
  snapshot: Pick<WorkflowSnapshot, "decision" | "decisions"> | undefined,
  tasks: readonly { name: string }[],
): WorkflowOpenDecision[] {
  const listed = snapshot?.decisions;
  if (listed?.length)
    return listed.map(({ taskIndex, ...decision }) => ({
      ...decision,
      task: tasks.length > 1 ? (tasks[taskIndex]?.name ?? "") : "",
    }));
  return snapshot?.decision ? [{ ...snapshot.decision, task: "" }] : [];
}

/**
 * The run's limits as rows for the player's details: what is used of what is allowed, and how
 * much of that a person allowed after the plan's own limit was reached.
 */
export function workflowLimitRows(
  snapshot: Pick<WorkflowSnapshot, "limits"> | undefined,
  tasks: readonly { name: string }[],
): { label: string; value: string }[] {
  return (snapshot?.limits ?? []).map((limit) => {
    const units = (value: number) =>
      limit.kind === "time"
        ? `${value} minute${value === 1 ? "" : "s"}`
        : `${value} ${value === 1 ? "retry" : "retries"}`;
    const task = limit.taskIndex === undefined ? "" : (tasks[limit.taskIndex]?.name ?? "");
    return {
      label: limit.kind === "time" ? "Running time" : task ? `Retries: ${task}` : "Retries",
      value: `${limit.used} of ${units(limit.allowed)}${limit.added > 0 ? ` (${units(limit.added)} added)` : ""}`,
    };
  });
}

/**
 * What was done with the run's finished work, as rows for the player's details: one per step
 * after the build (push and pull request, review, repair, merge), with its latest note.
 */
export function workflowDeliveryRows(
  snapshot: Pick<WorkflowSnapshot, "delivery"> | undefined,
): { label: string; value: string }[] {
  return (snapshot?.delivery ?? []).map((step, index) => ({
    label: `After the build ${index + 1}: ${step.stage}`,
    value: step.note,
  }));
}
