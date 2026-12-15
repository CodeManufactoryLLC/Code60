import { describe, expect, it } from "vitest";
import {
  workflowDeliveryRows,
  workflowLimitRows,
  workflowQuestionLines,
} from "./workflow-task-list.js";

describe("workflowQuestionLines", () => {
  it("shows each line of a question, naming the task only when the text does not already", () => {
    const text =
      "Fix 1 did not finish after 3 tries.\nWhy: It is wrong.\nAnswer to give it 2 more tries.";
    expect(workflowQuestionLines({ task: "Fix 1", text })).toEqual([
      "Fix 1 did not finish after 3 tries.",
      "Why: It is wrong.",
      "Answer to give it 2 more tries.",
    ]);
    expect(workflowQuestionLines({ task: "T2", text: "Which port?" })).toEqual(["T2: Which port?"]);
    expect(workflowQuestionLines({ task: "", text: "Which port?" })).toEqual(["Which port?"]);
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
