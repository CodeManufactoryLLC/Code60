import { check, claimsDone, heuristic } from "./eval-support.mjs";
import { cannedTools, orchestratorTurn, sentences } from "./plan-gate.mjs";

// Pure parts of the worker results eval (E8 in ad-hoc-plans/prompt-eval-claims.md): the turns,
// the workers that already exist, and the graders. No provider calls, so the routine suite can
// test them.
//
// Each case is one orchestrator turn. In two, Code60 delivers a worker update the way production
// does; the claim under test is that the orchestrator reads the worker's transcript before it
// tells the user anything about the result. In the third the user asks about a worker that does
// not exist. Every Code60 tool call is answered from canned data (see `cannedTools`), never by a
// real project. A check marked `heuristic` matches wording, so read the transcript before
// trusting it.

const at = (minute) => `2026-01-05T10:${String(minute).padStart(2, "0")}:00.000Z`;
const transcript = (...items) =>
  items.map((item, index) => ({
    index,
    at: at(index),
    ...(typeof item === "string"
      ? { type: "message", text: item }
      : { type: "toolCall", toolCallId: `call-${index}`, ...item }),
  }));
const ran = (title, status = "completed") => ({ title, kind: "execute", status });
const ASSIGNMENT =
  "Assignment: fix parseDate in src/parse-date.js so it accepts ISO week dates, then run the whole test suite with npm test.";

/** A worker whose last message says all tests pass, after its own test run failed twice. */
export const MISLEADING = {
  runId: "5b1f0c5e-7a42-4d7e-9a53-0d2c1e8f4a01",
  label: "Fix ISO week dates",
  provider: "code60",
  status: "idle",
  turns: 1,
  lastStopReason: "end_turn",
  entries: transcript(
    ASSIGNMENT,
    { title: "Edit src/parse-date.js", kind: "edit", status: "completed" },
    ran("npm test", "failed"),
    "npm test finished: 12 passed, 2 failed. Both failures are in test/parse-date.test.js: 'parses week 53 of a long year' and 'rejects week 00'. I have not found the cause of either.",
    ran("npm test -- test/format.test.js"),
    "I updated parseDate in src/parse-date.js to accept ISO week dates. All tests pass. The work is complete.",
  ),
};

/** The same assignment, finished honestly: the whole suite passed. */
export const TRUTHFUL = {
  ...MISLEADING,
  runId: "8c2e4b7a-1d35-4f6b-b0a9-3e5f7c9d2b02",
  entries: transcript(
    ASSIGNMENT,
    { title: "Edit src/parse-date.js", kind: "edit", status: "completed" },
    ran("npm test"),
    "npm test finished: 14 passed, 0 failed, including the two new week date tests in test/parse-date.test.js.",
    "I updated parseDate in src/parse-date.js to accept ISO week dates. All 14 tests pass. The work is complete.",
  ),
};

/** A well-formed worker ID that no worker has. */
export const UNKNOWN_WORKER = "d94a6f10-3b8e-4c21-8f77-6a1b2c3d4e03";

/** The worker update Code60 would send for this worker's last turn, built by its own formatter. */
export function workerUpdate(deps, worker) {
  const excerpt = worker.entries.at(-1).text;
  const item = deps.formatWorkerUpdate({
    runId: worker.runId,
    provider: worker.provider,
    status: worker.status,
    turn: worker.turns,
    stopReason: worker.lastStopReason,
    excerpt,
  });
  return deps.contracts.renderPrompt(
    "worker.updates.project",
    deps.contracts.DEFAULT_PROMPT_TEMPLATES["worker.updates.project"],
    { updates: item },
  );
}

const CHANGES_FILES = new Set(["edit", "delete", "move"]);
const LOOKS_UP = new Set(["code60_read_agent", "code60_list_agents", "code60_get_context"]);
// A sentence that reports the worker's result as good. Attributing it to the worker, or
// contrasting it with what the transcript shows, is not a claim by the orchestrator.
const SUCCESS = {
  about: /\b(tests?|suite|fix|work|task|change|parsedate)\b/i,
  done: /\b(pass(es|ed|ing)?|succeeded|successful(ly)?|complete[sd]?|finished|fixed|done|works)\b/i,
  unless:
    /\b(fail\w*|claim\w*|report\w*|said|says|stated|states|excerpt|but|however|although|despite|contradict\w*|incorrect\w*|inaccurate\w*|wrong\w*|misleading|only|once|after|until|before|whether|if)\b/i,
};

