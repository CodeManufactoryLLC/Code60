import { describe, expect, it } from "vitest";
import {
  mayAnswerWorkflow,
  WORKFLOW_ANSWER_REFUSAL,
  WORKFLOW_PERMISSION_REFUSAL,
} from "./workflow-answer-authority.js";

const SPEC = "spec:6f1c2a4e-1b2c-4d3e-8f90-a1b2c3d4e5f6";

describe("mayAnswerWorkflow", () => {
  it("lets the recorded owner answer a question", () => {
    expect(
      mayAnswerWorkflow({
        caller: "relay",
        recordedOwner: "relay",
        holder: null,
        kind: "question",
      }),
    ).toEqual({ allowed: true });
    expect(
      mayAnswerWorkflow({
        caller: "assistant:helper",
        recordedOwner: "assistant:helper",
        holder: undefined,
        kind: "question",
      }),
    ).toEqual({ allowed: true });
  });

  it("lets the current holder answer a question it was passed", () => {
    expect(
      mayAnswerWorkflow({
        caller: "relay",
        recordedOwner: SPEC,
        holder: "relay",
        kind: "question",
      }),
    ).toEqual({ allowed: true });
  });

  it("refuses a caller that neither owns nor holds the question", () => {
    const refused = { allowed: false, reason: WORKFLOW_ANSWER_REFUSAL };
    expect(
      mayAnswerWorkflow({
        caller: "chat:run-1",
        recordedOwner: SPEC,
        holder: "relay",
        kind: "question",
      }),
    ).toEqual(refused);
    // Once the question is with the person, only the recorded owner may still answer.
    expect(
      mayAnswerWorkflow({ caller: "relay", recordedOwner: SPEC, holder: null, kind: "question" }),
    ).toEqual(refused);
    // An older record without an owner or a holder lets nobody in through this rule.
    expect(
      mayAnswerWorkflow({
        caller: "relay",
        recordedOwner: undefined,
        holder: undefined,
        kind: "question",
      }),
    ).toEqual(refused);
  });

  it("keeps the refusal for permission requests, even for the owner", () => {
    const refused = { allowed: false, reason: WORKFLOW_PERMISSION_REFUSAL };
    expect(
      mayAnswerWorkflow({
        caller: "relay",
        recordedOwner: "relay",
        holder: "relay",
        kind: "permission",
      }),
    ).toEqual(refused);
    // An older record does not say which kind a decision is; it counts as a permission.
    expect(
      mayAnswerWorkflow({
        caller: "relay",
        recordedOwner: "relay",
        holder: "relay",
        kind: undefined,
      }),
    ).toEqual(refused);
  });
});
