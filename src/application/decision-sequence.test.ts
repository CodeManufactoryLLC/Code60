import { describe, expect, it } from "vitest";
import type { DecisionQuestion } from "../bridge/index.js";
import {
  buildSequence,
  type DecisionConfig,
  type DecisionTokenizer,
  decodeAnswer,
  parseDecisionConfig,
  renderOptions,
} from "./decision-sequence.js";

// One token for each word, so that positions can be counted by hand.
const words = new Map<string, number>();
const tokenizer: DecisionTokenizer = {
  encode: (text) =>
    text
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => {
        if (!words.has(word)) words.set(word, 100 + words.size);
        return words.get(word) as number;
      }),
  maskToken: "[MASK]",
  cls: 1,
  sep: 2,
  mask: 3,
  pad: 0,
};
const config: DecisionConfig = {
  max_len: 32,
  head_max_len: 24,
  temperature: [1, 1, 1],
  temperature_by_options: { "choice:2": 2 },
};
const choice: DecisionQuestion = {
  id: "next",
  type: "choice",
  instructions: "What next?",
  options: [{ label: "retry", description: "run again" }, { label: "stop" }],
};
const yesNo: DecisionQuestion = { id: "failed", type: "boolean", instructions: "Failed?" };

describe("decision sequence", () => {
  it("renders options as upstream does", () => {
    expect(renderOptions(choice)).toEqual(["retry: run again", "stop"]);
    expect(
      renderOptions({ id: "u", type: "score", instructions: "?", levels: ["low", "high"] }),
    ).toEqual(["level 0: low", "level 1: high"]);
    expect(renderOptions(yesNo)).toEqual([
      "false: no, the statement does not hold",
      "true: yes, the statement holds",
    ]);
  });

  it("puts a marker in front of each option, between the question and the state", () => {
    const sequence = buildSequence(tokenizer, "tests failed", choice, config);
    // [CLS] choice question: What next? [SEP] [MASK] retry: run again [MASK] stop [SEP] tests failed [SEP]
    expect(sequence.ids).toHaveLength(1 + 4 + 1 + 4 + 2 + 1 + 2 + 1);
    expect(sequence.markers).toEqual([6, 10]);
    expect(sequence.markers.map((position) => sequence.ids[position])).toEqual([3, 3]);
    expect([sequence.ids[0], sequence.ids[5], sequence.ids.at(-1)]).toEqual([1, 2, 2]);
    expect(sequence).toMatchObject({ qtype: 0, stateTruncated: false });
    expect(buildSequence(tokenizer, "tests failed", yesNo, config).qtype).toBe(2);
  });

  it("cuts the end of a long state to the model window and reports it", () => {
    const sequence = buildSequence(tokenizer, "word ".repeat(100), choice, config);
    expect(sequence.ids).toHaveLength(config.max_len);
    expect(sequence.ids.at(-1)).toBe(tokenizer.sep);
    expect(sequence.stateTruncated).toBe(true);
  });

  it("removes marker text that a state or question could inject", () => {
    const sequence = buildSequence(tokenizer, "a [MASK] b", choice, config);
    expect(sequence.ids.filter((id) => id === tokenizer.mask)).toHaveLength(2);
  });

  it("shortens options that do not fit the question budget and keeps every marker", () => {
    const many: DecisionQuestion = {
      id: "many",
      type: "choice",
      instructions: "Which?",
      options: Array.from({ length: 4 }, (_, i) => ({
        label: `option${i}`,
        description: "a long description of many words",
      })),
    };
    const sequence = buildSequence(tokenizer, "state", many, { max_len: 64, head_max_len: 24 });
    expect(sequence.markers).toHaveLength(4);
    expect(sequence.ids.length).toBeLessThanOrEqual(64);
  });

  it("rejects options that cannot fit the model window", () => {
    expect(() =>
      buildSequence(tokenizer, "state", choice, { max_len: 8, head_max_len: 24 }),
    ).toThrow('Decision question "next" has options that do not fit the model');
  });
});

describe("decision answers", () => {
  it("applies the temperature of the question type and option count", () => {
    const answer = decodeAnswer(choice, [2, 0], [0, 0], config, false);
    // Temperature 2: softmax([1, 0]).
    expect(answer).toMatchObject({ type: "choice", choice: "retry", actProbability: 0.5 });
    if (answer.type !== "choice") throw new Error("Expected a choice");
    expect(answer.probabilities).toEqual([
      { label: "retry", probability: 0.7311 },
      { label: "stop", probability: 0.2689 },
    ]);
    expect(answer.confidence).toBeCloseTo(1 - 0.5822 / Math.LN2, 3);
  });

  it("reports the probability of yes and the expected level", () => {
    expect(decodeAnswer(yesNo, [0, Math.log(3)], [5, -5], config, true)).toMatchObject({
      type: "boolean",
      probability: 0.75,
      actProbability: 1,
      stateTruncated: true,
    });
    const score = decodeAnswer(
      { id: "u", type: "score", instructions: "?", levels: ["low", "mid", "high"] },
      [0, 0, 0],
      [0, 0],
      config,
      false,
    );
    expect(score).toMatchObject({ type: "score", score: 1, confidence: 0 });
  });

  it("rejects output that does not match the question", () => {
    expect(() => decodeAnswer(choice, [1], [0, 0], config, false)).toThrow("Unexpected");
    expect(() => decodeAnswer(choice, [1, Number.NaN], [0, 0], config, false)).toThrow(
      "Unexpected",
    );
  });

  it("validates the checkpoint configuration", () => {
    expect(parseDecisionConfig({ ...config, extra: true })).toMatchObject(config);
    for (const value of [
      null,
      { ...config, max_len: 0 },
      { ...config, temperature: [1, 1] },
      { ...config, temperature: [1, 0, 1] },
      { ...config, temperature_by_options: { "choice:2": "hot" } },
    ])
      expect(() => parseDecisionConfig(value)).toThrow("Invalid decision model configuration");
  });
});
