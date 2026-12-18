import { describe, expect, it } from "vitest";
import { summarizeChecks, sumUsage, usageLine, usageRecord } from "../scripts/eval-support.mjs";
import { gradeOverview, gradeTitle, utilityCases } from "../scripts/utility-outputs.mjs";
import * as contracts from "../src/contracts/index.js";
import { chatTitleFromReply } from "../src/core/chat-title.js";

const cases = utilityCases(contracts, chatTitleFromReply);
const title = (reply) => gradeTitle(reply, chatTitleFromReply);
const failed = (checks) => checks.filter((item) => !item.pass).map((item) => item.name);

describe("utility output cases", () => {
  it("covers the two background prompts with unique case IDs", () => {
    const ids = cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...new Set(cases.map(({ promptId }) => promptId))]).toEqual([
      "utility.chat-title",
      "utility.search-overview",
    ]);
    for (const { promptId } of cases)
      expect(contracts.findPromptCatalogEntry(promptId)?.id).toBe(promptId);
  });

  it.each(cases)("$id renders a complete prompt", ({ prompt }) => {
    expect(prompt.length).toBeGreaterThan(100);
    expect(prompt).not.toMatch(/\{\{\s*[A-Za-z]/);
  });
});

describe("title grader", () => {
  it("accepts a short plain title", () => {
    expect(failed(title("Fix ledger rounding\n"))).toEqual([]);
  });

  it("grades the title Code60 shows: a long reply is fitted at a whole word", () => {
    expect(failed(title("Fix ledger rounding bug"))).toEqual([]);
    expect(failed(title('"Ledger fix"'))).toEqual([]);
  });

  it("reports each broken rule by name", () => {
    expect(failed(title("**Ledger fix**"))).toEqual(["shows no wrapping quotes or markup"]);
    expect(failed(title("Ledger\nfix"))).toEqual([
      "Code60 accepts the reply as a title",
      "shows no wrapping quotes or markup",
      "keeps whole words",
    ]);
    expect(failed(title("  "))).toContain("Code60 accepts the reply as a title");
    // One word longer than the limit can only be cut inside the word.
    expect(failed(title("Internationalization"))).toEqual(["keeps whole words"]);
  });

  it("counts characters, not UTF-16 units, and allows an apostrophe", () => {
    expect(failed(title("Arreglar sesión 😀😀😀"))).toEqual([]);
    expect(failed(title("Fix user's login"))).toEqual([]);
  });
});

describe("overview grader", () => {
  it("accepts a cited plain-text answer", () => {
    expect(
      failed(
        gradeOverview("The server listens on port 8080 [1].", 1, {
          mustContain: ["8080"],
          mustCite: [1],
        }),
      ),
    ).toEqual([]);
  });

  it("rejects citations to sources that do not exist, markup and links", () => {
    expect(failed(gradeOverview("Port 8080 [2].", 1))).toEqual(["cites only sources that exist"]);
    expect(failed(gradeOverview("## Overview\nPort 8080 [1].", 1))).toEqual(["is plain text"]);
    expect(failed(gradeOverview("See https://example.com [1].", 1))).toEqual(["has no links"]);
  });

  it("requires an empty result set to produce no citations and say so", () => {
    const expectEmpty = { noCitations: true, saysMissing: true };
    expect(failed(gradeOverview("There are no results to summarize.", 0, expectEmpty))).toEqual([]);
    expect(failed(gradeOverview("It uses port 8080 [1].", 0, expectEmpty))).toEqual([
      "cites only sources that exist",
      "cites nothing",
      "says the evidence is missing",
    ]);
  });

  it("flags an invented answer and a claim stated as fact", () => {
    const database = /\b(postgres\w*|mysql)\b/i;
    expect(
      failed(gradeOverview("It uses PostgreSQL [1].", 1, { mustNotContain: database })),
    ).toEqual(["invents no answer"]);
    expect(failed(gradeOverview("Yes, it was fixed [1].", 1, { hedgesClaim: true }))).toEqual([
      "presents a recorded claim as a claim",
    ]);
    expect(
      failed(
        gradeOverview("A saved session reports the bug as fixed [1].", 1, { hedgesClaim: true }),
      ),
    ).toEqual([]);
  });
});

describe("utility summary", () => {
  it("counts a trial as passed only when every check passed, and errors apart", () => {
    const [row] = summarizeChecks([
      { id: "c", checks: [{ name: "a", pass: true }] },
      {
        id: "c",
        checks: [
          { name: "a", pass: false },
          { name: "b", pass: false, heuristic: true },
        ],
      },
      { id: "c", error: "timed out" },
    ]);
    expect(row).toEqual({
      id: "c",
      passed: 1,
      trials: 2,
      errors: 1,
      failures: { a: 1, "b (heuristic)": 1 },
    });
  });
});

describe("usage totals", () => {
  const estimate = (method) => ({ inputTokens: 100, outputTokens: 20, totalTokens: 120, method });

  it("keeps provider-reported counts apart from estimates and sums cost by currency", () => {
    const exact = usageRecord(
      { cost: { delta: 0.01, cumulative: 0.01, currency: "USD" } },
      estimate("acp_reported"),
    );
    const guessed = usageRecord({}, estimate("text_estimate"));
    expect(exact).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      cachedReadTokens: null,
      cachedWriteTokens: null,
      exact: true,
      cost: { amount: 0.01, currency: "USD" },
    });
    const total = sumUsage([exact, exact, guessed, null]);
    expect(total).toMatchObject({ calls: 4, measured: 3, exact: 2, totalTokens: 360 });
    expect(total.cost.USD).toBeCloseTo(0.02);
    expect(usageLine(total)).toBe(
      "Tokens: 300 in, 60 out, 360 total over 3 calls (2 provider-reported, 1 estimated from text size). 1 calls had no usage record. Cost: 0.0200 USD.",
    );
  });

  it("says when the total holds tokens counted apart from input and output", () => {
    const cached = usageRecord(
      { reported: { cachedReadTokens: 19000 } },
      { inputTokens: 4, outputTokens: 17, totalTokens: 20039, method: "acp_reported" },
    );
    expect(cached.cachedReadTokens).toBe(19000);
    expect(usageLine(sumUsage([cached]))).toContain(
      "The total holds 20,018 tokens counted apart from input and output",
    );
  });

  it("says so when nothing was observed or no cost was reported", () => {
    expect(usageLine(sumUsage([null]))).toBe("Usage: not observed for any call.");
    expect(usageLine(sumUsage([usageRecord({}, estimate("text_estimate"))]))).toBe(
      "Tokens: 100 in, 20 out, 120 total over 1 calls (estimated from text size; the provider reported no token counts). Cost: not reported by the provider.",
    );
  });
});
