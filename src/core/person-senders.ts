import { type InternalPromptId, PERSON, type PromptSender, SYSTEM } from "../contracts/index.js";
import { catalogPart } from "./kernel/index.js";

/**
 * Who sends a turn the person started without typing it: an answer on a card, or a button. None
 * is automatic. Each is the person's own turn, sent the way a typed message is, but Code60 wrote
 * the words, so Code60 is the sender on the person's behalf and the words are never recorded as
 * typed by them. The senders of what Code60 sends by itself are in `senders.ts`.
 */

/**
 * Whether a prompt is the person's own turn: one they typed, or an answer they gave on a card.
 * Such a turn gets an Undo checkpoint, resumes what their Stop held and counts as their message.
 */
export const isPersonTurn = (origin: "automatic" | PromptSender | undefined): boolean =>
  origin === undefined || (origin !== "automatic" && origin.automatic !== true);

/** An answer the person gave on a card: their turn and their decision, in Code60's words. */
export function decisionAnswerSender(): PromptSender {
  return {
    channel: "request",
    from: SYSTEM,
    onBehalfOf: PERSON,
    automatic: false,
    part: catalogPart("context.decision-answer", {
      kind: "instruction",
      author: SYSTEM,
      authority: "may-instruct",
    }),
  };
}

/** The person pressed a button in a chat (Continue after a limit) and Code60 wrote the words. */
export function personButtonSender(promptId: InternalPromptId, template?: string): PromptSender {
  return {
    channel: "request",
    from: SYSTEM,
    onBehalfOf: PERSON,
    automatic: false,
    part: catalogPart(
      promptId,
      { kind: "instruction", author: SYSTEM, authority: "may-instruct" },
      template,
    ),
  };
}
