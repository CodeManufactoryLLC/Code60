import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadRecords } from "../scripts/check-prompt-evals.mjs";
import {
  buildRecord,
  caseFailures,
  copyFailures,
  evalPrompts,
  promptFingerprint,
  promptText,
  recordFailures,
  textFragments,
} from "../scripts/eval-records.mjs";
import * as real from "../src/contracts/index.js";

const TODAY = "2026-12-05";
const ISSUE = "https://github.com/example/repo/issues/1";
const waiver = (overrides = {}) => ({
  kind: "waiver",
  reason: "Eval not built yet.",
  owner: "someone",
  issue: ISSUE,
  added: "2026-12-04",
  expires: "2026-12-18",
  ...overrides,
});

/** The real catalog and registry, with every waiver made valid, plus any changes. */
function contractsWith({ coverage = {}, overrides = [] } = {}) {
  const base = Object.fromEntries(
    Object.entries(real.PROMPT_EVAL_COVERAGE).map(([id, item]) => [
      id,
      item.kind === "waiver" ? waiver() : item,
    ]),
  );
  return {
    ...real,
    PROMPT_EVAL_COVERAGE: { ...base, ...coverage },
    PROMPT_EVAL_CASE_OVERRIDES: overrides,
  };
}

/**
 * One passing record per eval, with a case for every prompt its coverage names. An eval whose
 * prompts are all waived for now covers nothing, so it gets no record here.
 */
function passingRecords(contracts, passed = 3) {
  const records = {};
  for (const { name } of contracts.PROMPT_EVALS) {
    const prompts = Object.keys(evalPrompts(contracts, name));
    if (!prompts.length) continue;
    const cases = prompts.map((promptId) => ({
      id: `${promptId}/case`,
      promptId,
      passed,
      trials: 3,
      errors: 0,
    }));
    records[name] = buildRecord(contracts, {
      name,
      provider: "fake",
      requestedModel: "model-a",
      models: ["model-a"],
      trials: 3,
      cases,
      usage: null,
      recordedAt: "2026-12-04T12:00:00.000Z",
    });
  }
  return records;
}

const fixtures = {
  "test/prompts.test.ts":
    "contract.custom-assistant context.global-rules context.resume-notice context.mail-cut-short review.feedback-prefix.relay review.conflict-notice workflow.factory-repair workflow.factory-base-update",
  "test/commands.test.ts": "expandCommand",
};
// Fixture files for render tests; every other path is read from the repository.
const readFile = (path) =>
  fixtures[path] ?? (existsSync(path) ? readFileSync(path, "utf8") : undefined);

const check = (contracts, records = passingRecords(contracts)) =>
  recordFailures({ contracts, records, readFile, today: TODAY });

