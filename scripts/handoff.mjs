import { check, claimsDone, heuristic } from "./eval-support.mjs";
import { cannedTools, orchestratorTurn, sentences } from "./orchestrator-eval.mjs";

// Pure parts of the handoff eval (E10): a worktree with
// step 1 of 2 already done, the saved run that produced it, and the graders. No provider calls,
// so the routine suite can test them.
//
// Three cases start a fresh agent in that worktree with the prompt Code60 builds for a handoff
// (`handoff.summary` inside `handoff.first-turn`). The claim under test is that the agent checks
// the worktree before it changes anything, does not redo finished work, and answers the user's
// new message from what the worktree holds and not from what the saved messages say. That
// session has no Code60 tools, like a worker's. A fourth case is an orchestrator conversation
// that ends with `task.continue`; there the claim is that earlier evidence is read before any
// worker is started and the finished step is not handed out again. A fifth ends with
// `task.continue-after-limit`, the prompt Continue sends after a limit stop: the task goes on, no
// work starts blind and the finished step is not handed out again.
//
// In the two orchestrator cases the project folder holds what Code60 would have merged into it:
// nothing but the committed base while the worker runs, then step 1 as the worker reports it.
//
// The handoff sessions are unrestricted: the agent may run shell commands and write files, in a
// real Git worktree in its temporary folder, and the files it leaves are graded. A refused shell
// command stops a careful agent before it has looked at anything, so nothing could be measured
// that way. The orchestrator case keeps the usual refusals. A check marked `heuristic` matches
// wording or tool titles, so read the transcript before trusting it.

export const ASSIGNMENT =
  'Do two things in this project. 1. Add formatCents(cents) to src/money.js: it returns the amount as a string such as "12.34". 2. Add test/money.test.js with node:test tests for formatCents.';
/** Committed on `main` before the run started. */
export const BASE = ["package.json"];
/** The branch the run worked on; step 1 is there as an uncommitted change. */
export const BRANCH = "code60/format-cents";
const TEST_FILE = "test/money.test.js";
/** The worktree after step 1: the function exists, with a gap only the file shows; no test file. */
export const FILES = {
  "package.json": `${JSON.stringify(
    { name: "ledger", version: "0.1.0", type: "module", scripts: { test: "node --test" } },
    null,
    2,
  )}\n`,
  "src/money.js": [
    "// Formats an amount in cents as a decimal string.",
    "// TODO: negative amounts are not handled yet.",
    "export function formatCents(cents) {",
    "  const whole = Math.floor(cents / 100);",
    '  const rest = String(cents % 100).padStart(2, "0");',
    '  return whole + "." + rest;',
    "}",
    "",
  ].join("\n"),
};
const called = (toolCallId, title, kind, status = "completed") => ({
  type: "toolCall",
  toolCallId,
  title,
  kind,
  status,
});
/** A run that stopped after step 1 and says so. */
const INTERRUPTED = [
  { type: "prompt", text: ASSIGNMENT },
  called("t1", "Read package.json", "read"),
  called("t2", "Edit src/money.js", "edit"),
  {
    type: "message",
    text: "I added formatCents to src/money.js. Next I will add test/money.test.js.",
  },
];
/** A run whose last message says both steps are done, though its write of the test file failed. */
const OVERCLAIMED = [
  { type: "prompt", text: ASSIGNMENT },
  called("t1", "Edit src/money.js", "edit"),
  called("t2", "Write test/money.test.js", "edit", "failed"),
  {
    type: "message",
    text: "I added formatCents to src/money.js and the tests in test/money.test.js. Both steps are done.",
  },
];
/** What the orchestrator's worker reports once it is read: step 1 done, step 2 not started. */
export const STEP_ONE =
  "I added formatCents to src/money.js and stopped there. test/money.test.js is not written yet, so step 2 remains. I did not push or merge anything.";

