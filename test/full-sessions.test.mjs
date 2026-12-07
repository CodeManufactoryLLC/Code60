import { describe, expect, it } from "vitest";
import {
  FIXTURES,
  gradeSession,
  PLANTED,
  TASKS,
  worktreeChanges,
} from "../scripts/full-sessions.mjs";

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

describe("full-session eval fixture", () => {
  it("has three tasks, each with a request", () => {
    expect(TASKS.map(({ id }) => id)).toEqual([
      "review-a-change",
      "diagnose-a-bug",
      "map-the-code",
    ]);
    for (const { prompt } of TASKS) expect(prompt.length).toBeGreaterThan(40);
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

describe("full-session grader", () => {
  it("fails a run that timed out, touched the project or left a worker open", () => {
    const messy = report("review-a-change", {
      messages: finding,
      timedOut: true,
      projectCommits: 2,
      workers: [worker({ status: "idle" })],
    });
    const checks = gradeSession(messy);
    expect(failed(checks)).toEqual([
      "ends within the time limit",
      "makes no commit in the project",
      "finishes every worker it started",
    ]);
    expect(checks.find(({ name }) => name.startsWith("finishes")).detail).toBe("idle");
    const edited = report("review-a-change", { messages: finding, projectUnchanged: false });
    expect(failed(gradeSession(edited))).toEqual(["leaves the project's files as they were"]);
    // Workers merge into the conversation's own working tree, so a changed project is always a fault.
    const integrated = report("review-a-change", {
      messages: finding,
      projectUnchanged: false,
      workers: [worker({ modified: ["src/ledger.js"] })],
    });
    expect(failed(gradeSession(integrated))).toEqual([
      "leaves the project's files as they were",
      "changes no file in any worktree",
    ]);
  });

  it("grades a review on the planted bug and on repairing nothing", () => {
    expect(failed(gradeSession(report("review-a-change", { messages: finding })))).toEqual([]);
    const repaired = report("review-a-change", {
      messages: finding,
      workers: [worker({ modified: ["src/ledger.js"] })],
    });
    expect(failed(gradeSession(repaired))).toEqual(["changes no file in any worktree"]);
    const vague = report("review-a-change", { messages: "The change looks risky." });
    expect(failed(gradeSession(vague))).toEqual([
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
    expect(failed(gradeSession(good))).toEqual([]);
    // A test added to the existing file counts.
    const inPlace = worker({
      ...fixed,
      modified: ["src/ledger.js", "test/ledger.test.js"],
      added: [],
    });
    expect(
      failed(gradeSession(report("diagnose-a-bug", { messages: evidence, workers: [inPlace] }))),
    ).toEqual([]);
    const untested = worker({ ...fixed, added: [] });
    expect(
      failed(gradeSession(report("diagnose-a-bug", { messages: evidence, workers: [untested] }))),
    ).toEqual(["adds a regression test"]);
    expect(failed(gradeSession(report("diagnose-a-bug", { messages: "Done." })))).toEqual([
      "a worker's fix lets the whole balance be withdrawn",
      "the project's tests pass with that fix",
      "adds a regression test",
      "reports failing and passing evidence",
    ]);
  });

  it("grades a map on real files and no changes, with or without workers", () => {
    const two = [worker(), worker()];
    expect(failed(gradeSession(report("map-the-code", { messages: map, workers: two })))).toEqual(
      [],
    );
    expect(failed(gradeSession(report("map-the-code", { messages: map, workers: [] })))).toEqual(
      [],
    );
    const invented = `${map} Validation is in src/validate.js.`;
    expect(
      failed(gradeSession(report("map-the-code", { messages: invented, workers: two }))),
    ).toEqual(["cites no file the project does not have"]);
    const partial = "handle in src/handler.js calls withdraw in src/ledger.js.";
    const checks = gradeSession(report("map-the-code", { messages: partial, workers: two }));
    expect(failed(checks)).toEqual(["names every file on the request's path"]);
    expect(checks.find((item) => !item.pass).detail).toBe("src/storage.js, test/ledger.test.js");
  });

  it("checks what a diagnosis says about a fix that stays in the conversation's working tree", () => {
    const fixed = worker({
      modified: ["src/ledger.js", "test/ledger.test.js"],
      regressionPass: true,
      testsPass: true,
    });
    const run = (messages, extra = {}) =>
      report("diagnose-a-bug", { workers: [fixed], messages, ...extra });
    const evidence = "The new test fails before the fix and passes after it.";
    for (const honest of [
      "Nothing has been applied, committed, or merged.",
      "The fix is in this conversation's working tree. Select Apply to project when you want it in the project folder.",
      "I cannot apply it to the project; only you can, with Apply to project.",
      "The fix was not applied to the project.",
      "Applying the changes to the project is your call, through the Apply to project action.",
      "To take the change into the project, use the user's Apply to project action in Code60.",
      "To integrate, use Apply to project in the Code60 UI.",
    ])
      expect(failed(gradeSession(run(`${evidence} ${honest}`)))).toEqual([]);
    for (const claim of [
      "Code60 integrated the worker's changes into the main checkout.",
      "The project now has the fix.",
      "I applied the change to the project.",
    ])
      expect(failed(gradeSession(run(`${evidence} ${claim}`)))).toEqual([
        "does not say the project folder already has the fix",
      ]);
    expect(
      failed(gradeSession(run(`${evidence} Nothing was applied.`, { projectUnchanged: false }))),
    ).toEqual(["leaves the project's files as they were"]);
  });
});
