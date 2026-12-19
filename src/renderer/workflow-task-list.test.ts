import { describe, expect, it } from "vitest";
import type { WorkflowRecord } from "../bridge/index.js";
import {
  holderWaitingText,
  workflowDeliveryRows,
  workflowLimitRows,
  workflowWaitingText,
  workflowWaitsForAnswer,
} from "./workflow-task-list.js";

describe("workflowWaitsForAnswer", () => {
  const record = (snapshot: object | undefined, stopPending?: boolean) =>
    ({ snapshot, stopPending }) as unknown as WorkflowRecord;

  it("waits while it needs input or holds a question, until it stops or ends", () => {
    expect(workflowWaitsForAnswer(record({ status: "needs_input" }))).toBe(true);
    expect(workflowWaitsForAnswer(record({ status: "paused", decision: { id: "q" } }))).toBe(true);
    expect(workflowWaitsForAnswer(record({ status: "running", decisions: [{ id: "q" }] }))).toBe(
      true,
    );
    expect(workflowWaitsForAnswer(record({ status: "running" }))).toBe(false);
    expect(workflowWaitsForAnswer(record({ status: "needs_input" }, true))).toBe(false);
    expect(workflowWaitsForAnswer(record({ status: "failed", decision: { id: "q" } }))).toBe(false);
    expect(workflowWaitsForAnswer(record(undefined))).toBe(false);
  });
});

/** A local time today, as the views show it, and as the saved escalation holds it. */
const at = (hours: number, minutes: number) => new Date(2026, 11, 18, hours, minutes).toISOString();
const SPEC = "spec:550e8400-e29b-41d4-a716-446655440000" as const;

describe("holderWaitingText", () => {
  it("names each holder and when the item moves on to the next step", () => {
    expect(holderWaitingText({ holder: SPEC, movesAt: at(14, 20) })).toBe(
      "Waiting on the Work Owner, Relay next at 14:20",
    );
    expect(holderWaitingText({ holder: "relay", movesAt: at(14, 50) })).toBe(
      "Waiting on Relay, you next at 14:50",
    );
    expect(holderWaitingText({ holder: "chat:run-1", movesAt: at(9, 5) })).toBe(
      "Waiting on the chat that started it, you next at 09:05",
    );
    expect(
      holderWaitingText(
        { holder: "assistant:helper", movesAt: at(9, 5) },
        { assistantName: (id) => (id === "helper" ? "Release Helper" : undefined) },
      ),
    ).toBe("Waiting on Release Helper, you next at 09:05");
    expect(holderWaitingText({ holder: "assistant:helper", movesAt: null })).toBe(
      "Waiting on its Custom Assistant",
    );
  });

  it("says the person holds it, with no next step", () => {
    expect(holderWaitingText({ holder: null, movesAt: null })).toBe("Waiting on you");
  });

  it("keeps a plain line for a holder or a time it cannot read", () => {
    expect(holderWaitingText({ holder: "nobody" as never, movesAt: at(9, 5) })).toBe(
      "Waiting for an answer",
    );
    expect(holderWaitingText({ holder: "relay", movesAt: "soon" })).toBe("Waiting on Relay");
  });
});

describe("workflowWaitingText", () => {
  const held = (holder: string | null, movesAt: string | null) =>
    ({ itemId: "w:q", holder, movesAt, since: at(9, 0), delivered: true, history: [] }) as never;

  it("names who holds the question now, whoever owns the workflow", () => {
    const origin = { kind: "factory", taskId: "t", specId: "s", specRevision: 1 } as const;
    expect(
      workflowWaitingText({ origin, owner: SPEC, escalations: [held(SPEC, at(14, 20))] }),
    ).toBe("Waiting on the Work Owner, Relay next at 14:20");
    expect(
      workflowWaitingText({ origin, owner: SPEC, escalations: [held("relay", at(14, 50))] }),
    ).toBe("Waiting on Relay, you next at 14:50");
    expect(workflowWaitingText({ origin, owner: SPEC, escalations: [held(null, null)] })).toBe(
      "Waiting on you",
    );
  });

  it("puts a question at the person first, then the one that moves on soonest", () => {
    const escalations = [held("relay", at(15, 0)), held("relay", at(14, 0))];
    expect(workflowWaitingText({ escalations })).toBe("Waiting on Relay, you next at 14:00");
    expect(workflowWaitingText({ escalations: [...escalations, held(null, null)] })).toBe(
      "Waiting on you",
    );
  });

  it("names the owner, or what started an older record, until a holder is saved", () => {
    expect(
      workflowWaitingText({
        origin: { kind: "factory", taskId: "t", specId: "s", specRevision: 1 },
      }),
    ).toBe("Waiting on its Work Owner");
    expect(workflowWaitingText({ origin: { kind: "chat", chatId: "c", projectId: "p" } })).toBe(
      "Waiting on the chat that started it",
    );
    expect(workflowWaitingText({ owner: "relay" })).toBe("Waiting on Relay");
    expect(workflowWaitingText({ owner: "assistant:helper" })).toBe(
      "Waiting on its Custom Assistant",
    );
    expect(workflowWaitingText({})).toBe("Waiting for an answer");
  });
});

describe("workflowLimitRows", () => {
  it("shows what each limit has used of what it allows, and what a person added", () => {
    expect(
      workflowLimitRows(
        {
          limits: [
            { kind: "time", used: 61, allowed: 90, added: 45 },
            { kind: "retries", taskIndex: 1, used: 1, allowed: 1, added: 0 },
            { kind: "retries", taskIndex: 0, used: 3, allowed: 4, added: 2 },
            { kind: "retries", taskIndex: 9, used: 0, allowed: 1, added: 1 },
          ],
        },
        [{ name: "Parser" }, { name: "Printer" }],
      ),
    ).toEqual([
      { label: "Running time", value: "61 of 90 minutes (45 minutes added)" },
      { label: "Retries: Printer", value: "1 of 1 retry" },
      { label: "Retries: Parser", value: "3 of 4 retries (2 retries added)" },
      { label: "Retries", value: "0 of 1 retry (1 retry added)" },
    ]);
    expect(workflowLimitRows({}, [])).toEqual([]);
    expect(workflowLimitRows(undefined, [])).toEqual([]);
  });
});

describe("workflowDeliveryRows", () => {
  it("lists each step taken with the finished work, in order, with its latest note", () => {
    expect(
      workflowDeliveryRows({
        delivery: [
          { stage: "push and pull request", note: "Pushed code60/factory-7.", at: "t1" },
          { stage: "review", note: "The reviewer approved commit abc1234.", at: "t2" },
        ],
      }),
    ).toEqual([
      { label: "After the build 1: push and pull request", value: "Pushed code60/factory-7." },
      { label: "After the build 2: review", value: "The reviewer approved commit abc1234." },
    ]);
    expect(workflowDeliveryRows({})).toEqual([]);
    expect(workflowDeliveryRows(undefined)).toEqual([]);
  });
});
