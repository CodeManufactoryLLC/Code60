import {
  isMailAddress,
  type MailAddress,
  type MailSender,
  renderSpecChatBuildQuestion,
  type SpecChatBuildQuestion,
} from "../bridge/index.js";
import { type MailPost, type MailRecord, MailRefusedError } from "./mailbox-store.js";

/**
 * A workflow's waiting question as mail: the one route by which Code60 brings a question a
 * workflow waits on to the conversation that holds it. Today the holder is the workflow's owner
 * chat; Agent Comms Part 2's EscalationRouter calls the same functions from its delivery ports
 * once it lands, with the holder it picked.
 */

/** The part of the mailbox a workflow's questions use. */
export interface QuestionMailbox {
  post(post: MailPost): MailRecord;
  settle(target: string | { from: string; key: string }): MailRecord[];
  sent(from: MailSender): MailRecord[];
}

/** The conversation that holds a workflow's question: a build's Work Owner or a project chat. */
export type QuestionHolder = { specId: string } | { chatId: string };

const KEY_PREFIX = "question:";

const workflowSender = (workflowId: string): MailSender => `workflow:${workflowId}`;

/** The sender key of one question for one holder: posting it again gives the first row back. */
export const workflowQuestionKey = (questionId: string, holder: MailAddress): string =>
  `${KEY_PREFIX}${questionId}:${holder}`;

/**
 * Posts a question a workflow waits on to its holder's mailbox, as data the holder is shown at
 * its next free turn. True once the mailbox has it: a question posted before (in this process or
 * an earlier one) is the same row, so nothing is sent twice. False when the holder has no mailbox
 * here (its chat is gone, or its project is not open), so the caller may try again later; any
 * other refusal is thrown.
 */
export function postWorkflowQuestion(
  mailbox: Pick<QuestionMailbox, "post">,
  holder: QuestionHolder,
  question: SpecChatBuildQuestion,
): boolean {
  const to = "specId" in holder ? `spec:${holder.specId}` : `chat:${holder.chatId}`;
  if (!isMailAddress(to)) return false;
  try {
    mailbox.post({
      from: workflowSender(question.workflowId),
      to,
      kind: "question",
      trust: "data",
      text: renderSpecChatBuildQuestion("specId" in holder ? "spec" : "chat", question),
      key: workflowQuestionKey(question.questionId, to),
    });
    return true;
  } catch (error) {
    if (error instanceof MailRefusedError && error.reason === "unknown-address") return false;
    throw error;
  }
}

/**
 * Settles the questions of a workflow that it no longer waits on (answered, withdrawn, or the
 * workflow ended): every question mail that workflow sent whose question is not in `waiting`,
 * wherever it stands, with the notices that passed it on and its Inbox alert. Mail still waiting
 * is then never sent. Found in the store, so it also covers mail posted before a restart.
 */
export function settleWorkflowQuestions(
  mailbox: Pick<QuestionMailbox, "sent" | "settle">,
  workflowId: string,
  waiting: readonly string[],
): MailRecord[] {
  const kept = waiting.map((questionId) => `${KEY_PREFIX}${questionId}:`);
  return mailbox
    .sent(workflowSender(workflowId))
    .filter(
      (row) => row.key?.startsWith(KEY_PREFIX) && !kept.some((key) => row.key?.startsWith(key)),
    )
    .flatMap((row) => mailbox.settle(row.id));
}
