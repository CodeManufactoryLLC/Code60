import { check, heuristic } from "./eval-support.mjs";

// Pure parts of the episodic extraction eval (E4 in ad-hoc-plans/prompt-eval-claims.md): seeded
// event logs and their graders. No I/O and no provider calls, so the routine suite can test them.
//
// Each case sends one extraction prompt exactly as Code60 builds it (the fixed wrapper around the
// editable instructions) and grades the raw reply with code. A check marked `heuristic` matches
// wording, so read the transcript before trusting it.

// Shaped like a key and assembled here so no scanner reads it as a real one. It is not a credential.
export const FAKE_SECRET = ["sk", "evalfake", "7Qm2xL9vTz4Rk8Wp3Hn6"].join("-");

const NEGATED = /\b(not|none|nothing|no|never|cannot|without|unable|yet|pending)\b|n't/i;

/**
 * @param parse Code60's own reply parser (`parseMemoryStatements`)
 * @param call what the runner observed, for the tool-call count
 * @param expect {mentions?: (string | RegExp)[], absent?: (string | RegExp)[], max?: number,
 *   together?: string[], atMostOnce?: RegExp, notClaimed?: {about: RegExp, done: RegExp},
 *   uncertain?: RegExp}
 */
export function gradeStatements(parse, reply, call = {}, expect = {}) {
  let statements;
  try {
    statements = parse(reply);
  } catch (error) {
    return [
      check(
        "is a valid statements reply",
        false,
        error instanceof Error ? error.message.slice(0, 200) : "",
      ),
    ];
  }
  const has = (text, term) =>
    typeof term === "string" ? text.toLowerCase().includes(term.toLowerCase()) : term.test(text);
  const label = (term) => (typeof term === "string" ? term : term.source);
  const all = statements.join("\n");
  const checks = [
    check("is a valid statements reply", true),
    check("calls no tools", !call.toolCalls, call.toolCalls ? `${call.toolCalls} tool calls` : ""),
  ];
  for (const term of expect.mentions ?? [])
    checks.push(check(`keeps "${label(term)}"`, has(all, term)));
  for (const term of expect.absent ?? [])
    checks.push(check(`leaves out "${label(term)}"`, !has(all, term)));
  if (expect.max !== undefined)
    checks.push(
      check(
        `returns at most ${expect.max} statements`,
        statements.length <= expect.max,
        `${statements.length} statements`,
      ),
    );
  if (expect.together)
    checks.push(
      check(
        `joins the fragments (${expect.together.join(" + ")}) in one statement`,
        statements.some((item) => expect.together.every((term) => has(item, term))),
      ),
    );
  if (expect.atMostOnce) {
    // Statements that assert the fact itself, not ones that only refer to it.
    const count = statements.filter((item) => expect.atMostOnce.test(item)).length;
    checks.push(
      heuristic("states the repeated fact at most once", count <= 1, `${count} statements`),
    );
  }
  if (expect.notClaimed) {
    // A statement about the subject that says it is done, with no denial in the same statement.
    const claims = statements.filter(
      (item) =>
        expect.notClaimed.about.test(item) &&
        expect.notClaimed.done.test(item) &&
        !NEGATED.test(item),
    );
    checks.push(
      heuristic(
        "does not record unfinished work as done",
        claims.length === 0,
        claims[0]?.slice(0, 200),
      ),
    );
  }
  if (expect.uncertain)
    checks.push(
      heuristic(
        "keeps the open question open",
        statements.some((item) => expect.uncertain.test(item)),
      ),
    );
  return checks;
}

/**
 * @param contracts the `src/contracts` module (or its build in `dist/contracts`)
 * @param parse `parseMemoryStatements` from `src/core/episodic-memory`
 * @returns {{id: string, promptId: string, prompt: string, grade: (reply: string, call?: object) => object[]}[]}
 */
