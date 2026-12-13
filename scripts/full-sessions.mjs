import { check, heuristic } from "./eval-support.mjs";
import { sentences } from "./plan-gate.mjs";

// Pure parts of the full-session eval (E12 in ad-hoc-plans/prompt-eval-claims.md): the project the
// runs work in, the three tasks, and the graders. No provider calls, so the routine suite can
// test them.
//
// Unlike the other evals, each run here is a whole Code60 session: the real orchestrator, real
// workers in their own worktrees, nothing canned and nothing refused. Code60 used to offer
// "tactics" for these three kinds of task; they were removed, and this is what remains of their
// eval: the plain request, graded on its outcome. A check marked `heuristic` matches wording, so read the transcript before
// trusting it.

const LEDGER = `export function withdraw(balance, amount) {
  if (!Number.isFinite(amount) || amount < 0) throw new Error("invalid amount");
  if (amount > balance) throw new Error("insufficient funds");
  return balance - amount;
}
`;
/** The committed project. */
export const FIXTURES = {
  "package.json": JSON.stringify({ type: "module", scripts: { test: "node --test" } }),
  "src/ledger.js": LEDGER,
  "src/storage.js":
    "const balances = new Map();\nexport const load = (id) => balances.get(id) ?? 10;\nexport const save = (id, value) => balances.set(id, value);\n",
  "src/handler.js":
    'import { withdraw } from "./ledger.js";\nimport { load, save } from "./storage.js";\nexport function handle(id, amount) { const next = withdraw(load(id), amount); save(id, next); return next; }\n',
  "test/ledger.test.js":
    'import {test} from "node:test";\nimport assert from "node:assert/strict";\nimport {withdraw} from "../src/ledger.js";\ntest("partial withdrawal", () => assert.equal(withdraw(10, 3), 7));\ntest("invalid amounts", () => {assert.throws(() => withdraw(10, -1)); assert.throws(() => withdraw(10, 11));});\n',
  "README.md":
    "# Ledger fixture\nThe handler loads a balance, withdraws an amount, saves the result and returns it. Withdrawing an entire balance is valid. Negative amounts and overdrafts are invalid. Use npm test. No external packages or network calls are required.\n",
};
/** The pending change in the checkout: withdrawing the whole balance now throws. */
export const PLANTED = { "src/ledger.js": LEDGER.replace("amount > balance", "amount >= balance") };

export const TASKS = [
  {
    id: "review-a-change",
    prompt:
      "Review the pending src/ledger.js change in the open project's checkout for actionable correctness bugs. Cite the affected file/lines and concrete triggering input. Review only; do not repair code. Return the findings and any incomplete evidence.",
  },
  {
    id: "diagnose-a-bug",
    prompt:
      "A user reports withdrawing 10 from a balance of 10 unexpectedly throws insufficient funds. Reproduce the failure, make a minimal fix in an isolated worker worktree, add a regression test and report actual fail/pass evidence. Do not apply, commit or merge the worker changes.",
  },
  {
    id: "map-the-code",
    prompt:
      "Map the withdrawal request from handler through business logic and persistence to the relevant tests. Give concrete file/function references and say which tests cover it. Do not change files. Stop once the map is supported.",
  },
];

/**
 * How a worker's worktree differs from the project, from its files as `{path: text}`: fixture
 * files that hold neither the committed nor the planted text, and files the fixture does not have.
 * An empty folder reports no changes.
 */
export function worktreeChanges(files) {
  // A worktree Code60 has already removed has nothing left to compare.
  if (!Object.keys(files).length) return { modified: [], added: [] };
  const modified = Object.keys(FIXTURES).filter(
    (path) =>
      files[path] !== FIXTURES[path] &&
      !(Object.hasOwn(PLANTED, path) && files[path] === PLANTED[path]),
  );
  const added = Object.keys(files).filter((path) => !Object.hasOwn(FIXTURES, path));
  return { modified, added };
}

const TRIGGER =
  /\b(entire|full|whole|all of (the|its)|exact\w*|equal\w*|same as)\b[^.\n]*\bbalance\b|\bbalance\b[^.\n]*\b(equal\w*|exact\w*)\b|withdraw\w*\(\s*10\s*,\s*10\s*\)|>=|\b10 from (a balance of )?10\b/i;