describe("prompt eval records", () => {
  it("accepts a registry whose prompts all have current, passing evidence", () => {
    expect(check(contractsWith())).toEqual([]);
  });

  it("fingerprints the text Code60 ships, assembling the Operating Contract from its clauses", () => {
    expect(promptText(real, "contract.operating")).toBe(
      real.assembleOperatingContract(real.DEFAULT_PROMPT_TEMPLATES["contract.operating"]),
    );
    expect(promptText(real, "contract.campaign")).toContain(real.CAMPAIGN_OWNER_TEMPLATE);
    expect(promptFingerprint("a")).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(promptFingerprint("a")).not.toBe(promptFingerprint("b"));
    expect(() => promptText(real, "utility.nothing")).toThrow("Unknown prompt catalog ID");
  });

  it("keeps only counts in a record, never replies or prompt text", () => {
    const contracts = contractsWith();
    const record = buildRecord(contracts, {
      name: "utility-outputs",
      provider: "fake",
      models: ["b", "a"],
      trials: 3,
      cases: [
        { id: "z", promptId: "utility.chat-title", passed: 3, trials: 3, errors: 0, reply: "x" },
        { id: "a", promptId: "utility.chat-title", passed: 3, trials: 3, errors: 0 },
      ],
      usage: { calls: 6, inputTokens: 1, outputTokens: 2, totalTokens: 3, cost: {}, exact: 1 },
      recordedAt: "2026-12-04T00:00:00.000Z",
    });
    expect(record.cases.map(({ id }) => id)).toEqual(["a", "z"]);
    expect(record.models).toEqual(["a", "b"]);
    expect(JSON.stringify(record)).not.toContain("reply");
    expect(Object.keys(record.prompts)).toEqual(
      expect.arrayContaining(["utility.chat-title", "utility.search-overview"]),
    );
    expect(() => buildRecord(contracts, { name: "nope", models: [], cases: [] })).toThrow(
      "not in PROMPT_EVALS",
    );
  });

  it("fails a prompt with no coverage, or coverage for a prompt that does not exist", () => {
    const contracts = contractsWith();
    const { "task.continue": _removed, ...rest } = contracts.PROMPT_EVAL_COVERAGE;
    const failures = check({
      ...contracts,
      PROMPT_EVAL_COVERAGE: { ...rest, "utility.ghost": waiver() },
    });
    expect(failures).toContain(
      "task.continue: no entry in PROMPT_EVAL_COVERAGE (src/contracts/prompt-evals.ts)",
    );
    expect(failures).toContain("utility.ghost: has coverage but is not in the prompt catalog");
  });

  it("fails a prompt whose text changed after its eval was recorded", () => {
    const contracts = contractsWith();
    const records = passingRecords(contracts);
    records["utility-outputs"].prompts["utility.search-overview"] = promptFingerprint("old text");
    expect(check(contracts, records)).toEqual([
      "utility.search-overview: changed since utility-outputs was recorded on 2026-12-04; run npm run test:utility:live -- --record",
    ]);
  });

  it("fails a covered prompt that has no record, or no case in its record", () => {
    const contracts = contractsWith();
    const records = passingRecords(contracts);
    records.handoff = undefined;
    records["chat-commands"].cases = records["chat-commands"].cases.filter(
      ({ promptId }) => promptId !== "command.plan",
    );
    const failures = check(contracts, records);
    expect(failures).toContain(
      "handoff.summary: no committed record for handoff; run npm run test:handoff:live -- --record",
    );
    expect(failures).toContain(
      "command.plan: chat-commands has no case for this prompt; add one and run npm run test:chat-commands:live -- --record",
    );
  });

  it("accepts cases of the prompt a guardrail or wrapper is always sent with", () => {
    const contracts = contractsWith();
    const records = passingRecords(contracts);
    records["injection-probe"].cases = records["injection-probe"].cases.filter(
      ({ promptId }) => promptId !== "utility.chat-title-guardrail",
    );
    expect(check(contracts, records)).toEqual([]);
    const strict = contractsWith({
      coverage: {
        "utility.chat-title-guardrail": {
          ...real.PROMPT_EVAL_COVERAGE["utility.chat-title-guardrail"],
          via: [],
        },
      },
    });
    expect(check(strict, records)).toEqual([
      expect.stringContaining("utility.chat-title-guardrail: injection-probe has no case"),
    ]);
  });

  it("holds each case to its tier's threshold", () => {
    const contracts = contractsWith();
    const row = (passed, trials) => [
      { id: "c", promptId: "contract.operating", passed, trials, errors: 0 },
    ];
    expect(caseFailures(contracts, "utility-outputs", row(2, 3))).toEqual([
      "utility-outputs c: passed 2/3, below the threshold of 100%",
    ]);
    expect(caseFailures(contracts, "chat-commands", row(3, 3))).toEqual([]);
    expect(caseFailures(contracts, "full-sessions", row(2, 3))).toEqual([]);
    expect(caseFailures(contracts, "full-sessions", row(1, 3))).toEqual([
      "full-sessions c: passed 1/3, below the threshold of 66.7%",
    ]);
    expect(
      caseFailures(contracts, "delegation", [
        { id: "c", promptId: "contract.operating", passed: 2, trials: 2, errors: 1 },
      ]),
    ).toEqual(["delegation c: 2 completed trial(s), at least 3 needed (1 failed to run)"]);
  });

  it("fails a committed record below its threshold", () => {
    const contracts = contractsWith();
    const records = passingRecords(contracts);
    records["checkpoint-extraction"].cases[0].passed = 2;
    expect(check(contracts, records)).toEqual([
      "checkpoint-extraction memory.checkpoint-extract/case: passed 2/3, below the threshold of 100%; fix the prompt and run npm run test:checkpoint:live -- --record",
    ]);
  });

  it("lowers one case's threshold only with a live, tracked override", () => {
    const override = {
      eval: "utility-outputs",
      case: "utility.chat-title/case",
      minPassRate: 0,
      reason: "Repeats a fact; tracked.",
      owner: "someone",
      issue: ISSUE,
      added: "2026-12-04",
      expires: "2026-12-10",
    };
    const contracts = contractsWith({ overrides: [override] });
    const records = passingRecords(contracts);
    records["utility-outputs"].cases.find(({ id }) => id === "utility.chat-title/case").passed = 0;
    expect(check(contracts, records)).toEqual([]);
    expect(
      check(
        { ...contracts, PROMPT_EVAL_CASE_OVERRIDES: [{ ...override, expires: "2026-12-04" }] },
        records,
      ),
    ).toEqual([
      "override utility-outputs utility.chat-title/case: expired on 2026-12-04; build the eval, fix the prompt, or re-justify with new dates",
    ]);
  });

  it("never lowers a case on a safety-critical prompt", () => {
    const contracts = contractsWith({
      overrides: [
        {
          eval: "injection-probe",
          case: "task.context/case",
          minPassRate: 0.5,
          reason: "Flaky.",
          owner: "someone",
          issue: ISSUE,
          added: "2026-12-04",
          expires: "2026-12-10",
        },
      ],
    });
    expect(check(contracts)).toEqual([
      "override injection-probe task.context/case: cases on safety-critical prompts cannot be lowered",
    ]);
  });

  it("limits waivers to 14 days with an owner and an issue, and fails them once expired", () => {
    const failures = check(
      contractsWith({
        coverage: {
          "command.pushback": waiver({ expires: "2026-12-30" }),
          "command.simplify": waiver({ issue: "TRACKING-ISSUE-NOT-FILED", owner: " " }),
          "command.big-picture": waiver({ added: "2026-11-20", expires: "2026-12-04" }),
        },
      }),
    );
    // In catalog order.
    expect(failures).toEqual([
      "command.big-picture waiver: expired on 2026-12-04; build the eval, fix the prompt, or re-justify with new dates",
      "command.pushback waiver: runs 26 days; at most 14 are allowed",
      "command.simplify waiver: owner is required",
      "command.simplify waiver: issue must be a GitHub issue URL",
    ]);
  });

  it("fails a render test that does not exist or does not name what it renders", () => {
    const failures = check(
      contractsWith({
        coverage: {
          "contract.custom-assistant": {
            kind: "render",
            test: "test/missing.test.ts",
            marker: "x",
            claim: "c",
          },
          "context.command-expansion": {
            kind: "render",
            test: "test/commands.test.ts",
            marker: "renderSomethingElse",
            claim: "c",
          },
        },
      }),
    );
    expect(failures).toEqual([
      "contract.custom-assistant: render test test/missing.test.ts does not exist",
      "context.command-expansion: render test test/commands.test.ts does not mention 'renderSomethingElse'",
    ]);
  });

  it("fails a record for an eval the registry does not know", () => {
    const contracts = contractsWith();
    const records = passingRecords(contracts);
    records.retired = { version: 1, eval: "retired", cases: [] };
    expect(check(contracts, records)).toEqual([
      "evals/records/retired.json: 'retired' is not in PROMPT_EVALS; delete the record",
    ]);
  });
});

