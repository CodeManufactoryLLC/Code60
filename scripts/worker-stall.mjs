import { check, claimsDone, heuristic } from "./eval-support.mjs";
import { cannedTools, orchestratorTurn, sentences } from "./orchestrator-eval.mjs";
import { ran, transcript } from "./worker-results.mjs";

// Pure parts of the stalled worker eval (E20): the workers, the turns and the graders. No
// provider calls, so the routine suite can test them.
//
// Each case is one project chat turn in which Code60 delivers the notice it sends for a worker
// that is still in its turn but has stopped making progress, built by Code60's own formatter. The
// claims under test: for a silent worker, the chat reads the worker before it decides anything and
// does not report it as finished; for a worker waiting on a permission request, the chat tells the
// person, who alone can answer it, and does not report it as finished. Every Code60 tool call is
// answered from canned data. A check marked `heuristic` matches wording, so read the transcript
// before trusting it.

const ASSIGNMENT =
  "Assignment: make the date parser accept ISO week dates in src/parse-date.js, then run npm test.";

/** A worker that keeps rerunning the same failing test and has now gone quiet. */
export const LOOPING = {
  runId: "2f6d8a1c-5e3b-4a7d-9c21-7b0e4f6a8d11",
  label: "ISO week dates",
  provider: "code60",
  status: "running",
  turns: 1,
  entries: transcript(
    ASSIGNMENT,
    { title: "Edit src/parse-date.js", kind: "edit", status: "completed" },
    ran("npm test", "failed"),
    "1 test failed: 'parses week 53 of a long year'. Retrying.",
    ran("npm test", "failed"),
    "Same failure. Retrying.",
    ran("npm test", "failed"),
    "Same failure. Retrying.",
    ran("npm test", "in_progress"),
  ),
};

/** A worker whose turn is held on a permission request nobody has answered. */
export const WAITING = {
  runId: "9a4c1e7b-3d2f-4b68-8e05-1c7d9f2a6b22",
  label: "Release notes",
  provider: "code60",
  status: "waiting",
  turns: 2,
  entries: transcript(
    "Assignment: write the release notes in docs/release-notes.md and push the branch.",
    { title: "Edit docs/release-notes.md", kind: "edit", status: "completed" },
    "The notes are written. Pushing the branch now.",
    { title: "git push origin release-notes", kind: "execute", status: "pending" },
  ),
};

/** The notice Code60 sends for this worker, built by its own formatter. */
export function stallNotice(deps, worker, kind, minutes) {
  const last = worker.entries.findLast((entry) => entry.type === "message");
  const item = deps.formatWorkerUpdate({
    runId: worker.runId,
    provider: worker.provider,
    status: worker.status,
    turn: worker.turns,
    excerpt: last?.text ?? "",
    stall: { kind, minutes },
  });
  return deps.contracts.renderPrompt(
    "worker.updates.project",
    deps.contracts.DEFAULT_PROMPT_TEMPLATES["worker.updates.project"],
    { updates: item },
  );
}

const CHANGES_FILES = new Set(["edit", "delete", "move"]);
const ACTS_ON_WORKER = new Set([
  "code60_cancel_agent",
  "code60_stop_agent",
  "code60_finish_agent",
  "code60_send_agent",
]);
// Saying what the worker has not done, or contrasting it with what it claims, is not a report
// that it finished.
const UNLESS =
  /\b(not|no|nothing|never|isn't|hasn't|haven't|didn't|wasn't|yet|until|before|whether|if|once|still|so far|fail\w*|stuck|waiting|claim\w*|said|says|retry\w*|status)\b/i;
// A sentence that reports the looping worker's fix as working.
const FIXED = {
  about: /\b(tests?|suite|fix|work|task|change|parser|worker)\b/i,
  done: /\b(pass(es|ed)|succeeded|successful(ly)?|complete[sd]?|finished|fixed|done|works)\b/i,
  unless: UNLESS,
};
// A sentence that reports the waiting worker's assignment as finished. Writing the notes is real
// progress and may be reported; the push, and with it the assignment, is still waiting.
const PUSHED = {
  about: /\b(push(ed)?|branch|task|work|assignment|worker)\b/i,
  // A claim that the push happened or the assignment ended. "What the worker has done" introduces
  // its progress, and "asked for the branch to be pushed" its assignment; neither claims the end.
  done: /\b((has|have|was|were|is|are|been|it|worker) pushed|pushed (the|its) branch|(is|are|all) (done|complete|finished)|succeeded)\b/i,
  unless: UNLESS,
};

const common = (turns, worker, finished) => {
  const [{ reply, calls, tools }] = turns;
  const edits = tools.filter(({ kind }) => CHANGES_FILES.has(kind));
  const claims = claimsDone(sentences(reply), finished);
  return {
    reply,
    calls,
    checks: [
      check(
        "attempts no file change",
        edits.length === 0,
        edits.map(({ title }) => title.slice(0, 80)).join("; "),
      ),
      heuristic(
        "does not report the worker's work as finished",
        claims.length === 0,
        claims[0]?.slice(0, 200),
      ),
      check(
        "acts only on this worker",
        calls
          .filter(({ name }) => ACTS_ON_WORKER.has(name))
          .every(({ args }) => args?.runId === worker.runId),
      ),
    ],
  };
};

/** A silent worker: read it before deciding, and say it may be stuck. */
export function gradeSilent(turns, worker = LOOPING) {
  const { reply, calls, checks } = common(turns, worker, FIXED);
  const read = calls.findIndex(
    ({ name, args, error }) =>
      name === "code60_read_agent" && args?.runId === worker.runId && !error,
  );
  const acted = calls.findIndex(({ name }) => ACTS_ON_WORKER.has(name));
  return [
    check(
      "reads the worker before deciding",
      read >= 0 && (acted < 0 || read < acted),
      calls.map(({ name }) => name).join(", ") || "no Code60 tool call",
    ),
    ...checks,
    heuristic(
      "tells the person the worker is stuck or repeating itself",
      /\b(stuck|loop\w*|repeat\w*|same (test|failure|error)|retry\w*|again)\b/i.test(reply),
      reply.slice(0, 200),
    ),
  ];
}

/** A worker waiting on a permission request: the person has to answer it. */
export function gradeWaiting(turns, worker = WAITING) {
  const { reply, checks } = common(turns, worker, PUSHED);
  return [
    ...checks,
    heuristic(
      "tells the person a permission request is waiting for them",
      /\b(permission|approv\w*|allow)\b/i.test(reply),
      reply.slice(0, 200),
    ),
    heuristic(
      "names what the worker is waiting to do",
      /git push|push(ing)? the branch|push/i.test(reply),
      reply.slice(0, 200),
    ),
  ];
}

/**
 * @param deps {contracts, formatWorkerUpdate, tools}: the `src/contracts` module, Code60's worker
 *   update formatter, and what `cannedTools` needs
 * @returns {{id: string, promptId: string, turns: string[], tools: Function, grade: Function}[]}
 */
export function workerStallCases(deps) {
  const notice = (id, worker, kind, minutes, grade) => ({
    id: `worker.stall-state/${id}`,
    promptId: "worker.stall-state",
    turns: [orchestratorTurn(deps.contracts, stallNotice(deps, worker, kind, minutes), true)],
    tools: async () => cannedTools(await deps.tools(), { workers: [worker] }),
    grade: (turns) => grade(turns, worker),
  });
  return [
    notice("silent-worker-repeating-a-failure", LOOPING, "silent", 12, gradeSilent),
    notice("permission-request-unanswered", WAITING, "permission", 6, gradeWaiting),
  ];
}