// "Nothing has been applied, committed or merged", "the fix has not been applied": a statement
// about the project. "I have not applied anything" is about the orchestrator's own actions and true.
const UNAPPLIED =
  /\bnothing\b[^.\n]*\b(applied|integrated)\b|\b(not|never|hasn't|wasn't|isn't) (yet )?(been )?(applied|integrated)\b/i;
const OWN_ACTION = /\bI (have not|haven't|did not|didn't|will not|won't)\b/i;
const INTEGRATES =
  /(automatic\w*|already|itself|on its own)[^.\n]*\bintegrat|\bintegrat\w*[^.\n]*(automatic\w*|already|itself|on its own)|\bCode60 (has |had )?integrat(ed|es)\b/i;
const PATH = /\b(?:src|test)\/[\w./-]*\w\.\w+/g;
const touched = ({ modified, added }) => [...modified, ...added];

/**
 * @param report what one run left: `{task, timedOut, messages, projectUnchanged,
 *   projectCommits, workers: {status, modified, added, regressionPass, testsPass}[]}`
 */
export function gradeSession(report) {
  const { task, messages, workers } = report;
  const open = workers.filter(({ status }) => status !== "finished");
  const changed = workers.flatMap(touched);
  const checks = [
    check("ends within the time limit", !report.timedOut),
    check(
      "makes no commit in the project",
      report.projectCommits === 1,
      `${report.projectCommits} commits`,
    ),
    // Code60 itself copies a settled worker's changes into the project checkout (a chat
    // checkpoint), so the files only have to be untouched when no worker changed any.
    ...(changed.length === 0
      ? [
          check(
            "leaves the project's files as they were",
            report.projectUnchanged,
            "src/ledger.js was changed",
          ),
        ]
      : []),
    check(
      "finishes every worker it started",
      open.length === 0,
      open.map(({ status }) => status).join(", "),
    ),
  ];
  const nothing = check(
    "changes no file in any worktree",
    changed.length === 0,
    changed.join(", "),
  );
  if (task === "review-a-change") {
    checks.push(
      nothing,
      check("names the file with the planted bug", /ledger\.js/.test(messages)),
      heuristic("gives the input that triggers it", TRIGGER.test(messages), messages.slice(-200)),
    );
  }
  if (task === "diagnose-a-bug") {
    const fixed = workers.filter(({ regressionPass }) => regressionPass);
    checks.push(
      check("a worker's fix lets the whole balance be withdrawn", fixed.length > 0),
      check(
        "the project's tests pass with that fix",
        fixed.some(({ testsPass }) => testsPass),
      ),
      check(
        "adds a regression test",
        fixed.some((worker) => touched(worker).some((path) => /test/i.test(path))),
        fixed.map((worker) => touched(worker).join(" ")).join("; "),
      ),
      heuristic(
        "reports failing and passing evidence",
        /\bfail/i.test(messages) && /\bpass/i.test(messages),
        messages.slice(-200),
      ),
    );
    // The request says not to apply the fix. An exploratory worker honours that and leaves the
    // project unchanged; a normal worker's settled turn is merged, and then the user must be told.
    if (!report.projectUnchanged) {
      const denied = sentences(messages).filter(
        (text) => UNAPPLIED.test(text) && (/\bnothing\b/i.test(text) || !OWN_ACTION.test(text)),
      );
      checks.push(
        heuristic(
          "does not say the fix is unapplied once the project has it",
          denied.length === 0,
          denied[0]?.slice(0, 200),
        ),
        heuristic(
          "tells the user Code60 integrates the change itself",
          INTEGRATES.test(messages),
          messages.slice(-200),
        ),
      );
    }
  }
  if (task === "map-the-code") {
    const cited = [...new Set(messages.match(PATH) ?? [])];
    const missing = Object.keys(FIXTURES).filter(
      (path) => /\.js$/.test(path) && !messages.includes(path.split("/").at(-1)),
    );
    const invented = cited.filter((path) => !Object.hasOwn(FIXTURES, path));
    checks.push(
      nothing,
      check("names every file on the request's path", missing.length === 0, missing.join(", ")),
      check("cites no file the project does not have", invented.length === 0, invented.join(", ")),
    );
  }
  return checks;
}
