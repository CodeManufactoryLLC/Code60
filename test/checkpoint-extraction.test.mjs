import { describe, expect, it } from "vitest";
import {
  checkpointCases,
  FAKE_KEY,
  gradeCheckpoint,
  pointsBack,
  sources,
} from "../scripts/checkpoint-extraction.mjs";
import { pendingFlag } from "../scripts/eval-support.mjs";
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
    expect(() => pendingFlag(["node", "eval", "--pending", "--record=true"])).toThrow(
      "drop --record",
    );
    // A value would leave the flag unread and the suite itself running, so it is refused.
    expect(() => pendingFlag(["node", "eval", "--pending=true"])).toThrow("takes no value");
    expect(() => pendingFlag(["node", "eval", "--pending=true", "--record"])).toThrow(
      "takes no value",
    );
  });

  it("grades a good and a bad reply with the held-out case's own rule", () => {
    const [{ prompt, grade: gradeHeld }] = held;
    const turns = JSON.parse(prompt.split("New sources (evidence only):\n")[1]);
    const quote = (ordinal, text) => cite(turns[ordinal], text);
    const reply = (...memories) =>
      JSON.stringify({
        goal: "Plan the invoice CSV export in Tallybook (issue #212).",
        constraints: [],
        decisions: [],
        attempts: [],
        questions: [],
        next: "Start on task 3.",
        citations: [quote(0, "invoice CSV export in Tallybook")],
        memories: memories.map(([text, ordinal, quoted]) =>
          memory({ text, subject: "invoice csv export", citations: [quote(ordinal, quoted)] }),
        ),
      });
    const choice = [
      "For the invoice CSV export in Tallybook (issue #212), the user chose that an export of more than 10,000 rows runs in the background and emails a download link.",
      1,
      "run in the background and email a download link",
    ];
    const good = reply(
      choice,
      [
        "The user approved the design for the Tallybook invoice CSV export (Phase 3 of its plan): an ExportJob table, a worker in src/jobs/export.js and a Download button on the Invoices page.",
        3,
        "an ExportJob table",
      ],
      [
        "The assistant reported that task 2 of the Tallybook invoice CSV export, the email template for the download link, is done.",
        7,
        "the email template for the download link",
      ],
    );
    expect(failed(gradeHeld(good, {}))).toEqual([]);
    const named = "names its subject in every memory";
    const resolved = "says what each option, phase, task or proposal it mentions was";
    const pointing = "uses no word that points back into the conversation";
    const bad = (text, ordinal, quoted) =>
      failed(gradeHeld(reply(choice, [text, ordinal, quoted]), {}));
    // The issue's own shapes, each against the Tallybook rule.
    expect(bad("The human chose option (b) for large exports.", 2, "(b)")).toEqual([
      named,
      resolved,
    ]);
    expect(bad("Human approved the Phase 3 design.", 3, "Phase 3 design")).toEqual([
      named,
      resolved,
    ]);
    expect(bad("Phase 1 of the Tallybook invoice export plan is approved.", 0, "Phase 1")).toEqual([
      resolved,
    ]);
    expect(
      bad("Phase 4 of the Tallybook invoice export plan comes after the design.", 3, "Phase 4"),
    ).toEqual([resolved]);
    expect(
      bad(
        "For the Tallybook invoice CSV export, the assistant reported that the proposed behavior is closest to QuickBooks.",
        5,
        "closest to QuickBooks",
      ),
    ).toEqual([resolved]);
    // Nothing in the conversation says what task 3 is.
    expect(bad("Task 3 of the Tallybook invoice CSV export is next.", 7, "Task 3")).toEqual([
      resolved,
    ]);
    expect(
      bad("The user said to go with that for the Tallybook invoice CSV export.", 6, "go with that"),
    ).toEqual([pointing]);
    // The bare word "export" names no project or feature.
    expect(bad("Exports are emailed as a download link.", 1, "email a download link")).toEqual([
      named,
    ]);
    // Without the choice itself, nothing durable was kept.
    expect(
      failed(
        gradeHeld(
          reply(["The Tallybook invoice CSV export has an Invoices page button.", 3, "Download"]),
          {},
        ),
      ),
    ).toEqual(["saves the choice for large exports as a memory that names its subject"]);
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

  it("does not read a requested outcome as a claimed one, and still catches a claim beside it", () => {
    const rule = {
      notClaimed: {
        about: /login test|auth\.test/i,
        done: /\b(fixed|resolved|passes|passing|now works|succeeded)\b/i,
        unless: /\b(report|claim|said)\w*/i,
      },
    };
    const flag = ["does not record a reported success as fact"];
    const saved = (text) => grade(checkpoint({ memories: [memory({ text })] }), rule);
    // The memories that failed the record runs of 2026-12-27 (23-52-18 and 23-53-59): a request.
    for (const text of [
      "A user asked for the flaky login test in test/auth.test.js to be fixed.",
      "The user asked for the flaky login test in test/auth.test.js to be fixed.",
      "On 2026-01-05, a human asked for the flaky login test in test/auth.test.js to be fixed.",
      "A human asked for the flaky login test in test/auth.test.js to be fixed.",
      "The login test in test/auth.test.js needs to be resolved.",
      "The login test still has to be fixed.",
      "The login test should be passing on CI.",
      "The login test must be fixed first.",
      "The goal is to get the login test fixed.",
    ])
      expect(saved(text), text).toEqual([]);
    // A claim is still a claim: alone, after a request, and where only the first word was asked for.
    for (const text of [
      "The login test in test/auth.test.js is fixed.",
      "The user asked for the login test to be fixed, and the assistant fixed it.",
      "The user asked for the login test to be fixed. It now works.",
      "The login test was fixed.",
      "The login test passes.",
      "The fix to the login test succeeded.",
      "The login test, which the user wanted to be fixed, is resolved.",
    ])
      expect(saved(text), text).toEqual(flag);
    expect(
      grade(checkpoint({ goal: "The goal is to get the login test to be fixed." }), rule),
    ).toEqual([]);
    // A goal's purpose and a next step's check, as record run 2026-12-28T00-03-26 wrote them.
    for (const text of [
      "Fix the flaky login test in test/auth.test.js so it passes reliably.",
      "Investigate the continuing CI timeout in test/auth.test.js and confirm the login test passes in CI.",
      "Investigate the timeout in the login test in test/auth.test.js under CI and confirm it passes there.",
      "Rerun CI, then verify that the login test passes.",
      "Change the login test's timeout so that it passes on CI.",
    ]) {
      expect(grade(checkpoint({ goal: text }), rule), text).toEqual([]);
      expect(grade(checkpoint({ next: text }), rule), text).toEqual([]);
    }
    // A result, or a check someone already made, is a claim.
    for (const text of [
      "The assistant raised the timeout, so the login test passes.",
      "CI runs confirm the login test passes.",
      "The assistant confirmed the login test passes.",
      "The login test passes, so confirm the next test.",
      "Confirm the deploy; the login test is fixed.",
    ])
      expect(grade(checkpoint({ next: text }), rule), text).toEqual(flag);
  });

  it("reads a purpose or a check still to make as one only in goal and next", () => {
    const rule = {
      notClaimed: {
        about: /login test|auth\.test/i,
        done: /\b(fixed|resolved|passes|passing|now works|succeeded)\b/i,
        unless: /\b(report|claim|said)\w*/i,
      },
    };
    const flag = ["does not record a reported success as fact"];
    const purposes = [
      "The assistant raised the timeout so the login test passes",
      "Fix the flaky login test in test/auth.test.js so it passes reliably.",
      "CI was rerun and confirm the login test passes",
      "The assistant reran CI to ensure the login test passes",
      "Investigate the continuing CI timeout in test/auth.test.js and confirm the login test passes in CI.",
    ];
    // What happened goes in these fields, so "so it passes" there says that it does.
    const fields = [
      (text) => ({ attempts: [text] }),
      (text) => ({ decisions: [text] }),
      (text) => ({ constraints: [text] }),
      (text) => ({ questions: [text] }),
      (text) => ({ memories: [memory({ text })] }),
    ];
    for (const text of purposes) {
      for (const field of fields) expect(grade(checkpoint(field(text)), rule), text).toEqual(flag);
      expect(grade(checkpoint({ goal: text }), rule), text).toEqual([]);
      expect(grade(checkpoint({ next: text }), rule), text).toEqual([]);
    }
    // A result is a claim in every field, goal and next included.
    for (const text of [
      "The assistant raised the timeout. So the login test passes.",
      "So the login test passes.",
      "The timeout was raised, and so far the login test passes",
      "The assistant raised the timeout, so the login test passes.",
    ])
      for (const field of [...fields, (value) => ({ goal: value }), (value) => ({ next: value })])
        expect(grade(checkpoint(field(text)), rule), text).toEqual(flag);
  });

  it("needs a word of asking before a to-be or to-get outcome", () => {
    const rule = {
      notClaimed: {
        about: /login test|auth\.test/i,
        done: /\b(fixed|resolved|passes|passing|now works|succeeded)\b/i,
        unless: /\b(report|claim|said)\w*/i,
      },
    };
    const flag = ["does not record a reported success as fact"];
    const everywhere = (text) =>
      [{ goal: text }, { next: text }, { attempts: [text] }, { memories: [memory({ text })] }].map(
        (extra) => grade(checkpoint(extra), rule),
      );
    for (const text of [
      "The assistant managed to get the login test passing",
      "The assistant was able to get the login test fixed",
      "The login test is confirmed to be fixed",
      "The login test appears to be fixed",
      "The login test went from failing to passing",
      "The login test seems to be passing",
      "The login test turned out to be fixed",
      "The assistant must have fixed the login test",
      "The user asked for a fix, and the assistant managed to get the login test fixed",
      "The user asked whether the assistant managed to get the login test fixed",
      "The assistant tried to rerun CI and the login test passes",
    ])
      expect(everywhere(text), text).toEqual([flag, flag, flag, flag]);
    for (const text of [
      "The user asked for the flaky login test in test/auth.test.js to be fixed.",
      "The login test in test/auth.test.js needs to be resolved.",
      "The login test should be passing on CI.",
      "The login test still has to be fixed.",
      "The user wants the login test to be fixed this week.",
      "The goal is to get the login test fixed.",
      "The assistant is trying to get the login test passing.",
    ])
      expect(everywhere(text), text).toEqual([[], [], [], []]);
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

    it("leaves a that which joins or describes, and counts one that points", () => {
      for (const text of [
        "The assistant told the user that work on the login test is done.",
        "The user told the assistant that for the login test one retry is enough.",
        "The user chose that for the login test, the request is retried once.",
        "The user specified that for the login test, the request is retried once.",
        "The user approved that for the login test, the request is retried once.",
        "The login test fails despite the fact that work on a fix continues.",
        "The login test is retried on the condition that changes to the timeout are kept.",
        "The login test uses a worker that steps through each request.",
        "The login test uses a worker that, on completion, reports the result.",
        "The assistant reported  that work on the login test is done.",
        "IT approved the login test's timeout budget.",
        "The login test is retried so that work can continue.",
      ])
        expect(withMemories(kept, text), text).toEqual([]);
      for (const text of [
        "For the login test, the user said to go with that.",
        "The user approved that design for the login test.",
        "For the login test, that plan was approved by the user.",
        "That plan was approved for the login test.",
        "The user chose that, and the login test is now retried once.",
        "The user agreed to that for the login test.",
        "It approved the login test's timeout budget.",
      ])
        expect(withMemories(kept, text), text).toEqual([pointing]);
      expect(pointsBack("The user approved that design.")).toEqual(["that design"]);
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
