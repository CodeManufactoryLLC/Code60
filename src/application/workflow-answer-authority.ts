import type { OwnerAddress } from "../bridge/index.js";

/** The refusal for a permission request, which only the person answers. */
export const WORKFLOW_PERMISSION_REFUSAL =
  "Permission requests are answered by the person, never by a tool.";

/** The refusal for a conversation that neither owns the workflow nor holds its question. */
export const WORKFLOW_ANSWER_REFUSAL =
  "Only the conversation that owns this workflow, or the one its question has passed to, may answer it. Tell the person what you recommend.";

export interface WorkflowAnswerRequest {
  /** The scope owner of the conversation that calls `code60_answer_workflow`. */
  caller: OwnerAddress;
  /** The owner recorded on the workflow when it was created; undefined for an older record. */
  recordedOwner: OwnerAddress | undefined;
  /** The step that holds the question now; `null` is the person, undefined when none is saved. */
  holder: OwnerAddress | null | undefined;
  /**
   * The kind of the decision being answered. An older record does not say which kind a decision
   * is, so anything but `question` or `choice` counts as a permission request.
   */
  kind: string | undefined;
}

export type WorkflowAnswerAuthority = { allowed: true } | { allowed: false; reason: string };

/**
 * Whether a conversation may answer the question a workflow waits on (REQ-6.1, REQ-6.2): its
 * recorded owner may, and so may the current holder of its escalation. A permission request is
 * never answered by a conversation, whoever it is.
 */
export function mayAnswerWorkflow(request: WorkflowAnswerRequest): WorkflowAnswerAuthority {
  if (request.kind !== "question" && request.kind !== "choice")
    return { allowed: false, reason: WORKFLOW_PERMISSION_REFUSAL };
  if (request.recordedOwner !== undefined && request.caller === request.recordedOwner)
    return { allowed: true };
  if (request.holder != null && request.caller === request.holder) return { allowed: true };
  return { allowed: false, reason: WORKFLOW_ANSWER_REFUSAL };
}
