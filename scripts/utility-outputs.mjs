import { check, heuristic } from "./eval-support.mjs";

// Pure parts of the utility output eval (E3): the cases and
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
  ];
}
