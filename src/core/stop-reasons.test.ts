import { describe, expect, it } from "vitest";
import { DEFAULT_PROMPT_TEMPLATES, stopReasonSchema } from "../contracts/index.js";
import { decisionAnswerSender, isPersonTurn } from "./person-senders.js";
import { scheduleRunSender } from "./senders.js";
import {
  classifyStop,
  continueByButton,
  isLimitStop,
  limitName,
  renderContinue,
} from "./stop-reasons.js";

describe("classifyStop", () => {
  it.each([
    ["end_turn", { status: "finished" }],
    ["cancelled", { status: "cancelled", reason: "the turn was cancelled" }],
    ["refusal", { status: "failed", reason: "turn 3 was refused by the agent (refusal)" }],
    [
      "max_tokens",
      { status: "limited", reason: "turn 3 stopped at the output token limit (max_tokens)" },
    ],
    [
      "max_turn_requests",
      {
        status: "limited",
        reason: "turn 3 stopped at the turn request limit (max_turn_requests)",
      },
    ],
  ] as const)("classifies %s", (stopReason, expected) => {
    expect(classifyStop(stopReason, 3)).toEqual(expected);
  });

  it("covers every stop reason in the schema", () => {
    for (const reason of stopReasonSchema.options) {
      expect(() => classifyStop(reason, 1)).not.toThrow();
    }
    expect(stopReasonSchema.options).toHaveLength(5);
  });

  it("names only the two limit stops", () => {
    expect(stopReasonSchema.options.filter(isLimitStop)).toEqual([
      "max_tokens",
      "max_turn_requests",
    ]);
    expect(limitName("max_tokens")).toBe("output token limit");
    expect(limitName("max_turn_requests")).toBe("turn request limit");
  });

  it("rejects a stop reason it does not know", () => {
    expect(() => classifyStop("unknown" as never, 1)).toThrow(/Unclassified stop reason/);
  });
});

describe("renderContinue", () => {
  it("names the limit in the default prompt", () => {
    expect(renderContinue("max_tokens", DEFAULT_PROMPT_TEMPLATES)).toBe(
      "Your last turn stopped at the output token limit. Continue the task from where you left off. Do not repeat finished work.",
    );
    expect(renderContinue("max_turn_requests", DEFAULT_PROMPT_TEMPLATES)).toContain(
      "stopped at the turn request limit.",
    );
  });

  it("uses an overridden template", () => {
    expect(
      renderContinue("max_tokens", { "task.continue-after-limit": "Hit the {{limit}}; go on." }),
    ).toBe("Hit the output token limit; go on.");
  });
});

describe("the Continue button", () => {
  it("sends Code60's words on the person's behalf, never as words they typed", () => {
    const { text, sender } = continueByButton("max_tokens", DEFAULT_PROMPT_TEMPLATES);
    expect(text).toBe(renderContinue("max_tokens", DEFAULT_PROMPT_TEMPLATES));
    expect(sender).toMatchObject({
      channel: "request",
      from: { kind: "system" },
      onBehalfOf: { kind: "person" },
      automatic: false,
      part: {
        kind: "instruction",
        author: { kind: "system" },
        authority: "may-instruct",
        promptId: "task.continue-after-limit",
      },
    });
    // It is the person's turn all the same: it gets an Undo point and resumes what Stop held.
    expect(isPersonTurn(sender)).toBe(true);
  });

  it("marks an edited template as edited", () => {
    const edited = continueByButton("max_turn_requests", {
      "task.continue-after-limit": "Hit the {{limit}}; go on.",
    });
    expect(edited.text).toBe("Hit the turn request limit; go on.");
    expect(edited.sender.part?.fingerprint).not.toBe(
      continueByButton("max_turn_requests", DEFAULT_PROMPT_TEMPLATES).sender.part?.fingerprint,
    );
  });
});

describe("whose turn a prompt is", () => {
  it("counts typed messages and answers on a card as the person's, and nothing automatic", () => {
    expect(isPersonTurn(undefined)).toBe(true);
    expect(isPersonTurn(decisionAnswerSender())).toBe(true);
    expect(isPersonTurn("automatic")).toBe(false);
    expect(isPersonTurn(scheduleRunSender())).toBe(false);
  });

  it("sends an answer on a card as Code60, for the person, with the answer's own prompt", () => {
    expect(decisionAnswerSender()).toMatchObject({
      channel: "request",
      from: { kind: "system" },
      onBehalfOf: { kind: "person" },
      automatic: false,
      part: { promptId: "context.decision-answer", authority: "may-instruct" },
    });
  });
});
