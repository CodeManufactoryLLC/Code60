import {
  DECISION_LIMITS,
  type DecisionRef,
  type OptionAnswer,
  type OptionCard,
  type QueuedMessage,
  renderOptionsAnswer,
  renderOptionsDelegated,
} from "../bridge/index.js";
import { type AssistantChanges, answerInChat } from "./assistant-changes.js";
import { CARD_CLOSED, type ChatStateLog } from "./chat-state-store.js";

/** Cards whose answer is on its way, so a second click never sends it twice. */
const answering = new Set<string>();
/** Cards whose answer the provider was handed and has not taken yet. */
const delivering = new Set<string>();

/** The cards whose answer waits in the chat's queue: answered, not sent yet. */
export function queuedDecisions(queue: readonly QueuedMessage[] | undefined): Set<string> {
  return new Set((queue ?? []).flatMap(({ decision }) => (decision ? [decision.id] : [])));
}

interface CardSession {
  workingState: ChatStateLog | undefined;
  queue?: readonly QueuedMessage[] | undefined;
}

interface CardChat<T, S extends CardSession = CardSession> {
  session(): S;
  /** Sends the answer as the person's turn, marked with the decision it answers. */
  send(text: string, decision: DecisionRef): Promise<T>;
}

/**
 * Sends the person's answer to an option card. The card stays open, shown as answered, until the
 * message is delivered (`optionAnswerSent`); a message that is refused, or that the person takes
 * out of the queue, leaves the card to be answered again. Without `answers` the person pressed
 * You decide.
 */
export async function answerOptionCard<T>(
  request: { cardId: string; answers?: readonly OptionAnswer[] | undefined },
  chat: CardChat<T>,
): Promise<T> {
  const session = chat.session();
  const card = session.workingState?.openCards().find(({ id }) => id === request.cardId);
  if (
    !card ||
    answering.has(card.id) ||
    delivering.has(card.id) ||
    queuedDecisions(session.queue).has(card.id)
  )
    throw new Error(CARD_CLOSED);
  const text = request.answers
    ? renderOptionsAnswer(card, request.answers)
    : renderOptionsDelegated(card);
  answering.add(card.id);
  try {
    return await chat.send(text, {
      id: card.id,
      kind: "options",
      title: card.title.slice(0, DECISION_LIMITS.title),
      outcome: request.answers ? "answered" : "delegated",
      reopens: true,
    });
  } finally {
    answering.delete(card.id);
  }
}

/**
 * An answer reached the agent: its card closes now, with how it ended. `scope` is the request
 * the answer itself made, so Undo of the answer opens the card again. A card the agent withdrew
 * meanwhile is already closed.
 */
export async function optionAnswerSent(
  log: ChatStateLog | undefined,
  decision: DecisionRef,
  scope: string | undefined,
): Promise<void> {
  if (decision.kind !== "options" || !log) return;
  if (!log.openCards().some(({ id }) => id === decision.id)) return;
  await log.close(decision.id, scope, decision.outcome);
}

/**
 * Follows an answer from the moment the provider is handed it. Until the provider takes it the
 * card shows as answered and takes no second answer; then it closes (`optionAnswerSent`). When
 * the provider refuses it, `refused` runs and the card can be answered again. `settled` runs
 * last either way, so the chat can publish what changed.
 */
export function trackAnswer(
  log: ChatStateLog | undefined,
  decision: DecisionRef,
  scope: string | undefined,
  receipt: Promise<boolean>,
  refused: () => void,
  settled: () => void,
): void {
  delivering.add(decision.id);
  void receipt
    .catch(() => false)
    .then(async (sent) => {
      if (sent) await optionAnswerSent(log, decision, scope);
      else refused();
    })
    .catch(() => {})
    .finally(() => {
      delivering.delete(decision.id);
      settled();
    });
}

/** The person's answer to either kind of card in a project chat: options, or an assistant change. */
export function answerChatCard<T>(
  request:
    | { type: "answer-options"; cardId: string; answers?: readonly OptionAnswer[] | undefined }
    | { type: "answer-assistant-change"; id: string; cardId: string; confirmed: boolean },
  chat: CardChat<
    T,
    CardSession & {
      campaign?: { id: string } | undefined;
      archived: boolean;
      revoked: boolean;
      run?: { id: string } | null | undefined;
    }
  > & { changes: Pick<AssistantChanges, "answer"> },
): Promise<T> {
  if (request.type === "answer-options") return answerOptionCard(request, chat);
  // As in Relay's chat, an answer counts only from the chat's current run.
  const session = chat.session();
  if (session.run?.id !== request.id)
    return Promise.reject(new Error("This orchestration chat is no longer current"));
  return answerInChat(chat.changes, session, request, chat.send);
}

/** A card as a chat's snapshot carries it, with whether its answer waits to be sent. */
export type OptionCardView = OptionCard & { sending?: true };

/** The open cards as a chat's snapshot carries them: absent when there are none. */
export function optionCardView(
  log: ChatStateLog | undefined,
  queue?: readonly QueuedMessage[],
): { optionCards?: OptionCardView[] } {
  const cards = log?.openCards() ?? [];
  const sending = queuedDecisions(queue);
  return cards.length
    ? {
        optionCards: cards.map((card) =>
          sending.has(card.id) || delivering.has(card.id) ? { ...card, sending: true } : card,
        ),
      }
    : {};
}
