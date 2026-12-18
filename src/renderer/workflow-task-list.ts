import type { WorkflowRecord, WorkflowSnapshot } from "../bridge/index.js";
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

<<<<<<< HEAD
type Decision = NonNullable<WorkflowSnapshot["decision"]>;
export type WorkflowOpenDecision = Decision & {
  task: string;
  /** Whether the task asks for permission, which only the person answers; absent when unknown. */
  kind?: "permission" | "question" | "choice" | undefined;
};
||||||| 5be18c6e
type Decision = NonNullable<WorkflowSnapshot["decision"]>;
export type WorkflowOpenDecision = Decision & {
  task: string;
  /** Whether the task asks for permission, which only the person answers; absent when unknown. */
  kind?: "permission" | "question" | undefined;
};
=======
const ENDED_STATUSES: ReadonlySet<string> = new Set(["completed", "failed", "cancelled"]);
>>>>>>> 7d10a41a39f5d03f67437e2e7a533433683ed44a

/**
 * Whether a workflow waits for an answer from the conversation that owns it. False while it has
 * no snapshot, is stopping or has ended.
 */
export function workflowWaitsForAnswer(
  record: Pick<WorkflowRecord, "snapshot" | "stopPending">,
): boolean {
  const snapshot = record.snapshot;
  if (!snapshot || record.stopPending || ENDED_STATUSES.has(snapshot.status)) return false;
  return snapshot.status === "needs_input" || !!snapshot.decisions?.length || !!snapshot.decision;
}

/** What a Factory build that waits for an answer waits on. */
export const WAITING_ON_WORK_OWNER = "Waiting on its Work Owner";

/**
 * What a waiting workflow waits on, in one line: a Factory build's Work Owner or the chat that
 * started it. Neither answers in the workflow's view.
 */
export function workflowWaitingText(origin: WorkflowRecord["origin"]): string {
  if (origin?.kind === "factory") return WAITING_ON_WORK_OWNER;
  if (origin?.kind === "chat") return "Waiting on the chat that started it";
  return "Waiting for an answer";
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
