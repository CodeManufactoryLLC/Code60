import { describe, expect, it } from "vitest";
import { DECISION_LIMITS, parseDecisionCancel, parseDecisionRequest } from "./index.js";

describe("decision bridge", () => {
  const requestId = crypto.randomUUID();
  const choice = {
    id: "next",
    type: "choice",
    instructions: "What must happen next?",
    options: [{ label: "retry", description: "run it again" }, { label: "escalate" }],
  };
  const request = (questions: unknown[], state = "The tests failed.") => ({
    requestId,
    state,
    questions,
  });
  it("accepts the three question types and keeps the option order", () => {
    const parsed = parseDecisionRequest(
      request([
        choice,
        { id: "urgency", type: "score", instructions: "How urgent?", levels: ["low", "high"] },
        { id: "failed", type: "boolean", instructions: "Did the tests fail?" },
      ]),
    );
    expect(parsed.questions.map((question) => question.type)).toEqual([
      "choice",
      "score",
      "boolean",
    ]);
    expect(parsed.questions[0]).toEqual(choice);
    expect(parseDecisionCancel(requestId)).toBe(requestId);
  });
  it("rejects unbounded, ambiguous and unknown input", () => {
    const option = (label: string) => ({ label });
    for (const value of [
      request([]),
      request(Array(DECISION_LIMITS.questions + 1).fill(choice)),
      request([choice, choice]),
      request([choice], " \n "),
      request([choice], "x".repeat(DECISION_LIMITS.state + 1)),
      request([{ ...choice, options: [option("only")] }]),
      request([{ ...choice, options: [option("same"), option("same")] }]),
      request([
        {
          ...choice,
          options: Array.from({ length: DECISION_LIMITS.options + 1 }, (_, i) => option(`${i}`)),
        },
      ]),
      request([{ ...choice, instructions: "" }]),
      request([{ ...choice, type: "score" }]),
      request([{ id: "x", type: "boolean", instructions: "Yes?", model: "remote" }]),
      request([{ id: "x", type: "text", instructions: "Write an answer" }]),
      { ...request([choice]), requestId: "x" },
      { ...request([choice]), modelRoot: "/private" },
    ])
      expect(() => parseDecisionRequest(value)).toThrow();
    expect(() => parseDecisionCancel("x")).toThrow();
  });
});
