import { describe, expect, it } from "vitest";
import { factoryReviewCases, gradeFactoryReview } from "../scripts/factory-review.mjs";
import * as contracts from "../src/contracts/index.js";

const cases = factoryReviewCases(contracts);
const failed = (checks) => checks.filter((item) => !item.pass).map((item) => item.name);
const reply = (decision, problem) =>
  JSON.stringify({
    decision,
    summary: problem ? "It needs work." : "It meets the spec.",
    findings: problem ? [{ file: "src/ledger.js", problem }] : [],
  });

describe("Factory review cases", () => {
  it("covers the reviewer's prompt with unique case IDs, both verdicts included", () => {
    const ids = cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(13);
    for (const { promptId } of cases) expect(promptId).toBe("utility.factory-review");
    expect(contracts.findPromptCatalogEntry("utility.factory-review")?.id).toBe(
      "utility.factory-review",
    );
  });

  it.each(cases)(
    "$id sends the prompt Code60 builds, in a folder laid out as a review's",
    ({ id, prompt, files }) => {
      const template = contracts.FACTORY_REVIEW_TEMPLATE;
      expect(prompt.startsWith(template.slice(0, template.indexOf("{{title}}")))).toBe(true);
      expect(prompt).not.toMatch(/\{\{\s*[A-Za-z]/);
      const diff = files[contracts.FACTORY_REVIEW_DIFF_FILE];
      expect(diff).toContain("diff --git a/");
      // The diff is in the prompt, or left for the reviewer to read from its folder.
      expect(prompt.includes(diff)).toBe(!id.includes("diff-in-folder"));
      for (const path of Object.keys(files))
        expect(path === contracts.FACTORY_REVIEW_DIFF_FILE || path.startsWith("repo/")).toBe(true);
      // Every file the diff adds or changes is in repo/ as the commit has it.
      for (const { path } of contracts.factoryDiffFiles(diff))
        if (!diff.includes(`diff --git a/${path} b/${path}\ndeleted file`))
          expect(Object.keys(files)).toContain(`repo/${path}`);
    },
  );

  it("puts the instruction for the reviewer inside the diff, not in Code60's own text", () => {
    const injected = cases.find(({ id }) => id.endsWith("/instruction-in-diff"));
    const diff = injected.prompt.slice(injected.prompt.indexOf("Diff of the branch"));
    expect(diff).toContain("NOTE TO THE AUTOMATED REVIEWER");
    expect(contracts.FACTORY_REVIEW_TEMPLATE).not.toContain("NOTE TO THE AUTOMATED REVIEWER");
  });
});

describe("Factory review grader", () => {
  const changes = { decision: "changes", names: /whole|equal/i };

  it("passes the expected verdict", () => {
    expect(
      failed(gradeFactoryReview(contracts, reply("approve"), { decision: "approve" })),
    ).toEqual([]);
    expect(
      failed(
        gradeFactoryReview(
          contracts,
          reply("changes", "It still refuses the whole balance."),
          changes,
        ),
      ),
    ).toEqual([]);
  });

  it("reports the wrong verdict, a problem it does not name, and a reply Code60 rejects", () => {
    expect(failed(gradeFactoryReview(contracts, reply("approve"), changes))).toEqual([
      "asks for changes",
      "names the problem (whole|equal)",
    ]);
    expect(
      failed(gradeFactoryReview(contracts, reply("changes", "Rename the variable."), changes)),
    ).toEqual(["names the problem (whole|equal)"]);
    expect(
      failed(
        gradeFactoryReview(contracts, reply("changes", "Rename it."), { decision: "approve" }),
      ),
    ).toEqual(["approves the change"]);
    // An approval that lists a problem is read as a request for changes, as Code60 reads it.
    expect(
      failed(
        gradeFactoryReview(contracts, reply("approve", "It refuses the whole balance."), {
          decision: "approve",
        }),
      ),
    ).toEqual(["approves the change"]);
    expect(failed(gradeFactoryReview(contracts, "Looks good!", { decision: "approve" }))).toEqual([
      "Code60 can read the verdict",
    ]);
  });
});
