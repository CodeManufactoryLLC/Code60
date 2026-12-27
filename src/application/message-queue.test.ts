import { describe, expect, it } from "vitest";
import type { DecisionRef } from "../bridge/index.js";
import {
  clearQueue,
  contentOf,
  emptyQueue,
  enqueue,
  keepUnsent,
  QueueFile,
  queueLocked,
  queueView,
  withdrawQueued,
} from "./message-queue.js";

// An answer whose card is still open, and one whose change is already made.
const open: DecisionRef = {
  id: "card",
  kind: "options",
  title: "Export",
  outcome: "answered",
  reopens: true,
};
const recorded: DecisionRef = {
  id: "change",
  kind: "assistant-change",
  title: "Create assistant",
  outcome: "approved",
};

describe("answers in the message queue", () => {
  it("keeps the decision on a queued answer and in what views show", () => {
    const state = emptyQueue();
    const item = enqueue(state, { text: "answer", decision: open });
    expect(item.decision).toEqual(open);
    expect(contentOf({ text: "typed" })).toEqual({ text: "typed" });
    expect(queueView(state, true).queued?.[0]?.decision).toEqual(open);
  });

  it("lets an open card's answer be taken back, but never edited as text", () => {
    const state = emptyQueue();
    const item = enqueue(state, { text: "answer", decision: open });
    expect(queueLocked(item)).toBe(false);
    expect(() => withdrawQueued(state, item.id, "edit")).toThrow("answer again on its card");
    expect(state.queue).toHaveLength(1);
    expect(withdrawQueued(state, item.id, "remove").id).toBe(item.id);
    expect(state.queue).toEqual([]);
  });

  it("keeps a recorded answer in the queue until it is sent", () => {
    const state = emptyQueue();
    const typed = enqueue(state, { text: "typed" });
    const item = enqueue(state, { text: "answer", decision: recorded });
    expect(queueLocked(item)).toBe(true);
    expect(queueLocked(typed)).toBe(false);
    for (const mode of ["remove", "edit"] as const)
      expect(() => withdrawQueued(state, item.id, mode)).toThrow("already recorded");
    // Clear all removes what the person typed and nothing they already decided.
    clearQueue(state);
    expect(state.queue.map(({ id }) => id)).toEqual([item.id]);
    expect(() => withdrawQueued(emptyQueueWith(typed.text), "missing", "remove")).toThrow(
      "no longer in the queue",
    );
  });

  it("puts a refused recorded answer back at the head as failed, once", () => {
    const state = emptyQueue();
    enqueue(state, { text: "typed" });
    keepUnsent(state, { text: "answer", decision: recorded });
    keepUnsent(state, { text: "answer", decision: recorded });
    expect(state.queue.map(({ text, state: itemState }) => [text, itemState])).toEqual([
      ["answer", "failed"],
      ["typed", "held"],
    ]);
    expect(state.queue[0]).toMatchObject({ error: "The answer was not sent.", decision: recorded });
    expect(state.queueHeld).toBe(true);
    // A message that answers nothing is not kept.
    const other = emptyQueue();
    keepUnsent(other, { text: "typed" });
    expect(other.queue).toEqual([]);
  });
});

describe("the saved queue file", () => {
  /** A file kept in memory, as the store reads and writes it. */
  function saved() {
    const written: { format: number; queues: Record<string, unknown[]> }[] = [];
    const file = new QueueFile("/queues.json", {
      read: async () => {
        const last = written.at(-1);
        if (!last) throw Object.assign(new Error("missing"), { code: "ENOENT" });
        return last;
      },
      write: async (_path, value) => {
        written.push(value as (typeof written)[number]);
      },
    });
    return { file, written };
  }

  it("writes the lowest format that holds the queue: 3 only with an answer to a card", async () => {
    const { file, written } = saved();
    const state = emptyQueue();
    enqueue(state, { text: "typed" });
    await file.save(new Map([["run", state]]));
    expect(written.at(-1)?.format).toBe(1);
    enqueue(state, { text: "answer", decision: recorded });
    await file.save(new Map([["run", state]]));
    expect(written.at(-1)?.format).toBe(3);
    // It reads back with the decision, so a restart still knows what the message answers.
    expect((await file.load()).get("run")?.[1]?.decision).toEqual(recorded);
  });
});

/** A queue with one typed message, for the error a missing id gives. */
function emptyQueueWith(text: string) {
  const state = emptyQueue();
  enqueue(state, { text });
  return state;
}
