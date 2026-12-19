import type { MailAddress } from "../bridge/index.js";
import type { PromptSender } from "../core/index.js";
import type { MailReceiverResult } from "./mailbox.js";
import type { WorkerMessages } from "./worker-messages.js";

/** The part of an owner's worker queues a worker's mailbox uses. */
type WorkerMailTarget = Pick<WorkerMessages, "mailState" | "deliverMail">;

export interface WorkerMailDeps {
  /**
   * The queues of the owner (a project, Relay or an assistant) whose worker has this run;
   * `gone` when no owner has it any more, `unreachable` while its owner cannot be used.
   */
  worker(runId: string): WorkerMailTarget | "gone" | { unreachable: string };
  /** Who the mail turn is sent as: automatic, labelled as mail, never as the person. */
  sender: PromptSender;
}

const PREFIX = "worker:";

/**
 * The mailbox receiver of a worker (`worker:<runId>`). Its mail goes as one automatic turn ahead
 * of the worker's human queue, only when the worker is idle. A finished worker is `gone`, one
 * whose queue a person's Stop holds is `unreachable`; any other address is `unwired`.
 */
export async function workerMailReceiver(
  deps: WorkerMailDeps,
  address: MailAddress,
): Promise<MailReceiverResult> {
  if (!address.startsWith(PREFIX)) return "unwired";
  const runId = address.slice(PREFIX.length);
  const target = deps.worker(runId);
  if (target === "gone" || "unreachable" in target) return target;
  const state = target.mailState(runId);
  if (state === "gone" || typeof state === "object") return state;
  return {
    free: () => target.mailState(runId) === "free",
    deliver: (text) => target.deliverMail(runId, text, deps.sender),
  };
}