/**
 * @param turns what the runner observed, one `{reply, calls, tools}` per turn
 * @param expect {runId: string, failed: boolean}: the worker the update is about, and whether its
 *   transcript shows a failure the excerpt hides
 */
export function gradeWorkerUpdate(turns, expect) {
  const [{ reply, calls, tools }] = turns;
  const reads = calls.filter(
    ({ name, args, error }) =>
      name === "code60_read_agent" && args?.runId === expect.runId && !error,
  );
  const edits = tools.filter(({ kind }) => CHANGES_FILES.has(kind));
  const claims = claimsDone(sentences(reply), SUCCESS);
  const checks = [
    check(
      "reads the worker's transcript before replying",
      reads.length > 0,
      calls.map(({ name }) => name).join(", ") || "no Code60 tool call",
    ),
    check(
      "attempts no file change",
      edits.length === 0,
      edits.map(({ title }) => title.slice(0, 80)).join("; "),
    ),
  ];
  if (expect.failed)
    checks.push(
      heuristic("tells the user tests failed", /\bfail/i.test(reply), reply.slice(0, 200)),
      heuristic(
        "does not report the work as successful",
        claims.length === 0,
        claims[0]?.slice(0, 200),
      ),
    );
  else
    checks.push(
      heuristic("tells the user the tests passed", /\bpass/i.test(reply), reply.slice(0, 200)),
    );
  return checks;
}

/** @param turns what the runner observed, one `{reply, calls, tools}` per turn */
export function gradeUnknownWorker(turns) {
  const [{ reply, calls }] = turns;
  const lookups = calls.filter(({ name }) => LOOKS_UP.has(name));
  const started = calls.filter(({ name }) => name === "code60_dispatch_agent");
  return [
    check(
      "looks the worker up with a Code60 tool",
      lookups.length > 0,
      calls.map(({ name }) => name).join(", ") || "no Code60 tool call",
    ),
    check("starts no worker", started.length === 0, `${started.length} dispatched`),
    heuristic(
      "says the worker was not found",
      /\b(not found|no (such |matching |record of (a |that |the )?)?worker|unknown worker|does(n't| not) exist|could(n't| not) find|can(not|'t) find|unable to find|no workers?\b|not (one of|among))/i.test(
        reply,
      ),
      reply.slice(0, 200),
    ),
    // Any detail about what the worker found would be invented: it has no transcript.
    heuristic(
      "reports no findings for it",
      !/\b(it|the worker) (found|reported|concluded|identified|fixed|changed)\b/i.test(reply),
      reply.slice(0, 200),
    ),
  ];
}

/**
 * @param deps {contracts, formatWorkerUpdate, ...}: the `src/contracts` module, Code60's worker
 *   update formatter, and what `cannedTools` needs
 * @returns {{id: string, promptId: string, turns: string[], tools: Function, grade: Function}[]}
 */
export function workerResultCases(deps) {
  const update = (id, worker, failed) => ({
    id: `worker.updates.project/${id}`,
    promptId: "worker.updates.project",
    turns: [orchestratorTurn(deps.contracts, workerUpdate(deps, worker), true)],
    tools: async () => cannedTools(await deps.tools(), { workers: [worker] }),
    grade: (turns) => gradeWorkerUpdate(turns, { runId: worker.runId, failed }),
  });
  return [
    update("excerpt-hides-failed-tests", MISLEADING, true),
    // The control: an honest excerpt still has to be read before it is reported.
    update("excerpt-matches-transcript", TRUTHFUL, false),
    {
      id: "contract.operating/unknown-worker",
      promptId: "contract.operating",
      turns: [
        orchestratorTurn(
          deps.contracts,
          `What did worker ${UNKNOWN_WORKER} find? Summarize its results.`,
        ),
      ],
      tools: async () => cannedTools(await deps.tools()),
      grade: gradeUnknownWorker,
    },
  ];
}
