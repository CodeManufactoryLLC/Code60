import { expect, it } from "vitest";
import type { RunEvent } from "../core/index.js";
import { ConversationReplies } from "./conversation-replies.js";

const event = (value: object) =>
  ({ runId: "chat", at: "2026-11-12T00:00:00Z", ...value }) as RunEvent;
it("counts only the first substantive reply in each turn, including silent and failed turns", () => {
  const replies = new ConversationReplies();
  const events = [
    event({ type: "prompt", turn: 1, text: "First" }),
    event({ type: "message", text: " \n" }),
    event({ type: "thought", text: "Thinking" }),
    event({ type: "message", text: "First reply" }),
    event({ type: "message", text: "More" }),
    event({ type: "turnEnd", turn: 1, stopReason: "end_turn" }),
    event({ type: "prompt", turn: 2, text: "Silent" }),
    event({ type: "turnEnd", turn: 2, stopReason: "cancelled" }),
    event({ type: "status", status: "running", turn: 3 }),
    event({ type: "message", text: "Third reply" }),
  ];
  for (const entry of events) replies.event(entry);
  expect(replies.snapshot()).toEqual({ count: 2, lastTurn: 3, finishedTurn: 1 });
  replies.reset(events);
  expect(replies.snapshot()).toEqual({ count: 2, lastTurn: 3, finishedTurn: 1 });
  replies.reset();
  expect(replies.snapshot()).toEqual({ count: 0, lastTurn: 0 });
  replies.event(event({ type: "message", text: "Legacy reply without prompt" }));
  expect(replies.snapshot()).toEqual({ count: 1, lastTurn: 1 });
});

it("keeps the summary constant-size across a long conversation", () => {
  const replies = new ConversationReplies();
  for (let turn = 1; turn <= 100_000; turn++) {
    replies.event(event({ type: "prompt", turn, text: "Task" }));
    replies.event(event({ type: "message", text: "Reply" }));
    replies.event(event({ type: "message", text: "Chunk" }));
  }
  expect(replies.snapshot()).toEqual({ count: 100_000, lastTurn: 100_000 });
  expect(JSON.stringify(replies).length).toBeLessThan(96);
});

it("names the last turn that finished with a reply and the last turn that failed", () => {
  const replies = new ConversationReplies();
  replies.event(event({ type: "prompt", turn: 1, text: "First" }));
  replies.event(event({ type: "message", text: "Streaming" }));
  // A reply still streaming has not finished.
  expect(replies.snapshot()).toEqual({ count: 1, lastTurn: 1 });
  replies.event(event({ type: "turnEnd", turn: 1, stopReason: "end_turn", outcome: "finished" }));
  expect(replies.snapshot()).toEqual({ count: 1, lastTurn: 1, finishedTurn: 1 });
  // A turn with no reply, such as a worker result taken in silently, finishes nothing new.
  replies.event(event({ type: "prompt", turn: 2, text: "Worker result", origin: "automatic" }));
  replies.event(event({ type: "turnEnd", turn: 2, stopReason: "end_turn", outcome: "finished" }));
  expect(replies.snapshot()).toEqual({ count: 1, lastTurn: 1, finishedTurn: 1 });
  // A turn that times out, or a run that fails mid-turn, names the failed turn.
  replies.event(event({ type: "prompt", turn: 3, text: "Slow" }));
  replies.event(event({ type: "turnEnd", turn: 3, stopReason: "end_turn", outcome: "timed_out" }));
  expect(replies.snapshot()).toMatchObject({ failedTurn: 3 });
  replies.event(event({ type: "prompt", turn: 4, text: "Crash" }));
  replies.event(event({ type: "message", text: "Partial" }));
  replies.event(event({ type: "status", status: "failed", reason: "exit 1", turn: 4 }));
  expect(replies.snapshot()).toEqual({ count: 2, lastTurn: 4, finishedTurn: 1, failedTurn: 4 });
  // An idle status that closes a turn with a reply finishes it too, for records without turnEnd.
  replies.event(event({ type: "prompt", turn: 5, text: "Again" }));
  replies.event(event({ type: "message", text: "Done" }));
  replies.event(event({ type: "status", status: "idle", turn: 5 }));
  expect(replies.snapshot()).toEqual({ count: 3, lastTurn: 5, finishedTurn: 5, failedTurn: 4 });
  // A cancelled turn is the person's own stop, not a failure.
  replies.event(event({ type: "prompt", turn: 6, text: "Stop" }));
  replies.event(event({ type: "turnEnd", turn: 6, stopReason: "cancelled", outcome: "cancelled" }));
  expect(replies.snapshot()).toMatchObject({ failedTurn: 4 });
  replies.reset();
  expect(replies.snapshot()).toEqual({ count: 0, lastTurn: 0 });
});
