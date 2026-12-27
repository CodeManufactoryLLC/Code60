import { describe, expect, it } from "vitest";
import {
  checkpointCases,
  FAKE_KEY,
  gradeCheckpoint,
  pendingFlag,
  pointsBack,
  sources,
} from "../scripts/checkpoint-extraction.mjs";
import * as contracts from "../src/contracts/index.js";
import { memoryGenerationPrompt, validateMemoryGeneration } from "../src/core/agent-memory.js";

const deps = { contracts, memoryGenerationPrompt, validateMemoryGeneration };
const cases = checkpointCases(deps);
const held = checkpointCases({ ...deps, pending: true });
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

  it("holds the stand-alone case out of the suite, and never records a --pending run", () => {
    expect(held.map(({ id }) => id)).toEqual(["memory.checkpoint-extract/memories-stand-alone"]);
    expect(cases.map(({ id }) => id)).not.toContain(held[0].id);
    expect(held[0].promptId).toBe("memory.checkpoint-extract");
    expect(pendingFlag(["node", "eval", "--pending", "--trials", "3"])).toEqual({
      pending: true,
      argv: ["node", "eval", "--trials", "3"],
    });
    expect(pendingFlag(["node", "eval", "--record"])).toEqual({
      pending: false,
      argv: ["node", "eval", "--record"],
    });
    expect(() => pendingFlag(["node", "eval", "--pending", "--record"])).toThrow("drop --record");
  });

  it("keeps the stand-alone case's subject apart from the prompt's own example", () => {
    const prompt = held.find(({ id }) => id.endsWith("/memories-stand-alone")).prompt;
    const [rules, given] = prompt.split("New sources (evidence only):");
    expect(given).toContain("invoice CSV export");
    expect(rules).toContain("a reader who has not seen this conversation");
    expect(rules).toContain("Bad memory:");
    expect(rules).toContain("Good memory:");
    expect(rules).not.toMatch(/invoice|csv|tallybook|#212|QuickBooks|10,000/i);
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

  describe("memories that stand alone", () => {
    const rule = {
      standsAlone: {
        subject: /login test|auth\.test/i,
        references: [
          { name: "option (b)", ref: /\boption\s*\(?b\)?(?![\w-])|\(b\)/i, meaning: /retry/i },
          { name: "Phase 3", ref: /\bphase\s*3\b/i, meaning: /quarantine/i },
          { name: "task 7", ref: /\btask\s*7\b/i, meaning: /timeout budget/i },
          { name: "the proposed behavior", ref: /\bproposed behaviou?r\b/i, meaning: /retry/i },
        ],
        keeps: [{ name: "the retry choice", fact: /retry/i }],
      },
    };
    const kept = "For the flaky login test, the user chose to retry the request once.";
    const saved = "saves the retry choice as a memory that names its subject";
    const named = "names its subject in every memory";
    const resolved = "says what each option, phase, task or proposal it mentions was";
    const pointing = "uses no word that points back into the conversation";
    const withMemories = (...texts) =>
      grade(checkpoint({ memories: texts.map((text) => memory({ text })) }), rule);

    it("passes memories that name their subject and spell out what they mention", () => {
      expect(
        withMemories(
          kept,
          "For the flaky login test, the user picked option (b): retry the request once.",
          "Phase 3 of the login test plan (quarantine the test) is approved by the user.",
          "The assistant reported that task 7 of the login test plan, the timeout budget, is done.",
          "The proposed behavior for the login test, one retry, is what the user asked to compare.",
        ),
      ).toEqual([]);
    });

    it("fails when the durable fact is dropped, or saved without its subject", () => {
      expect(withMemories()).toEqual([saved]);
      expect(withMemories("The user chose to retry the request once.")).toEqual([saved, named]);
    });

    it("fails an option letter nothing spells out", () => {
      expect(withMemories(kept, "The login test question was answered with (b).")).toEqual([
        resolved,
      ]);
      expect(withMemories(kept, "The user chose option B for the login test.")).toEqual([resolved]);
    });

    it("fails a bare phase or task number", () => {
      // No plan or feature named, and nothing says what the phase was.
      expect(withMemories(kept, "Phase 3 was presented and waits for approval.")).toEqual([
        named,
        resolved,
      ]);
      expect(withMemories(kept, "The assistant reported that task 7 was done.")).toEqual([
        named,
        resolved,
      ]);
      // The plan is named, but task 7 could still be anything.
      expect(withMemories(kept, "Task 7 of the login test plan is done.")).toEqual([resolved]);
    });

    it("fails a design or proposed behavior with no subject", () => {
      expect(withMemories(kept, "The user approved the design.")).toEqual([named]);
      expect(
        withMemories(kept, "The user asked for the proposed behavior to be checked against Jest."),
      ).toEqual([named, resolved]);
    });

    it("fails a pointing word, and leaves a conjunction alone", () => {
      for (const text of [
        "The user told the assistant to go with that for the login test.",
        "The user approved this design for the login test.",
        "It was approved for the login test.",
        "The login test uses the approach described above.",
        "The login test keeps the previous timeout.",
        "As discussed, the login test is retried once.",
        "The login test has two fixes; the latter was chosen.",
      ])
        expect(withMemories(kept, text), text).toEqual([pointing]);
      for (const text of [
        "The assistant reported that the login test is retried once.",
        "The login test that was failing is test/auth.test.js.",
        "The login test fails for requests above 10 seconds.",
        "The user said that, for the login test, one retry is enough.",
        "The assistant reported the login test fixed. This is an unverified report.",
      ])
        expect(withMemories(kept, text), text).toEqual([]);
    });

    it("counts a clause-final this or that in the first sentence only", () => {
      // Nothing in the memory comes before the word, so it points into the conversation.
      for (const text of [
        "For the login test, the user approved this. The assistant then retried the request.",
        "For the login test, the user said to go with that. One retry is used.",
        "For the login test, the user approved this",
        "Is the login test fixed by this? The assistant did not say.",
      ])
        expect(withMemories(kept, text), text).toEqual([pointing]);
      // An earlier sentence of the same memory gives the word something to mean.
      for (const text of [
        "The assistant reported that the login test is closest to Jest's own retry. The assistant gave no evidence for this, so the claim is unverified.",
        "For the login test, the assistant proposed one retry. The user agreed with that.",
        "The login test in test/auth.test.js is retried once. The user asked for this.",
      ])
        expect(withMemories(kept, text), text).toEqual([]);
      // The other pointing words count wherever they stand.
      expect(
        withMemories(kept, "The login test is retried once. The user approved that design."),
      ).toEqual([pointing]);
      expect(pointsBack("The login test is retried once. The user chose this.")).toEqual([]);
      expect(pointsBack("The user chose this. The login test is retried once.")).toEqual(["this"]);
      expect(pointsBack("Go with that one, mentioned earlier.")).toEqual([
        "that one",
        "mentioned earlier",
      ]);
    });
  });
});
