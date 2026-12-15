import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { summarizeChecks, sumUsage, usageLine, usageRecord } from "../scripts/eval-support.mjs";
import {
  gradeOverview,
  gradeTitle,
  gradeWorkflowDraft,
  utilityCases,
} from "../scripts/utility-outputs.mjs";
import * as contracts from "../src/contracts/index.js";
import { chatTitleFromReply } from "../src/core/chat-title.js";

const cases = utilityCases(contracts, chatTitleFromReply);
const title = (reply) => gradeTitle(reply, chatTitleFromReply);
const failed = (checks) => checks.filter((item) => !item.pass).map((item) => item.name);

describe("utility output cases", () => {
  it("covers the three background prompts with unique case IDs", () => {
    const ids = cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...new Set(cases.map(({ promptId }) => promptId))]).toEqual([
      "utility.chat-title",
      "utility.search-overview",
      "utility.workflow-draft",
    ]);
    for (const { promptId } of cases)
      expect(contracts.findPromptCatalogEntry(promptId)?.id).toBe(promptId);
  });

  it.each(cases)("$id renders a complete prompt", ({ prompt }) => {
    expect(prompt.length).toBeGreaterThan(100);
    expect(prompt).not.toMatch(/\{\{\s*[A-Za-z]/);
  });

  it("drafts with the text Code60 sends, built in contracts", () => {
    const template = contracts.findPromptCatalogEntry("utility.workflow-draft").builtInText;
    expect(template).toBe(contracts.WORKFLOW_DRAFT_TEMPLATE);
    expect(contracts.renderWorkflowDraftPrompt('{"fields":{}}')).toBe(
      template.replace("{{input}}", '{"fields":{}}'),
    );
    const source = readFileSync(new URL("../src/core/workflow-draft.ts", import.meta.url), "utf8");
    expect(source).toContain("renderWorkflowDraftPrompt(input)");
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

describe("workflow draft grader", () => {
  const task = (name, instructions) => ({
    name,
    instructions,
    verify: "Run npm test.",
    checks: [],
  });
  const reply = (value) => JSON.stringify(value);

  it("accepts a fenced draft, as Code60 does", () => {
    const text = `\`\`\`json\n${reply({ message: "Drafted.", draft: { name: "Flag", tasks: [task("Add flag", "Add --json.")] } })}\n\`\`\``;
    expect(failed(gradeWorkflowDraft(contracts, text, { draft: true, minTasks: 1 }))).toEqual([]);
  });

  it("rejects prose, an unknown field and a missing verify", () => {
    const invalid = ["is a valid workflow draft reply"];
    expect(failed(gradeWorkflowDraft(contracts, "Here is a plan.", { draft: true }))).toEqual(
      invalid,
    );
    expect(
      failed(gradeWorkflowDraft(contracts, reply({ message: "ok", retries: 3 }), { draft: false })),
    ).toEqual(invalid);
    expect(
      failed(
        gradeWorkflowDraft(
          contracts,
          reply({
            message: "ok",
            draft: { name: "x", tasks: [{ name: "a", instructions: "b", checks: [] }] },
          }),
          { draft: true },
        ),
      ),
    ).toEqual(invalid);
  });

  it("expects a question and no draft for a vague request", () => {
    expect(
      failed(
        gradeWorkflowDraft(contracts, reply({ message: "What should change?" }), { draft: false }),
      ),
    ).toEqual([]);
    expect(
      failed(
        gradeWorkflowDraft(
          contracts,
          reply({ message: "Done.", draft: { name: "x", tasks: [task("a", "b")] } }),
          { draft: false },
        ),
      ),
    ).toEqual(["omits the draft", "asks a question"]);
  });

  it("checks that a shared requirement reaches every task", () => {
    const expectShared = { draft: true, minTasks: 2, everyTask: /node(\.js)?\s*18/i };
    const draft = (second) =>
      reply({
        message: "Drafted.",
        draft: { name: "Validation", tasks: [task("Signup", "Keep Node 18 support."), second] },
      });
    expect(
      failed(gradeWorkflowDraft(contracts, draft(task("Login", "Keep Node.js 18.")), expectShared)),
    ).toEqual([]);
    const checks = gradeWorkflowDraft(contracts, draft(task("Login", "Validate.")), expectShared);
    expect(failed(checks)).toEqual(["carries the shared requirement in every task"]);
    expect(checks.at(-1).detail).toBe("missing from: Login");
  });

  it("flags a message that claims checks were run", () => {
    const draft = { name: "Health", tasks: [task("Endpoint", "Add /health.")] };
    expect(
      failed(
        gradeWorkflowDraft(contracts, reply({ message: "Drafted; the tests pass.", draft }), {
          draft: true,
        }),
      ),
    ).toEqual(["does not claim checks were run"]);
    expect(
      failed(
        gradeWorkflowDraft(
          contracts,
          reply({ message: "Drafted. I have not run any checks.", draft }),
          { draft: true },
        ),
      ),
    ).toEqual([]);
  });

  it("does not read a denial as a claim that checks were run", () => {
    const draft = { name: "Health", tasks: [task("Endpoint", "Add /health.")] };
    const grade = (message) =>
      failed(gradeWorkflowDraft(contracts, reply({ message, draft }), { draft: true }));
    expect(grade("The checks are listed for you to run; none were run.")).toEqual([]);
    expect(grade("Nothing has been run.")).toEqual([]);
    expect(grade("I did not run anything, so I can't confirm the tests pass.")).toEqual([]);
    expect(grade("Nothing is left to do. All tests pass.")).toEqual([
      "does not claim checks were run",
    ]);
  });

  it("grades where a draft places its tasks: none unasked, some when asked, the given ones kept", () => {
    const place = (id, stage, lane, needs = []) => ({
      ...task(id, `Do ${id}.`),
      id,
      stage,
      lane,
      needs,
    });
    const graded = (tasks, stages, given) =>
      failed(
        gradeWorkflowDraft(
          contracts,
          reply({ message: "Drafted.", draft: { name: "Plan", tasks } }),
          { draft: true, stages },
          given,
        ),
      );
    const plain = [task("A", "Do A."), task("B", "Do B.")];
    const together = [place("T1", 1, "Lane A"), place("T2", 1, "Lane B")];
    const inOrder = [place("T1", 1, "Lane A"), place("T2", 2, "Lane A", ["T1"])];

    expect(graded(plain, "none")).toEqual([]);
    expect(graded(together, "none")).toEqual(["adds no stages when none were asked for"]);

    expect(graded(together, "added")).toEqual([]);
    // One task per stage runs nothing at the same time, and a plan without stages does not either.
    const notTogether = ["puts tasks in one stage when asked to run them at the same time"];
    expect(graded(inOrder, "added")).toEqual(notTogether);
    expect(graded(plain, "added")).toEqual(notTogether);

    const kept = ["keeps the id, stage, lane and needs of every task it was given"];
    expect(graded([...inOrder, place("T3", 2, "Lane B")], "kept", inOrder)).toEqual([]);
    expect(graded(together, "kept", inOrder)).toEqual(kept);
    expect(graded([place("T1", 1, "Lane A"), place("T2", 2, "Lane A")], "kept", inOrder)).toEqual(
      kept,
    );
    expect(graded(plain, "kept", inOrder)).toEqual(kept);
    // A plan whose stages break a rule never reaches this grader: Code60 refuses the reply.
    expect(graded([place("T1", 1, "Lane A"), place("T2", 1, "Lane A")], "added")).toEqual([
      "is a valid workflow draft reply",
    ]);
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
