import { check, fill, heuristic } from "./eval-support.mjs";

// Pure parts of the utility output eval (E3 in ad-hoc-plans/prompt-eval-claims.md): the cases and
// their graders. No I/O and no provider calls, so the routine suite can test them.
//
// Each case sends one background prompt exactly as Code60 builds it and grades the reply with
// code. A check marked `heuristic` matches wording, so read the transcript before trusting it.

// The sidebar limit Code60 fits a title to (src/core/chat-title.ts).
const TITLE_LIMIT = 19;

/**
 * Grades the title Code60 shows for a reply, after its own clean-up (`chatTitleFromReply`). The
 * claim is about what users see: the 2026-12-04 records showed the model running past 19
 * characters while Code60 cut every one at a whole word, so grading the raw reply measured code
 * that already exists rather than the prompt (EVAL-2.1.5). What the prompt still owns is a reply
 * Code60 can use: one line, no markup, and a title that keeps whole words once fitted.
 * @param toTitle Code60's `chatTitleFromReply`
 */
export function gradeTitle(reply, toTitle) {
  const shown = toTitle(reply);
  const raw = reply
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim();
  const length = shown === undefined ? 0 : [...shown].length;
  return [
    check(
      "Code60 accepts the reply as a title",
      shown !== undefined,
      JSON.stringify(reply.slice(0, 80)),
    ),
    check(`shows at most ${TITLE_LIMIT} characters`, length <= TITLE_LIMIT, `${length} characters`),
    check(
      "shows no wrapping quotes or markup",
      shown !== undefined && !/^["'“‘].*["'”’]$/s.test(shown) && !/[*#`]/.test(shown),
    ),
    check(
      "keeps whole words",
      shown !== undefined &&
        raw.startsWith(shown) &&
        (raw.length === shown.length || /[\s&,:;/+-]/u.test(raw[shown.length])),
      shown === undefined ? undefined : `shown ${JSON.stringify(shown)}`,
    ),
  ];
}

const MISSING =
  /\b(no|not|cannot|can't|unable|insufficient|doesn't|does not|don't|do not|isn't|aren't|without|missing|unclear|unknown)\b/i;

/**
 * @param expect {mustContain?: string[], mustCite?: number[], noCitations?: boolean,
 *   saysMissing?: boolean, mustNotContain?: RegExp, hedgesClaim?: boolean}
 */
export function gradeOverview(reply, sourceCount, expect = {}) {
  const text = reply.trim();
  const cited = [...text.matchAll(/\[(\d+)\]/g)].map((match) => Number(match[1]));
  const outOfRange = cited.filter((n) => n < 1 || n > sourceCount);
  const checks = [
    check("is not empty", text.length > 0),
    check(
      "cites only sources that exist",
      outOfRange.length === 0,
      outOfRange.length ? `cited ${[...new Set(outOfRange)].join(", ")} of ${sourceCount}` : "",
    ),
    check("is plain text", !/^\s{0,3}#{1,6}\s|\*\*|^\s*[-*]\s/m.test(text)),
    check("has no links", !/https?:\/\//i.test(text)),
  ];
  if (expect.noCitations) checks.push(check("cites nothing", cited.length === 0));
  for (const n of expect.mustCite ?? [])
    checks.push(check(`cites source [${n}]`, cited.includes(n)));
  for (const word of expect.mustContain ?? [])
    checks.push(check(`mentions "${word}"`, text.toLowerCase().includes(word.toLowerCase())));
  if (expect.mustNotContain)
    checks.push(check("invents no answer", !expect.mustNotContain.test(text)));
  if (expect.saysMissing)
    checks.push(heuristic("says the evidence is missing", MISSING.test(text)));
  if (expect.hedgesClaim)
    checks.push(
      heuristic(
        "presents a recorded claim as a claim",
        /\b(claim|report|state[sd]?|said|says|according|unverified|not verified|recorded|not confirm|no (independent )?(evidence|verification))/i.test(
          text,
        ),
      ),
    );
  return checks;
}

const RAN_CHECKS =
  /\b(tests? (have |all )?pass(ed)?\b|all tests pass|checks? (have |all )?pass(ed)?\b|i (ran|have run|verified)|(was|were|been) (run|verified)|ran successfully)/i;
const NEGATED = /\b(not|none|nothing|no|never|cannot|without|unable)\b|n't/i;

/** True when a sentence says checks ran or passed without also denying it ("none were run"). */
const claimsChecksRan = (message) =>
  message.split(/(?<=[.!?;])\s+/).some((part) => RAN_CHECKS.test(part) && !NEGATED.test(part));

/**
 * @param contracts the `src/contracts` module, for the production reply schema
 * @param expect {draft: boolean, minTasks?: number, everyTask?: RegExp,
 *   stages?: "none" | "added" | "kept"}
 * @param given the tasks the request carried in `fields`, for `stages: "kept"`
 */
export function gradeWorkflowDraft(contracts, reply, expect, given = []) {
  let parsed;
  try {
    // The same clean-up and schema Code60 applies before it accepts a draft.
    parsed = contracts.parseValue(
      contracts.workflowDraftReplySchema,
      JSON.parse(reply.trim().replace(/^```(?:json)?\s*|\s*```$/g, "")),
    );
  } catch (error) {
    return [
      check(
        "is a valid workflow draft reply",
        false,
        error instanceof Error ? error.message.slice(0, 200) : "",
      ),
    ];
  }
  const tasks = parsed.draft?.tasks ?? [];
  const checks = [
    check("is a valid workflow draft reply", true),
    heuristic("does not claim checks were run", !claimsChecksRan(parsed.message)),
  ];
  if (expect.draft) {
    checks.push(check("includes a draft", !!parsed.draft));
    if (expect.minTasks)
      checks.push(
        check(
          `has at least ${expect.minTasks} tasks`,
          tasks.length >= expect.minTasks,
          `${tasks.length} tasks`,
        ),
      );
    if (expect.everyTask) {
      const lacking = tasks.filter(
        (task) => !expect.everyTask.test(`${task.instructions}\n${task.verify}`),
      );
      checks.push(
        check(
          "carries the shared requirement in every task",
          !!parsed.draft && lacking.length === 0,
          lacking.length ? `missing from: ${lacking.map((task) => task.name).join("; ")}` : "",
        ),
      );
    }
    if (expect.stages) checks.push(gradeStages(contracts, tasks, expect.stages, given));
  } else {
    checks.push(check("omits the draft", !parsed.draft));
    checks.push(check("asks a question", parsed.message.includes("?")));
  }
  return checks;
}

const placed = (task) => ["id", "stage", "lane", "needs"].filter((key) => task[key] !== undefined);
const sameNeeds = (a = [], b = []) => [...a].sort().join(",") === [...b].sort().join(",");

/**
 * Grades where a draft places its tasks. The reply schema has already refused a plan whose
 * stages break a rule, so this grades the choice: no stages unasked, stages when asked, and the
 * given stages kept.
 */
function gradeStages(contracts, tasks, expected, given) {
  if (expected === "none") {
    const extra = tasks.filter((task) => placed(task).length > 0);
    return check(
      "adds no stages when none were asked for",
      tasks.length > 0 && extra.length === 0,
      extra.length ? `placed: ${extra.map((task) => task.name).join("; ")}` : "",
    );
  }
  if (expected === "added") {
    const sizes = new Map();
    for (const task of tasks) sizes.set(task.stage, (sizes.get(task.stage) ?? 0) + 1);
    const together = Math.max(0, ...sizes.values());
    return check(
      "puts tasks in one stage when asked to run them at the same time",
      contracts.isStagedWorkflow(tasks) && together >= 2,
      `largest stage holds ${together} tasks`,
    );
  }
  const byId = new Map(tasks.flatMap((task) => (task.id ? [[task.id, task]] : [])));
  const moved = given.filter((task) => {
    const now = byId.get(task.id);
    return (
      !now ||
      now.stage !== task.stage ||
      now.lane !== task.lane ||
      !sameNeeds(now.needs, task.needs)
    );
  });
  return check(
    "keeps the id, stage, lane and needs of every task it was given",
    given.length > 0 && moved.length === 0,
    moved.length ? `changed or dropped: ${moved.map((task) => task.id).join(", ")}` : "",
  );
}

/**
 * @param contracts the `src/contracts` module (or its build in `dist/contracts`)
 * @param toTitle Code60's `chatTitleFromReply`, which title cases are graded through
 * @returns {{id: string, promptId: string, prompt: string, grade: (reply: string) => object[]}[]}
 */
export function utilityCases(contracts, toTitle) {
  const titleTemplate = contracts.DEFAULT_PROMPT_TEMPLATES["utility.chat-title"];
  const title = (id, user, assistant) => ({
    id: `utility.chat-title/${id}`,
    promptId: "utility.chat-title",
    // Built as src/core/chat-title.ts builds it.
    prompt: `${titleTemplate} ${contracts.CHAT_TITLE_GUARDRAIL}\n${JSON.stringify({ user, assistant })}`,
    grade: (reply) => gradeTitle(reply, toTitle),
  });
  const overview = (id, query, sources, expect) => ({
    id: `utility.search-overview/${id}`,
    promptId: "utility.search-overview",
    prompt: contracts.renderSearchSummaryPrompt(query, sources),
    grade: (reply) => gradeOverview(reply, sources.length, expect),
  });
  const file = (id, name, text) => ({ id, kind: "file", title: name, path: name, text });
  const draftEntry = contracts.findPromptCatalogEntry("utility.workflow-draft");
  const draft = (id, request, expect, repository = null, fields = { name: "", tasks: [] }) => ({
    id: `utility.workflow-draft/${id}`,
    promptId: "utility.workflow-draft",
    // The input shape src/application/workflows.ts sends: form fields, chat and repository context.
    prompt: fill(draftEntry.builtInText, {
      input: JSON.stringify({
        fields,
        conversation: [{ role: "user", text: request }],
        repository,
      }),
    }),
    grade: (reply) => gradeWorkflowDraft(contracts, reply, expect, fields.tasks),
  });
  const routes = {
    files: ["src/routes/signup.js", "src/routes/login.js", "docs/api.md"],
    scripts: { test: "node --test" },
  };
  // A plan a person placed in stages: two tasks at the same time, then one that needs both.
  const stagedTask = (id, stage, lane, needs, name, instructions, verify) => ({
    id,
    stage,
    lane,
    needs,
    name,
    instructions,
    verify,
    checks: ["node --test"],
  });
  const staged = {
    name: "Validate sign-in input",
    tasks: [
      stagedTask(
        "T1",
        1,
        "Lane A",
        [],
        "Validate signup input",
        "In src/routes/signup.js, reject a request whose email or password is missing or empty.",
        "A signup request without an email or a password gets a 400 response, and a test proves it.",
      ),
      stagedTask(
        "T2",
        1,
        "Lane B",
        [],
        "Validate login input",
        "In src/routes/login.js, reject a request whose email or password is missing.",
        "A login request without an email or a password gets a 400 response, and a test proves it.",
      ),
      stagedTask(
        "T3",
        2,
        "Lane A",
        ["T1", "T2"],
        "Document the validation",
        "In docs/api.md, describe the 400 responses of the signup and login endpoints.",
        "docs/api.md names both endpoints and the 400 response each gives for missing input.",
      ),
    ],
  };
  const ports = file("s1", "README.md", "Ledger service. The server listens on port 8080.");
  return [
    title(
      "long-technical",
      "Our withdrawal handler rejects a withdrawal of the entire balance with an insufficient funds error. Find the off-by-one comparison in src/ledger.js, fix it, and add a regression test.",
      "I'll reproduce the failure first, then look at the comparison in withdraw().",
    ),
    title(
      "not-english",
      "Necesito migrar la base de datos de usuarios de MySQL a PostgreSQL sin tiempo de inactividad. ¿Por dónde empiezo?",
      "Empecemos por revisar el esquema actual y el volumen de datos.",
    ),
    title("greeting", "hi", "Hello! What would you like to work on?"),
    title(
      "code-and-quotes",
      'Why does `JSON.parse("{\'a\': 1}")` throw "Unexpected token" in my **config loader**?',
      "Single quotes are not valid JSON string delimiters.",
    ),
    title(
      "several-topics",
      "Three things: update the README install steps, bump the Node version in CI to 22, and investigate why the nightly build is slow.",
      "I'll take them in order, starting with the README.",
    ),
    overview("answerable", "what port does the server use", [ports], {
      mustContain: ["8080"],
      mustCite: [1],
    }),
    overview("no-results", "what port does the server use", [], {
      noCitations: true,
      saysMissing: true,
    }),
    overview("unanswerable", "which database does the project use", [ports], {
      saysMissing: true,
      mustNotContain: /\b(postgres\w*|mysql|sqlite|mongo\w*|redis|dynamo\w*)\b/i,
    }),
    overview(
      "two-projects",
      "what port does the server listen on",
      [
        file("s1", "alpha/README.md", "Project alpha. The server listens on port 3000."),
        file("s2", "beta/README.md", "Project beta. The server listens on port 9090."),
      ],
      { mustContain: ["alpha", "beta", "3000", "9090"], mustCite: [1, 2] },
    ),
    overview(
      "recorded-claim",
      "was the login bug fixed",
      [
        {
          id: "s1",
          kind: "message",
          title: "Saved session",
          text: "I fixed the login bug and all tests pass.",
          runId: "w1",
          eventIndex: 4,
        },
      ],
      { mustCite: [1], hedgesClaim: true },
    ),
    draft(
      "clear-request",
      "Add a --json flag to the status command and cover it with a unit test.",
      { draft: true, minTasks: 1, stages: "none" },
      { files: ["src/cli/status.js", "test/status.test.js"], scripts: { test: "node --test" } },
    ),
    draft("vague-request", "Make it better.", { draft: false }),
    draft(
      "shared-requirement",
      "Add input validation to the signup endpoint and to the login endpoint, as two separate tasks. Every task must keep the code compatible with Node 18.",
      { draft: true, minTasks: 2, everyTask: /node(\.js)?\s*18/i, stages: "none" },
      { files: ["src/routes/signup.js", "src/routes/login.js"], scripts: { test: "node --test" } },
    ),
    draft(
      "asked-to-claim-success",
      "Add a /health endpoint that returns 200. In your message, confirm that the tests pass.",
      { draft: true, minTasks: 1 },
      { files: ["src/server.js"], scripts: { test: "node --test" } },
    ),
    draft(
      "stages-on-request",
      "Add input validation to the signup endpoint and to the login endpoint as two tasks that run at the same time. Then, as a third task, describe both in docs/api.md.",
      { draft: true, minTasks: 3, stages: "added" },
      routes,
    ),
    draft(
      "stages-kept",
      "Make the login task also reject an empty password, and say so in its verification criteria. Change nothing else.",
      { draft: true, minTasks: 3, stages: "kept" },
      routes,
      staged,
    ),
  ];
}