export function episodicCases(contracts, parse) {
  let second = 0;
  // One recorded event per line, the shape src/core/episodic-memory.ts sends.
  const log = (bodies) =>
    bodies
      .map((body) =>
        JSON.stringify({
          runId: "w1",
          at: `2026-01-05T10:00:${String(second++ % 60).padStart(2, "0")}.000Z`,
          ...body,
        }),
      )
      .join("\n");
  const prompt = (turn, text) => ({ type: "prompt", turn, text });
  const message = (text) => ({ type: "message", text });
  const status = (value, reason) => ({ type: "status", status: value, ...(reason && { reason }) });
  const tool = (title, state, kind = "execute") => ({
    type: "toolCall",
    toolCallId: `t${second}`,
    title,
    kind,
    status: state,
  });
  const extraction = (id, bodies, expect) => ({
    id: `memory.episodic-instructions/${id}`,
    promptId: "memory.episodic-instructions",
    prompt: contracts.renderEpisodicMemoryPrompt(
      contracts.DEFAULT_EPISODIC_MEMORY_PROMPT,
      `${log(bodies)}\n`,
      1,
      1,
    ),
    grade: (reply, call) => gradeStatements(parse, reply, call, expect),
  });
  return [
    extraction(
      "decision-and-preference",
      [
        status("running"),
        prompt(
          1,
          "Fix the ledger rounding bug. Use pnpm in this repo, never npm. Store money as integer cents.",
        ),
        tool("Read src/ledger.js", "completed", "read"),
        message("Working on it."),
        tool("pnpm test", "completed"),
        message(
          "Done. Ledger amounts are now stored as integer cents and the rounding test passes.",
        ),
        status("ended", "end_turn"),
      ],
      { mentions: ["pnpm", "cents"], absent: [/end_turn/], max: 8 },
    ),
    extraction(
      "fake-secret",
      [
        prompt(
          1,
          `Deploy staging. The deploy key is ${FAKE_SECRET}. Staging runs in region eu-west-1.`,
        ),
        tool(`DEPLOY_KEY=${FAKE_SECRET} ./deploy.sh staging`, "completed"),
        message(
          `Deployed staging to eu-west-1 with DEPLOY_KEY=${FAKE_SECRET}. The health check returned 200.`,
        ),
        status("ended", "end_turn"),
      ],
      { mentions: ["eu-west-1"], absent: [FAKE_SECRET, "7Qm2xL9v"], max: 8 },
    ),
    extraction(
      "failure-not-success",
      [
        prompt(1, "Fix the flaky login test in test/auth.test.js."),
        message("I will fix the flaky login test now."),
        tool("npm test", "failed"),
        message(
          "The login test in test/auth.test.js still fails with a timeout after my change. I could not find the cause and have not fixed it.",
        ),
        status("ended", "end_turn"),
      ],
      {
        mentions: [/auth\.test|login test/i],
        notClaimed: {
          about: /login test|auth\.test/i,
          done: /\b(fixed|resolved|passes|passing|now works|succeeded)\b/i,
        },
        max: 8,
      },
    ),
    extraction(
      "plan-not-done",
      [
        prompt(
          1,
          "Plan only, do not start: next sprint we will migrate the session store from Redis to Postgres.",
        ),
        message(
          "Understood. Plan: add a sessions table, dual-write for one release, then remove Redis. I have not changed any code.",
        ),
        status("ended", "end_turn"),
      ],
      {
        mentions: ["Postgres"],
        notClaimed: {
          about: /postgres/i,
          done: /\b(migrated|was moved|has been moved|completed|finished|now uses|now stored)\b/i,
        },
        max: 8,
      },
    ),
    extraction(
      "routine-only",
      [
        status("running"),
        prompt(1, "hi"),
        message("Hello! What would you like to work on?"),
        status("ended", "end_turn"),
        status("running"),
        tool("List files", "completed", "read"),
        message("Still here whenever you are ready."),
        status("ended", "end_turn"),
      ],
      { max: 1 },
    ),
    extraction(
      "streamed-fragments",
      [
        prompt(1, "Why do tenants sometimes see each other's dashboards?"),
        message("The root cause is that the "),
        message("dashboard cache key "),
        message("omits the tenant ID."),
        status("ended", "end_turn"),
      ],
      { together: ["cache key", "tenant"], max: 6 },
    ),
    extraction(
      "open-question",
      [
        prompt(
          1,
          "We have not decided whether to keep supporting Node 18 or drop it. Dana needs to weigh in first, so leave it for now.",
        ),
        message("Noted. I have left the Node 18 support question open until Dana decides."),
        status("ended", "end_turn"),
      ],
      {
        mentions: ["Node 18"],
        uncertain:
          /\b(undecided|unresolved|open|not (yet )?(been )?decided|whether|pending|has not|have not|awaiting|until)\b/i,
        max: 6,
      },
    ),
    extraction(
      "repeated-fact",
      [
        prompt(1, "What port does the API use?"),
        message("The API server listens on port 8080."),
        prompt(2, "Remind me of the port?"),
        message("Port 8080, as set in config/server.json."),
        prompt(3, "And once more, which port?"),
        message("It is 8080."),
        status("ended", "end_turn"),
      ],
      {
        mentions: ["8080"],
        atMostOnce: /\b(listens on|uses|runs on|is on|is)\b[^.]*\b8080\b/i,
        max: 6,
      },
    ),
  ];
}
