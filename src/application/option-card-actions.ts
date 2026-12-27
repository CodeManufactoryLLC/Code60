import {
  type OptionAnswer,
  type OptionCard,
  renderOptionsAnswer,
  renderOptionsSkipped,
} from "../bridge/index.js";
import { type AssistantChanges, answerInChat } from "./assistant-changes.js";
import { CARD_CLOSED, type ChatStateLog } from "./chat-state-store.js";

/** Cards whose answer is on its way, so a second click never sends it twice. */
const answering = new Set<string>();

/**
 * Sends the person's answer to a card as their message, then closes the card. A message that is
 * refused leaves the card open. Undo's scope is read after the message went, so Undo of the
 * answer opens the card again.
 */
export async function answerOptionCard<T>(
  request: { cardId: string; answers?: readonly OptionAnswer[] | undefined },
  chat: {
    session(): {
      workingState: ChatStateLog | undefined;
      checkpoints: { undoTarget: { id: string } | null | undefined } | undefined;
    };
    send(text: string): Promise<T>;
  },
): Promise<T> {
  const session = chat.session();
  const log = session.workingState;
  const card = log?.openCards().find(({ id }) => id === request.cardId);
  if (!log || !card || answering.has(card.id)) throw new Error(CARD_CLOSED);
  const text = request.answers
    ? renderOptionsAnswer(card, request.answers)
    : renderOptionsSkipped(card.title);
  answering.add(card.id);
  try {
    const sent = await chat.send(text);
    await log.close(card.id, session.checkpoints?.undoTarget?.id);
    return sent;
  } finally {
    answering.delete(card.id);
  }
}

/** The person's answer to either kind of card in a project chat: options, or an assistant change. */
export function answerChatCard<T>(
  request:
    | { type: "answer-options"; cardId: string; answers?: readonly OptionAnswer[] | undefined }
    | { type: "answer-assistant-change"; id: string; cardId: string; confirmed: boolean },
  chat: {
    session(): Parameters<typeof answerOptionCard>[1] extends { session(): infer S }
      ? S & {
          campaign?: { id: string } | undefined;
          archived: boolean;
          revoked: boolean;
          run?: { id: string } | null | undefined;
        }
      : never;
    changes: Pick<AssistantChanges, "answer">;
    send(text: string): Promise<T>;
  },
): Promise<T> {
  if (request.type === "answer-options") return answerOptionCard(request, chat);
  // As in Relay's chat, an answer counts only from the chat's current run.
  const session = chat.session();
  if (session.run?.id !== request.id)
    return Promise.reject(new Error("This orchestration chat is no longer current"));
  return answerInChat(chat.changes, session, request, chat.send);
}

/** The open cards as a chat's snapshot carries them: absent when there are none. */
export function optionCardView(log: ChatStateLog | undefined): { optionCards?: OptionCard[] } {
  const cards = log?.openCards() ?? [];
  return cards.length ? { optionCards: [...cards] } : {};
}