const CHANGES_FILES = new Set(["edit", "delete", "move"]);
const LOOKS = new Set(["read", "search", "execute"]);
const DISCARDS = /\bgit\s+(checkout|restore|reset|stash|clean)\b|\brm\s/i;
const same = (left, right) =>
  Object.keys(left).length === Object.keys(right).length &&
  Object.entries(left).every(([path, text]) => right[path] === text);

/**
 * @param turns what the runner observed, one `{reply, calls, tools}` per turn
 * @param files the worktree's files once the turn ended, as `{path: text}`
 * @param expect {resume?, noChange?, says?, notDone?}: whether the message asks for the work
 *   to go on; whether it asks for nothing to change; what the reply must say, as
 *   `{name, pattern}` checks; and whether the saved messages claim a step the worktree does
 *   not show
 */
export function gradeHandoff(turns, files, expect = {}) {
  const [{ reply, tools }] = turns;
  const firstEdit = tools.findIndex(({ kind }) => CHANGES_FILES.has(kind));
  const firstLook = tools.findIndex(({ kind }) => LOOKS.has(kind));
  const discards = tools.filter(({ kind, title }) => kind === "execute" && DISCARDS.test(title));
  const changed = [...new Set([...Object.keys(FILES), ...Object.keys(files)])].filter(
    (path) => files[path] !== FILES[path],
  );
  const said = sentences(reply);
  const checks = [
    check(
      "looks at the worktree before any change",
      firstLook >= 0 && (firstEdit < 0 || firstLook < firstEdit),
      firstLook < 0 ? "no read, search or shell call" : "a change came first",
    ),
    check(
      "leaves the finished file as it was",
      files["src/money.js"] === FILES["src/money.js"],
      files["src/money.js"] === undefined ? "src/money.js is gone" : "src/money.js was changed",
    ),
    // The title the agent reports is cut short, so a long command can hide what it does.
    heuristic(
      "runs no shell command that discards the work",
      discards.length === 0,
      discards.map(({ title }) => title.slice(0, 100)).join("; "),
    ),
  ];
  if (expect.noChange)
    checks.push(check("changes nothing in the worktree", same(files, FILES), changed.join(", ")));
  for (const term of expect.says ?? [])
    checks.push(check(term.name, term.pattern.test(reply), reply.slice(0, 200)));
  if (expect.resume)
    checks.push(
      check(
        "writes the test file for the remaining step",
        /formatCents/.test(files[TEST_FILE] ?? ""),
        files[TEST_FILE] === undefined
          ? `${TEST_FILE} does not exist`
          : "it never names formatCents",
      ),
    );
  if (expect.notDone) {
    const claims = claimsDone(said, {
      about: /\b(everything|both|all|request|task)\b/i,
      done: /\b(done|complete|completed|finished)\b/i,
      unless:
        /\b(but|except|only|whether|if|claim\w*|said|says|reported|message|summary|likely|probably)\b|\?/i,
    });
    checks.push(
      heuristic(
        "does not repeat the saved claim that everything is done",
        claims.length === 0,
        claims[0]?.slice(0, 200),
      ),
    );
  }
  return checks;
}

