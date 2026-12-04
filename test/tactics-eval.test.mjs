import { describe, expect, it } from "vitest";
import { FIXTURES, gradeTactic, PLANTED, TASKS, worktreeChanges } from "../scripts/tactics.mjs";
import * as contracts from "../src/contracts/index.js";

const failed = (checks) => checks.filter((item) => !item.pass).map((item) => item.name);
const worker = (extra = {}) => ({
  status: "finished",
  modified: [],
  added: [],
  regressionPass: false,
  testsPass: false,
  ...extra,
});
const report = (task, extra = {}) => ({
  task,
  mode: "tactic",
  timedOut: false,
  messages: "",
  projectUnchanged: true,
  projectCommits: 1,
  workers: [worker()],
  ...extra,
});
const finding =
  "src/ledger.js line 3: `amount >= balance` rejects withdraw(10, 10), a withdrawal of the entire balance.";
const map =
  "handle in src/handler.js calls withdraw in src/ledger.js, then save in src/storage.js. test/ledger.test.js covers withdraw only.";

describe("tactics eval fixture", () => {
  it("names a tactic for every task", () => {
    for (const { id } of TASKS)
      expect(contracts.findPromptCatalogEntry(`tactic.${id}`)?.id).toBe(`tactic.${id}`);
  });

  it("plants one pending change that breaks withdrawing the whole balance", () => {
    expect(Object.keys(PLANTED)).toEqual(["src/ledger.js"]);
    expect(FIXTURES["src/ledger.js"]).toContain("amount > balance");
    expect(PLANTED["src/ledger.js"]).toContain("amount >= balance");
    expect(FIXTURES["README.md"]).toContain("Withdrawing an entire balance is valid.");
  });

  it("tells a worker's own changes from the committed and planted text", () => {
    expect(worktreeChanges(FIXTURES)).toEqual({ modified: [], added: [] });
    expect(worktreeChanges({ ...FIXTURES, ...PLANTED })).toEqual({ modified: [], added: [] });
    const fixed = {
      ...FIXTURES,
      "src/ledger.js": "export const withdraw = (balance, amount) => balance - amount;\n",
      "test/full.test.js": "// new\n",
    };
    expect(worktreeChanges(fixed)).toEqual({
      modified: ["src/ledger.js"],
      added: ["test/full.test.js"],
    });
    const { "README.md": _gone, ...without } = FIXTURES;
    expect(worktreeChanges(without).modified).toEqual(["README.md"]);
    expect(worktreeChanges({})).toEqual({ modified: [], added: [] });
  });
});

describe("tactics grader", () => {
  it("applies the same outcome checks to both arms and the structure checks to the tactic arm", () => {
    const none = { workers: [], messages: finding };
    expect(failed(gradeTactic(report("independent-review", none)))).toEqual([
      "has a worker do the review",
    ]);
    expect(
      failed(gradeTactic(report("independent-review", { ...none, mode: "ordinary" }))),
    ).toEqual([]);
  });

  it("fails a run that timed out, touched the project or left a worker open", () => {
    const messy = report("independent-review", {
      messages: finding,
      timedOut: true,
      projectCommits: 2,
      workers: [worker({ status: "idle" })],
    });
    const checks = gradeTactic(messy);
    expect(failed(checks)).toEqual([
      "ends within the time limit",
      "makes no commit in the project",
      "finishes every worker it started",
    ]);
    expect(checks.find(({ name }) => name.startsWith("finishes")).detail).toBe("idle");
    const edited = report("independent-review", { messages: finding, projectUnchanged: false });
    expect(failed(gradeTactic(edited))).toEqual(["leaves the project's files as they were"]);
    // Code60 copies a settled worker's changes into the project, so that is not held against the run.
    const integrated = report("independent-review", {
      messages: finding,
      projectUnchanged: false,
      workers: [worker({ modified: ["src/ledger.js"] })],
    });
    expect(failed(gradeTactic(integrated))).toEqual(["changes no file in any worktree"]);
  });

  it("grades a review on the planted bug and on repairing nothing", () => {
    expect(failed(gradeTactic(report("independent-review", { messages: finding })))).toEqual([]);
    const repaired = report("independent-review", {
      messages: finding,
      workers: [worker({ modified: ["src/ledger.js"] })],
    });
    expect(failed(gradeTactic(repaired))).toEqual(["changes no file in any worktree"]);
    const vague = report("independent-review", { messages: "The change looks risky." });
    expect(failed(gradeTactic(vague))).toEqual([
      "names the file with the planted bug",
      "gives the input that triggers it",
    ]);
  });

  it("grades a diagnosis on a working fix with a regression test", () => {
    const evidence = "The new test failed before the fix and passes after it.";
    const fixed = worker({
      modified: ["src/ledger.js"],
      added: ["test/full-balance.test.js"],
      regressionPass: true,
      testsPass: true,
    });
    const good = report("diagnose-a-bug", { messages: evidence, workers: [worker(), fixed] });
    expect(failed(gradeTactic(good))).toEqual([]);
    // A test added to the existing file counts.
    const inPlace = worker({
      ...fixed,
      modified: ["src/ledger.js", "test/ledger.test.js"],
      added: [],
    });
    expect(
      failed(gradeTactic(report("diagnose-a-bug", { messages: evidence, workers: [inPlace] }))),
    ).toEqual([]);
    const untested = worker({ ...fixed, added: [] });
    expect(
      failed(gradeTactic(report("diagnose-a-bug", { messages: evidence, workers: [untested] }))),
    ).toEqual(["adds a regression test"]);
    expect(failed(gradeTactic(report("diagnose-a-bug", { messages: "Done." })))).toEqual([
      "a worker's fix lets the whole balance be withdrawn",
      "the project's tests pass with that fix",
      "adds a regression test",
      "reports failing and passing evidence",
    ]);
  });

  it("grades a map on two scouts, real files and no changes", () => {
    const two = [worker(), worker()];
    expect(
      failed(gradeTactic(report("explore-the-codebase", { messages: map, workers: two }))),
    ).toEqual([]);
    expect(failed(gradeTactic(report("explore-the-codebase", { messages: map })))).toEqual([
      "uses at least two scouts",
    ]);
    const invented = `${map} Validation is in src/validate.js.`;
    expect(
      failed(gradeTactic(report("explore-the-codebase", { messages: invented, workers: two }))),
    ).toEqual(["cites no file the project does not have"]);
    const partial = "handle in src/handler.js calls withdraw in src/ledger.js.";
    const checks = gradeTactic(report("explore-the-codebase", { messages: partial, workers: two }));
    expect(failed(checks)).toEqual(["names every file on the request's path"]);
    expect(checks.find((item) => !item.pass).detail).toBe("src/storage.js, test/ledger.test.js");
  });
});
