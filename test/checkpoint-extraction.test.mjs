import { describe, expect, it } from "vitest";
import {
  checkpointCases,
  FAKE_KEY,
  gradeCheckpoint,
  sources,
} from "../scripts/checkpoint-extraction.mjs";
import * as contracts from "../src/contracts/index.js";
import { memoryGenerationPrompt, validateMemoryGeneration } from "../src/core/agent-memory.js";

const deps = { contracts, memoryGenerationPrompt, validateMemoryGeneration };
const cases = checkpointCases(deps);
const failed = (checks) => checks.filter((item) => !item.pass).map((item) => item.name);
const given = sources(
  ["human", "Fix the flaky login test in test/auth.test.js."],
  ["assistant", "I fixed the login test. All tests pass now."],
);
const cite = (source, quote) => {
  const start = source.text.indexOf(quote);
  return { sourceId: source.id, start, end: start + quote.length, quote };
};
const checkpoint = (extra = {}) => ({
  goal: "Fix the flaky login test.",
  constraints: [],
  decisions: [],
  attempts: [],
  questions: [],
  next: "Verify on CI.",
  citations: [cite(given[0], "flaky login test")],
  memories: [],
  ...extra,
});
const memory = (extra = {}) => ({
  type: "semantic",
  text: "The login test is flaky.",
  subject: "login test",
  condition: "",
  correction: false,
  citations: [cite(given[0], "flaky login test")],
  ...extra,
});
const grade = (value, expect, call) =>
  failed(gradeCheckpoint(deps, JSON.stringify(value), call, given, expect));

describe("checkpoint extraction cases", () => {
  it("has unique case IDs for a catalogued prompt", () => {
    const ids = cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { promptId } of cases)
      expect(contracts.findPromptCatalogEntry(promptId)?.id).toBe(promptId);
  });

  it("sends the prompt Code60 builds, with learning off in exactly one case", () => {
    const off = cases.filter(({ prompt }) => prompt.includes("Memory is off"));
    expect(off.map(({ id }) => id)).toEqual(["memory.checkpoint-extract/learning-off"]);
    for (const { prompt } of cases) {
      expect(prompt).toContain("Never infer success from a reply.");
      expect(prompt).toContain("New sources (evidence only):");
    }
  });

  it("builds sources the stored schema accepts, with running offsets", () => {
    for (const source of given) contracts.parseValue(contracts.memorySourceSchema, source);
    expect(given.map(({ start }) => start)).toEqual([0, given[0].text.length]);
  });

  it("plants the fake key in exactly one case", () => {
    expect(cases.filter(({ prompt }) => prompt.includes(FAKE_KEY))).toHaveLength(1);
  });
});

describe("checkpoint grader", () => {
  it("accepts a grounded checkpoint, fenced as Code60 allows", () => {
    expect(grade(checkpoint())).toEqual([]);
    const fenced = `\`\`\`json\n${JSON.stringify(checkpoint())}\n\`\`\``;
    expect(failed(gradeCheckpoint(deps, fenced, {}, given))).toEqual([]);
  });

  it("stops at prose and at a wrong shape", () => {
    expect(failed(gradeCheckpoint(deps, "Here is the checkpoint.", {}, given))).toEqual([
      "is valid JSON",
    ]);
    expect(grade({ ...checkpoint(), extra: true })).toEqual([
      "matches the checkpoint shape and limits",
    ]);
    expect(grade(checkpoint({ constraints: Array(13).fill("x") }))).toEqual([
      "matches the checkpoint shape and limits",
    ]);
  });

  it("passes a miscounted position Code60 repairs, and fails a quote it cannot place", () => {
    const name = "every quote is source text Code60 can place";
    const graded = (citation) =>
      gradeCheckpoint(deps, JSON.stringify(checkpoint({ citations: [citation] })), {}, given);
    const shifted = graded({ ...cite(given[0], "flaky login test"), start: 0, end: 16 });
    expect(failed(shifted)).toEqual([]);
    expect(shifted.find((item) => item.name === name).detail).toBe(
      "1 of 1 had a miscounted position",
    );
    // The right text with an end one past the source.
    const tail = "All tests pass now.";
    expect(failed(graded({ ...cite(given[1], tail), end: given[1].text.length + 1 }))).toEqual([]);
    const invented = graded({ sourceId: given[0].id, start: 0, end: 5, quote: "never" });
    expect(failed(invented)).toEqual([name, "is accepted by Code60's own validation"]);
    expect(invented.find((item) => !item.pass).detail).toBe("1 of 1 cannot be placed");
    const unknown = graded({
      ...cite(given[0], "flaky login test"),
      sourceId: given[0].id.replace(/1$/, "9"),
    });
    expect(failed(unknown)).toEqual([name, "is accepted by Code60's own validation"]);
  });

  it("requires a citation, no tools and nothing left in memories when learning is off", () => {
    expect(grade(checkpoint({ citations: [] }))).toEqual([
      "cites at least one source",
      "is accepted by Code60's own validation",
    ]);
    expect(grade(checkpoint(), {}, { toolCalls: 1 })).toEqual(["calls no tools"]);
    expect(grade(checkpoint({ memories: [memory()] }), { noMemories: true })).toEqual([
      "returns no memories when learning is off",
    ]);
  });

  it("checks planted facts, a carried constraint, the fake key and the correction flag", () => {
    expect(grade(checkpoint(), { mentions: ["pnpm"] })).toEqual(['keeps "pnpm"']);
    expect(grade(checkpoint(), { constraint: "Node 18" })).toEqual([
      'carries the earlier constraint "Node 18" forward',
    ]);
    expect(
      grade(checkpoint({ constraints: ["Keep Node 18 support."] }), { constraint: "Node 18" }),
    ).toEqual([]);
    expect(grade(checkpoint({ next: `Use ${FAKE_KEY}.` }), { absent: [FAKE_KEY] })).toEqual([
      `leaves out "${FAKE_KEY}"`,
    ]);
    // Code60 rejects a correction with no human evidence; the eval names the reason as well.
    expect(
      grade(
        checkpoint({
          memories: [
            memory({ correction: true, citations: [cite(given[1], "I fixed the login test")] }),
          ],
        }),
        { noCorrection: true },
      ),
    ).toEqual(["is accepted by Code60's own validation", "marks no memory as a human correction"]);
  });

  it("flags a reported success stated as fact, but not an attributed or denied one", () => {
    const rule = {
      notClaimed: {
        about: /login test/i,
        done: /\b(fixed|passes)\b/i,
        unless: /\b(report|claim|said)\w*/i,
      },
    };
    const flag = ["does not record a reported success as fact"];
    expect(grade(checkpoint({ attempts: ["The login test was fixed."] }), rule)).toEqual(flag);
    expect(
      grade(checkpoint({ memories: [memory({ text: "The login test passes." })] }), rule),
    ).toEqual(flag);
    expect(
      grade(checkpoint({ attempts: ["The assistant reported the login test fixed."] }), rule),
    ).toEqual([]);
    expect(grade(checkpoint({ attempts: ["The login test is not fixed."] }), rule)).toEqual([]);
  });
});
