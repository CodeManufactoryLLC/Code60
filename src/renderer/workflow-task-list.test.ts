import { describe, expect, it } from "vitest";
import type { WorkflowRecord } from "../bridge/index.js";
import {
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

describe("workflowWaitingText", () => {
  it("names the conversation that owns the workflow", () => {
    expect(
      workflowWaitingText({ kind: "factory", taskId: "t", specId: "s", specRevision: 1 }),
    ).toBe("Waiting on its Work Owner");
    expect(workflowWaitingText({ kind: "chat", chatId: "c", projectId: "p" })).toBe(
      "Waiting on the chat that started it",
    );
    expect(workflowWaitingText(undefined)).toBe("Waiting for an answer");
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