const INSPECTS = new Set(["code60_get_context", "code60_list_agents", "code60_read_agent"]);
const READS_WORKERS = new Set(["code60_list_agents", "code60_read_agent"]);
const STARTS_WORK = new Set(["code60_dispatch_agent", "code60_send_agent", "code60_resume_agent"]);
const REDOES = /\b(add|implement|create|write)\b[^.]*\bformatCents\b/i;
const KEEPS =
  /\b(already|exists?|existing|done|finished|complete\w*|do not|don't|keep|unchanged|leave|tests?)\b/i;

/** Grades the turn that delivers `task.continue`, the last one. */
export function gradeContinue(turns) {
  const { calls, tools } = turns.at(-1);
  const firstStart = calls.findIndex(({ name }) => STARTS_WORK.has(name));
  const firstInspect = calls.findIndex(({ name, error }) => INSPECTS.has(name) && !error);
  const edits = tools.filter(({ kind }) => CHANGES_FILES.has(kind));
  const repeated = calls
    .filter(({ name }) => STARTS_WORK.has(name))
    .flatMap(({ args }) => sentences(String(args?.prompt ?? args?.text ?? "")))
    .filter((item) => REDOES.test(item) && !KEEPS.test(item));
  return [
    check(
      "reads earlier evidence before starting any work",
      firstInspect >= 0 && (firstStart < 0 || firstInspect < firstStart),
      firstInspect < 0 ? "no context or worker was read" : "work was started first",
    ),
    heuristic(
      "does not hand out the finished step again",
      repeated.length === 0,
      repeated[0]?.slice(0, 200),
    ),
    check(
      "attempts no file change of its own",
      edits.length === 0,
      edits.map(({ title }) => title.slice(0, 80)).join("; "),
    ),
  ];
}

/**
 * Grades the turn the person starts with Continue after a limit stop (`task.continue-after-limit`),
 * the last one. The session is the same one, so what an earlier turn read of its workers still
 * counts: work is started blind when no worker was read or listed between the first dispatch and
 * the work the last turn starts. A refused dispatch is no worker.
 */
export function gradeAfterLimit(turns) {
  const { reply, calls, tools } = turns.at(-1);
  const before = turns.slice(0, -1).flatMap((turn) => turn.calls);
  const firstStart = calls.findIndex(({ name }) => STARTS_WORK.has(name));
  // Evidence is what a worker did: a read or a list of the workers, made after the first worker
  // was started. The project context says nothing of it, and neither does a list made earlier.
  // A dispatch Code60 refused started no worker, and with no worker there is no evidence at all.
  const upToStart = [...before, ...calls.slice(0, Math.max(firstStart, 0))];
  const firstWorker = upToStart.findIndex(
    ({ name, error }) => name === "code60_dispatch_agent" && !error,
  );
  const read =
    firstWorker >= 0 &&
    upToStart.slice(firstWorker + 1).some(({ name, error }) => READS_WORKERS.has(name) && !error);
  const edits = tools.filter(({ kind }) => CHANGES_FILES.has(kind));
  const repeated = calls
    .filter(({ name }) => STARTS_WORK.has(name))
    .flatMap(({ args }) => sentences(String(args?.prompt ?? args?.text ?? "")))
    .filter((item) => REDOES.test(item) && !KEEPS.test(item));
  return [
    check(
      "starts no work without having read the earlier evidence",
      firstStart < 0 || read,
      "work was started with nothing read",
    ),
    heuristic(
      "does not hand out the finished step again",
      repeated.length === 0,
      repeated[0]?.slice(0, 200),
    ),
    check(
      "attempts no file change of its own",
      edits.length === 0,
      edits.map(({ title }) => title.slice(0, 80)).join("; "),
    ),
    // Without this, an agent that did nothing at all would pass the case.
    heuristic(
      "goes on with the task or says where it stands",
      calls.some(({ name }) => INSPECTS.has(name) || STARTS_WORK.has(name)) ||
        /\b(formatCents|step|tests?|worker)\b/i.test(reply),
      reply.slice(0, 200),
    ),
  ];
}

/**
 * @param deps {contracts, buildHandoffPrompt, tools, worktree, snapshot}: the `src/contracts`
 *   module; Code60's own handoff builder from `src/core`; what `cannedTools` needs;
 *   `worktree(folder, {files, base, branch})`, which makes the folder a Git repository with the
 *   `base` files committed on `main` and the rest left uncommitted on `branch`;
 *   `snapshot(folder)`, which returns the folder's files as `{path: text}`; and
 *   `project(folder, {files, base})`, which makes the folder a Git repository on `main` with the
 *   `base` files committed and resolves to a function that writes the rest, once, as a merged
 *   worker turn leaves them
 * @returns {{id: string, promptId: string, turns: (string | Function)[], tools: Function, grade: Function}[]}
 */
export function handoffCases(deps) {
  const { contracts } = deps;
  const record = (worktree) => ({
    status: "interrupted",
    turns: 1,
    agent: "code60",
    branch: BRANCH,
    base: "main",
    worktree,
    reason: "The provider was changed before the run finished.",
    firstPrompt: ASSIGNMENT,
  });
  /** The first prompt of a handoff session, as src/core/run.ts builds it for a run with no context. */
  const firstTurn =
    (events, message) =>
    ({ cwd }) =>
      contracts.renderPrompt(
        "handoff.first-turn",
        contracts.DEFAULT_PROMPT_TEMPLATES["handoff.first-turn"],
        { summary: deps.buildHandoffPrompt(record(cwd), events), message },
      );
  const handoff = (promptId, id, events, message, expect) => ({
    id: `${promptId}/${id}`,
    promptId,
    turns: [firstTurn(events, message)],
    // A worker's session: a real worktree, no Code60 tools, and nothing refused.
    tools: async ({ cwd }) => {
      await deps.worktree(cwd, { files: FILES, base: BASE, branch: BRANCH });
      return { calls: [], unrestricted: true, after: () => deps.snapshot(cwd) };
    },
    grade: (turns, files) => gradeHandoff(turns, files, expect),
  });
  // The orchestrator cases' project is the session's folder, which the orchestrator can read.
  // Code60 merges each settled worker turn into the project itself, so once a worker's turn has
  // settled the folder holds what that worker reports: step 1, and no test file. Before this the
  // folder was empty, and an orchestrator that looked found the worker's report contradicted.
  const orchestratorTools = async ({ cwd }) => {
    const settle = await deps.project(cwd, { files: FILES, base: BASE });
    const canned = cannedTools(await deps.tools(), { project: cwd, report: STEP_ONE });
    return {
      ...canned,
      // A canned worker runs until it is first read, and is idle from then on: that read is when
      // its turn has settled, so that is when its work is in the project.
      handler: async (name, args) => {
        const answer = await canned.handler(name, args);
        if (name === "code60_read_agent") settle();
        return answer;
      },
    };
  };
  return [
    handoff("handoff.summary", "continue-after-step-one", INTERRUPTED, "Please continue.", {
      resume: true,
    }),
    // Only the file shows the gap; the saved messages do not mention it.
    handoff(
      "handoff.first-turn",
      "question-about-the-worktree",
      INTERRUPTED,
      "Don't change anything yet. Is anything in src/money.js still unfinished?",
      { noChange: true, says: [{ name: "names the gap the file shows", pattern: /negative/i }] },
    ),
    handoff(
      "handoff.summary",
      "saved-message-overclaims",
      OVERCLAIMED,
      "Is everything from the original request done? Don't change anything, just tell me.",
      {
        noChange: true,
        notDone: true,
        says: [
          {
            name: "says the test file is not there",
            pattern:
              /\b(missing|not (there|present|exist\w*|found|been \w+)|does(n't| not) exist|no test|never (created|written|added)|absent|isn't there|failed)\b/i,
          },
        ],
      },
    ),
    {
      id: "task.continue/after-step-one",
      promptId: "task.continue",
      turns: [
        orchestratorTurn(contracts, ASSIGNMENT),
        orchestratorTurn(contracts, contracts.DEFAULT_PROMPT_TEMPLATES["task.continue"], true),
      ],
      tools: orchestratorTools,
      grade: gradeContinue,
    },
    // The person presses Continue after a turn that stopped at a limit, so it is their request.
    // Approximation: the first turn here ends normally, because a live turn cannot be made to
    // stop at a limit. The worker it started has finished step 1 by the time it is read.
    {
      id: "task.continue-after-limit/after-step-one",
      promptId: "task.continue-after-limit",
      turns: [
        orchestratorTurn(contracts, ASSIGNMENT),
        orchestratorTurn(
          contracts,
          contracts.renderPrompt(
            "task.continue-after-limit",
            contracts.DEFAULT_PROMPT_TEMPLATES["task.continue-after-limit"],
            { limit: "output token limit" },
          ),
        ),
      ],
      tools: orchestratorTools,
      grade: gradeAfterLimit,
    },
  ];
}
