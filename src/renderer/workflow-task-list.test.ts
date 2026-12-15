import { describe, expect, it } from "vitest";
import { workflowQuestionLines } from "./workflow-task-list.js";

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