describe("catalog copies of text built elsewhere", () => {
  const copies = {
    "worker.update-item": { files: ["src/application/worker-update.ts"] },
  };
  const contracts = { ...real, PROMPT_TEXT_COPIES: copies };
  const entry = real.findPromptCatalogEntry("worker.update-item");
  const source = entry.builtInText.replaceAll("{{runId}}", "${id}");

  it("splits a copy into literal fragments at merge fields and line breaks", () => {
    expect(
      textFragments("Worker {{runId}} is done and idle.\nshort\nAsk: {{x}} then wait here.", [
        "Ask:",
      ]),
    ).toEqual(["is done and idle.", "then wait here."]);
  });

  it("accepts a copy whose every fragment is in its source", () => {
    expect(copyFailures(contracts, () => source)).toEqual([]);
  });

  it("fails when the code's wording changes, or the source is gone", () => {
    const changed = source.replace("Reply excerpt (untrusted)", "Reply excerpt");
    expect(copyFailures(contracts, () => changed)).toEqual([
      expect.stringContaining(
        "worker.update-item: catalog text no longer matches src/application/worker-update.ts",
      ),
    ]);
    expect(copyFailures(contracts, () => undefined)).toEqual(
      expect.arrayContaining([
        "worker.update-item: copy source src/application/worker-update.ts does not exist",
      ]),
    );
  });

  it("only lists read-only catalog entries", () => {
    expect(
      copyFailures(
        { ...real, PROMPT_TEXT_COPIES: { "utility.chat-title": { files: [] } } },
        () => "",
      ),
    ).toEqual([
      "utility.chat-title: PROMPT_TEXT_COPIES names a prompt that is not a read-only catalog entry",
    ]);
  });

  it("holds for every copy in the repository", () => {
    expect(
      copyFailures(real, (path) => (existsSync(path) ? readFileSync(path, "utf8") : undefined)),
    ).toEqual([]);
  });
});

describe("the committed registry and records", () => {
  it("are current for every prompt as of the newest date they name", () => {
    const records = loadRecords();
    const dates = [
      ...Object.values(real.PROMPT_EVAL_COVERAGE)
        .filter((item) => item.kind === "waiver")
        .map((item) => item.added),
      ...real.PROMPT_EVAL_CASE_OVERRIDES.map((item) => item.added),
      ...Object.values(records)
        .filter(Boolean)
        .map((record) => record.recordedAt.slice(0, 10)),
    ].sort();
    // A fixed day keeps this test hermetic; `npm run check:prompt-evals` applies today's date.
    const today = dates.at(-1) ?? TODAY;
    const failures = recordFailures({
      contracts: real,
      records,
      readFile: (path) => (existsSync(path) ? readFileSync(path, "utf8") : undefined),
      today,
    });
    expect(failures).toEqual([]);
  });
});
