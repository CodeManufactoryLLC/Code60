import type { WorkflowToolAction } from "./workflow-tools.js";
import type { WorkflowDraft, WorkflowRecord } from "./workflows.js";

/** The settings a new Workflow takes when nobody chose them: the New workflow wizard's own. */
export const workflowDefaults = () =>
  ({
    repairs: 2,
    retries: 2,
    autoApprove: true,
  }) satisfies Pick<WorkflowDraft, "repairs" | "retries" | "autoApprove">;

const TERMINAL = new Set(["completed", "failed", "cancelled"]);

/** True once a Workflow has ended: it finished, failed, was stopped, or never got prepared. */
export const workflowEnded = (
  record: Pick<WorkflowRecord, "state" | "stopPending" | "snapshot">,
): boolean =>
  record.state === "preparation_failed" ||
  (!record.stopPending && TERMINAL.has(record.snapshot?.status ?? ""));

/**
 * The actions a Workflow's state allows, shared by the Workflow player's buttons and the chat
 * tools so both agree: resume while paused, pause while running or waiting for input, stop until
 * it has ended, steer while it has not ended and is not pausing, and answer while a question that
 * is not a permission request is open.
 */
export function workflowActions(
  record: Pick<WorkflowRecord, "snapshot" | "stopPending">,
): WorkflowToolAction[] {
  const snapshot = record.snapshot;
  if (!snapshot) return [];
  const status = snapshot.status;
  const terminal = TERMINAL.has(status);
  const controllable = !terminal && !record.stopPending;
  const actions: WorkflowToolAction[] = [];
  if (controllable && status === "paused") actions.push("resume");
  if (controllable && (status === "running" || status === "needs_input")) actions.push("pause");
  if (!terminal || record.stopPending) actions.push("stop");
  if (controllable && status !== "pausing") actions.push("steer");
  if (
    controllable &&
    (snapshot.decisions ?? []).some(
      (decision) => decision.kind === "question" || decision.kind === "choice",
    )
  )
    actions.push("answer");
  return actions;
}
