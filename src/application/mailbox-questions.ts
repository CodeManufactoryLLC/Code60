import {
  isMailAddress,
  type MailAddress,
  type MailSender,
  renderSpecChatBuildQuestion,
  type SpecChatBuildQuestion,
} from "../bridge/index.js";
import type { Reachability } from "../core/index.js";
import { diagnosticMessage } from "../platform/index.js";
import { type MailPost, type MailRecord, MailRefusedError } from "./mailbox-store.js";

/**
 * A workflow's waiting question as mail: the route by which Code60 brings a question a workflow
 * waits on to the chat that holds it on its owner chain. The EscalationRouter picks the holder
 * and posts through `postWorkflowQuestion`; mail for any other holder is settled as the question
 * moves on, and a question whose tries are spent is handed back to the router.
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
 * A workflow's question for the chat that holds it on its owner chain, as the EscalationRouter
 * delivers it: `open` says whether that chat can take it (a build's Work Owner is started or
 * reopened first; a chat that is gone, held or in a project that is not open cannot), then the
 * question is posted to its mailbox. Unreachable moves the question on at once (REQ-4.4); busy
 * when it no longer waits at this holder.
 */
export function mailWorkflowQuestion(
  open: Promise<boolean | undefined>,
  mailbox: Pick<QuestionMailbox, "post">,
  holder: QuestionHolder,
  question: SpecChatBuildQuestion,
  current: () => boolean = () => true,
): Promise<Reachability> {
  return open
    .then((taken): Reachability => {
      if (!taken) return "unreachable";
      if (!current()) return "busy";
      return postWorkflowQuestion(mailbox, holder, question) ? "reachable" : "unreachable";
    })
    .catch((cause: unknown) => {
      const text = `Could not post the workflow's question: ${diagnosticMessage(cause)}`;
      process.emitWarning(text, { code: "CODE60_SPEC_CHAT" });
      return "unreachable" as const;
    });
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

/** A question item as the EscalationRouter lists it, with the record it belongs to. */
export interface QuestionMailRecord {
  recordId: string;
  items: readonly (
    | { kind: "question"; itemId: string; question: { questionId: string } }
    | {
        kind: "attention";
      }
  )[];
}

/**
 * Keeps each workflow's question mail only at the holder the router gives it now (REQ-4.3): mail
 * of a question that moved on, was settled or whose workflow ended is settled wherever it stands,
 * so it is never sent and its Inbox alert goes. Found in the store, so it also covers mail posted
 * before a restart. Throws while the mailbox is off.
 */
export function settleMovedQuestionMail(
  mailbox: Pick<QuestionMailbox, "sent" | "settle">,
  records: readonly QuestionMailRecord[],
  holderOf: (itemId: string) => string | null | undefined,
): MailRecord[] {
  return records.flatMap((record) => {
    const kept = new Set(
      record.items.flatMap((item) => {
        if (item.kind !== "question") return [];
        const holder = holderOf(item.itemId);
        return holder && isMailAddress(holder)
          ? [workflowQuestionKey(item.question.questionId, holder)]
          : [];
      }),
    );
    return mailbox
      .sent(workflowSender(record.recordId))
      .filter((row) => row.key?.startsWith(KEY_PREFIX) && !kept.has(row.key))
      .flatMap((row) => mailbox.settle(row.id));
  });
}

/**
 * The router's item and holder behind a workflow question or a Needs attention note, so a message whose tries are
 * spent is handed back to the router, which moves the question to the next step. Undefined for
 * any other mail.
 */
export function questionMailItem(
  row: Pick<MailRecord, "from" | "to" | "key">,
): { itemId: string; holder: MailAddress } | undefined {
  // Only a router-issued Factory note identifies a particular Needs attention stop.
  if (
    row.from === "code60" &&
    row.to.startsWith("spec:") &&
    row.key?.startsWith(`note:${row.to}:attention:`)
  )
    return { itemId: row.key.slice("note:".length), holder: row.to };
  const workflowId = row.from.startsWith("workflow:") ? row.from.slice("workflow:".length) : "";
  const suffix = `:${row.to}`;
  if (!workflowId || !row.key?.startsWith(KEY_PREFIX) || !row.key.endsWith(suffix)) return;
  const questionId = row.key.slice(KEY_PREFIX.length, -suffix.length);
  return questionId ? { itemId: `${workflowId}:${questionId}`, holder: row.to } : undefined;
}
