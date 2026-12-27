import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DecisionRef, QueuedMessage } from "../bridge/index.js";
import { DECISION_ANSWER_HEADING } from "../bridge/index.js";
import { ChatStateLog } from "./chat-state-store.js";
import {
  answerOptionCard,
  optionAnswerSent,
  optionCardView,
  queuedDecisions,
  trackAnswer,
} from "./option-card-actions.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function asked() {
  const root = await mkdtemp(join(tmpdir(), "code60-cards-"));
  roots.push(root);
  const log = await ChatStateLog.open(root);
  const { cardId } = (await log.ask(
    {
      title: "Export",
      questions: [
        {
          label: "Format",
          question: "Which format?",
          answer: "one",
          options: [{ label: "CSV" }, { label: "JSON" }],
        },
      ],
    },
    "c1",
  )) as { cardId: string };
  return { log, cardId };
}

/** A queue item that carries an answer to `decision`. */
const queued = (decision: DecisionRef): QueuedMessage => ({
  id: "0d4f7c1e-2b3a-4c5d-8e6f-7a8b9c0d1e2f",
  text: "answer",
  queuedAt: 1,
  state: "waiting",
  decision,
});

describe("answering an option card", () => {
  it("sends the answer with its decision and leaves the card open until it is delivered", async () => {
    const { log, cardId } = await asked();
    const sent: { text: string; decision: DecisionRef }[] = [];
    const chat = {
      session: () => ({ workingState: log, queue: [] }),
      send: vi.fn(async (text: string, decision: DecisionRef) => {
        sent.push({ text, decision });
        return "sent";
      }),
    };
    expect(await answerOptionCard({ cardId, answers: [{ picked: [0] }] }, chat)).toBe("sent");
    expect(sent[0]?.text.startsWith(DECISION_ANSWER_HEADING)).toBe(true);
    expect(sent[0]?.text).toContain(`Decision ${cardId}: Which format?`);
    expect(sent[0]?.decision).toEqual({
      id: cardId,
      kind: "options",
      title: "Export",
      outcome: "answered",
      reopens: true,
    });
    // A click does not close the card: only delivery does.
    expect(log.openCards().map(({ id }) => id)).toEqual([cardId]);
  });

  it("says You decide only when no answers are given, and marks it as delegated", async () => {
    const { log, cardId } = await asked();
    const send = vi.fn(async (_text: string, _decision: DecisionRef) => undefined);
    await answerOptionCard({ cardId }, { session: () => ({ workingState: log }), send });
    expect(send.mock.calls[0]?.[0]).toContain("Answer: You decide.");
    expect(send.mock.calls[0]?.[1]).toMatchObject({ outcome: "delegated", reopens: true });
  });

  it("refuses a second answer while the first waits to be sent, and an unknown card", async () => {
    const { log, cardId } = await asked();
    const send = vi.fn(async () => undefined);
    const waiting = queued({ id: cardId, kind: "options", title: "Export", outcome: "answered" });
    await expect(
      answerOptionCard(
        { cardId, answers: [{ picked: [0] }] },
        { session: () => ({ workingState: log, queue: [waiting] }), send },
      ),
    ).rejects.toThrow("no longer open");
    await expect(
      answerOptionCard(
        { cardId: "6f3c2a10-4b7e-4d21-9c8a-1e5d7b0f2a43" },
        { session: () => ({ workingState: log }), send },
      ),
    ).rejects.toThrow("no longer open");
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps the card open when the send is refused, so it can be answered again", async () => {
    const { log, cardId } = await asked();
    const chat = {
      session: () => ({ workingState: log }),
      send: vi.fn(async (): Promise<void> => {
        throw new Error("The provider refused the message");
      }),
    };
    await expect(answerOptionCard({ cardId }, chat)).rejects.toThrow("refused");
    expect(log.openCards()).toHaveLength(1);
    chat.send.mockResolvedValueOnce(undefined);
    await answerOptionCard({ cardId }, chat);
    expect(chat.send).toHaveBeenCalledTimes(2);
  });
});

describe("a delivered answer", () => {
  it("closes its card under the answer's own request, so Undo opens it again", async () => {
    const { log, cardId } = await asked();
    const decision: DecisionRef = {
      id: cardId,
      kind: "options",
      title: "Export",
      outcome: "answered",
      reopens: true,
    };
    await optionAnswerSent(log, decision, "c2");
    expect(log.openCards()).toEqual([]);
    // The agent withdrew it meanwhile, or the answer was delivered twice: nothing to close.
    await expect(optionAnswerSent(log, decision, "c2")).resolves.toBeUndefined();
    await log.rewind("c2");
    expect(log.openCards().map(({ id }) => id)).toEqual([cardId]);
  });

  it("closes nothing for another kind of decision, or without a record", async () => {
    const { log, cardId } = await asked();
    await optionAnswerSent(
      log,
      { id: cardId, kind: "question", title: "Export", outcome: "answered" },
      "c2",
    );
    await optionAnswerSent(
      undefined,
      { id: cardId, kind: "options", title: "Export", outcome: "answered" },
      "c2",
    );
    expect(log.openCards()).toHaveLength(1);
  });
});

describe("an answer on its way to the provider", () => {
  const decision = (id: string): DecisionRef => ({
    id,
    kind: "options",
    title: "Export",
    outcome: "answered",
    reopens: true,
  });

  it("shows the card as answered and takes no second answer until the provider took it", async () => {
    const { log, cardId } = await asked();
    let take: (sent: boolean) => void = () => {};
    const receipt = new Promise<boolean>((resolve) => {
      take = resolve;
    });
    const settled = vi.fn();
    const refused = vi.fn();
    trackAnswer(log, decision(cardId), "c2", receipt, refused, settled);
    expect(optionCardView(log, []).optionCards).toMatchObject([{ id: cardId, sending: true }]);
    const send = vi.fn(async () => undefined);
    await expect(
      answerOptionCard({ cardId }, { session: () => ({ workingState: log }), send }),
    ).rejects.toThrow("no longer open");
    take(true);
    await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
    expect(log.openCards()).toEqual([]);
    expect(refused).not.toHaveBeenCalled();
  });

  it("leaves the card to be answered again when the provider refused the answer", async () => {
    const { log, cardId } = await asked();
    const settled = vi.fn();
    const refused = vi.fn();
    trackAnswer(
      log,
      decision(cardId),
      "c2",
      Promise.reject(new Error("refused")),
      refused,
      settled,
    );
    await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
    expect(refused).toHaveBeenCalledOnce();
    expect(optionCardView(log, []).optionCards?.[0]).not.toHaveProperty("sending");
    const send = vi.fn(async () => "sent");
    expect(
      await answerOptionCard({ cardId }, { session: () => ({ workingState: log }), send }),
    ).toBe("sent");
  });
});

describe("the cards a chat shows", () => {
  it("marks a card whose answer waits in the queue", async () => {
    const { log, cardId } = await asked();
    expect(optionCardView(undefined)).toEqual({});
    expect(optionCardView(log, []).optionCards?.[0]).not.toHaveProperty("sending");
    const waiting = queued({ id: cardId, kind: "options", title: "Export", outcome: "answered" });
    expect(queuedDecisions([waiting, { ...waiting, decision: undefined }])).toEqual(
      new Set([cardId]),
    );
    expect(optionCardView(log, [waiting]).optionCards).toMatchObject([
      { id: cardId, sending: true },
    ]);
    expect(queuedDecisions(undefined).size).toBe(0);
  });
});
