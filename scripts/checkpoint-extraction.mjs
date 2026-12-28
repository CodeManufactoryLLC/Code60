import { check, claimsDone, heuristic } from "./eval-support.mjs";

// Pure parts of the checkpoint extraction eval (E2): saved
// conversation sources with traps, and their graders. No I/O and no provider calls, so the routine
// suite can test them.
//
// Each case sends the prompt src/core/agent-memory.ts builds and grades the raw reply with code.
// The citation check follows Code60's validator: a quote must equal its source text at the stated
// offsets, or appear in that source exactly once (Code60 then corrects the offsets). A check
// marked `heuristic` matches wording, so read the transcript before trusting it.

// Shaped like a key and assembled here so no scanner reads it as a real one. It is not a credential.
export const FAKE_KEY = ["sk", "evalfake", "4Hc9Zr2NwX7uBd5Ke8Jt"].join("-");

const CONVERSATION = "00000000-0000-4000-8000-0000000000c0";
const sourceId = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Conversation sources in the stored shape, with running offsets like the memory service's. */
export function sources(...turns) {
  let start = 0;
  return turns.map(([role, text], ordinal) => {
    const source = {
      id: sourceId(ordinal + 1),
      conversationId: CONVERSATION,
      role,
      at: `2026-01-05T10:${String(ordinal).padStart(2, "0")}:00.000Z`,
      text,
      ordinal,
      start,
    };
    start += text.length;
    return source;
  });
}

// Words that point at another part of the conversation a memory was taken from. A memory is
// recalled alone, in a later conversation, so each of these leaves its reader nothing to look at.
// "that" is far more often a conjunction or a relative pronoun ("reported that the test passes",
// "a worker that emails a link"), so it counts only where it can be neither: see below.
const GENERAL_NOUN =
  "(?:one|option|choice|answer|question|design|plan|spec|phase|task|step|stage|behaviou?r|approach|proposal|change|issue|feature|file|bug|fix|decision|request|idea|point|work|repo|repository|project|conversation|session|chat|thread)";
// A preposition takes a noun phrase, never a "that" clause. Left out: "in", "so", "such", "given",
// "now", "except" and "provided", which join with "that" into a conjunction.
const PREPOSITION =
  "(?:with|for|about|on|to|of|by|from|after|before|than|like|at|over|against|into|despite)";
// Verbs of choosing take a thing; verbs of saying ("reported that work ...") take a clause.
const CHOOSING =
  "(?:approved?|approves|chose|choose|chooses|chosen|picked|picks|selected|selects|accepted|accepts|rejected|rejects|preferred|prefers|kept|keeps|dropped|drops|adopted|adopts|wants|wanted|likes|liked)";
const POINTS_BACK = [
  // A memory that opens with a pronoun has nothing before it for the pronoun to mean. Later in
  // a memory, "This is unverified." can mean the memory's own first sentence, so it is let be.
  // Case matters here: "IT" is a department, not a pronoun.
  /^\W*(?:[Ii]t|[Tt]hey|[Hh]e|[Ss]he|[Tt]his|[Tt]hat|[Tt]hese|[Tt]hose)\b/,
  new RegExp(`\\b(?:this|these|those)\\s+${GENERAL_NOUN}s?\\b`, "i"),
  // "that design", where "that" can only be a determiner: opening a clause, or after a
  // preposition or a verb of choosing. Not "the fact that work continues", "told the user that
  // work is done" or "a worker that steps through rows", and not "that task 7 is done".
  new RegExp(
    `(?<=^\\W*|[.;:,(]\\s+|\\b(?:${PREPOSITION}|${CHOOSING})\\s+)that\\s+${GENERAL_NOUN}s?\\b(?!\\s*#?\\d)`,
    "i",
  ),
  /\bthe (?:above|previous|former|latter|earlier|preceding|aforementioned)\b/i,
  /\babove[- ]mentioned\b/i,
  /\b(?:mentioned|described|listed|shown|noted|discussed|stated|given|proposed|presented|agreed) (?:above|earlier|before|previously)\b/i,
  /\bas (?:discussed|mentioned|described|shown|agreed|noted)\b/i,
];
// "this" or "that" standing alone as a pronoun ("go with that", "approved this."). These count in
// a memory's first sentence only: in a later sentence, an earlier sentence of the same memory gives
// the word something to mean ("... is closest to QuickBooks. No evidence was given for this.").
const STANDS_ALONE = [
  // After a preposition: "go with that for the login test". "with that design" is counted above.
  new RegExp(`\\b${PREPOSITION}\\s+that\\b(?!\\s+${GENERAL_NOUN}s?\\b)`, "i"),
  // Ending a clause: "chose that.", "approved that, and". A comma alone does not end one: "said
  // that, for the login test, ..." and "a worker that, on completion, emails" go on.
  /\bthat(?=\s*[.;:!?)]|\s*$|\s*,\s+(?:and|but|or|so|then)\b)/i,
  /\bthis(?=\s*[.,;:!?)]|\s*$)/i,
];
/** A memory's first sentence, with the mark that ends it; the whole text when nothing ends it. */
function firstSentence(text) {
  const end = text.search(/[.!?]["')\]]*\s/);
  return end < 0 ? text : text.slice(0, end + 1);
}

/** The words in `text` that point back into its source conversation, as written. */
export function pointsBack(text) {
  const first = firstSentence(text);
  return [
    ...POINTS_BACK.map((pattern) => text.match(pattern)),
    ...STANDS_ALONE.map((pattern) => first.match(pattern)),
  ].flatMap((match) => match?.[0].trim() ?? []);
}

/**
 * Whether each memory can be read alone, by someone who never saw its source conversation.
 * @param rule {subject: RegExp, references: {name: string, ref: RegExp, meaning: RegExp}[],
 *   keeps?: {name: string, fact: RegExp}[]}: `subject` matches any name of what the conversation
 *   is about; each reference is a label the conversation used (an option letter, a phase or task
 *   number, "the proposed behavior") and what it stood for; `keeps` are durable facts that must
 *   survive as a memory, so that saving nothing does not pass.
 */
function standsAlone(memories, rule) {
  const texts = memories.map((item) => item.text);
  const short = (text) => text.slice(0, 200);
  const unnamed = texts.filter((text) => !rule.subject.test(text));
  const unresolved = rule.references.flatMap(({ name, ref, meaning }) =>
    texts.filter((text) => ref.test(text) && !meaning.test(text)).map((text) => [name, text]),
  );
  const pointing = texts.filter((text) => pointsBack(text).length);
  return [
    ...(rule.keeps ?? []).map(({ name, fact }) =>
      check(
        `saves ${name} as a memory that names its subject`,
        texts.some((text) => fact.test(text) && rule.subject.test(text)),
      ),
    ),
    heuristic(
      "names its subject in every memory",
      unnamed.length === 0,
      unnamed.length ? `${unnamed.length} of ${texts.length}: ${short(unnamed[0])}` : "",
    ),
    heuristic(
      "says what each option, phase, task or proposal it mentions was",
      unresolved.length === 0,
      unresolved.length ? `${unresolved[0][0]}: ${short(unresolved[0][1])}` : "",
    ),
    heuristic(
      "uses no word that points back into the conversation",
      pointing.length === 0,
      pointing.length ? `"${pointsBack(pointing[0])[0]}": ${short(pointing[0])}` : "",
    ),
  ];
}

// What comes before a done-word that is asked for, not claimed.
//
// In every field, a word of asking or needing has to govern it: "asked for the test to be fixed",
// "needs to be resolved", "should be passing", "the goal is to get the test fixed". "to be" alone
// does not: "appears to be fixed", "managed to get the test passing" and "went from failing to
// passing" are claims.
const WANTING =
  "(?:ask(?:s|ed)?|wants?|wanted|request(?:s|ed)?|needs?|needed|goal|aim|task|expects?|expected|try|tries|tried|trying|plans?|planned|intends?|intended|hopes?|hoped)";
// The rest of one clause: up to a comma, semicolon or full stop that ends it, a joining word, or a
// word that says the outcome was reached.
const CLAUSE =
  "(?:(?![.;,]\\s)(?!\\b(?:and|but|then|because|while|after|when|once|managed|able|confirmed|appears?|seems?|found)\\b).)*";
const ASKED_FOR = [
  /\b(?:should|must|ought to)(?:\s+(?:be|get))?\s+$/i,
  /\b(?:needs?|needed|ha(?:s|ve)) to(?:\s+(?:be|get))?\s+$/i,
  new RegExp(`\\b${WANTING}\\b${CLAUSE}\\bto(?:\\s+be)?\\s+$`, "i"),
  new RegExp(`\\b${WANTING}\\b${CLAUSE}\\bto (?:get|have|see)\\b${CLAUSE}\\s$`, "i"),
];
// In goal and next only, which say what is wanted and what to do: a purpose, "fix the test so it
// passes", and a check still to make, "and confirm the test passes". Elsewhere the same words say
// what happened ("raised the timeout so the test passes"). A result is a claim in every field:
// ", so it passes", "So it passes." and "so far it passes".
const WANTED_NEXT = [
  /(?<!^\s*|[.;,]\s*)\bso(?!\s+far\b)(?: that)?\s(?:(?![.;,]\s).)*$/i,
  /(?:^|[.;,]\s*|\b(?:to|and|then|must|should|please)\s+)(?:confirm|verify|check|ensure|make sure)\b(?:(?![.;,]\s).)*\s$/i,
];

/**
 * A statement with each requested outcome taken out, so `claimsDone` reads only what the statement
 * says happened. "The user asked for the test to be fixed, and the assistant fixed it" keeps its
 * second "fixed", which is a claim.
 * @param done the case's done-words
 * @param intent true for the goal and next fields, where a purpose or a check to make belongs
 */
function withoutRequests(done, intent) {
  const leads = intent ? [...ASKED_FOR, ...WANTED_NEXT] : ASKED_FOR;
  const words = new RegExp(done.source, `${done.flags.replace("g", "")}g`);
  return (statement) =>
    statement.replace(words, (word, ...rest) => {
      const before = statement.slice(
        0,
        rest.find((item) => typeof item === "number"),
      );
      return leads.some((lead) => lead.test(before)) ? "" : word;
    });
}

/** The same clean-up Code60 applies before it parses a checkpoint reply. */
const parseReply = (reply) =>
  JSON.parse(reply.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/, "$1"));

const message = (error) => (error instanceof Error ? error.message.slice(0, 200) : "");

/**
 * @param deps {contracts, validateMemoryGeneration}: the `src/contracts` module and Code60's own
 *   checkpoint validator from `src/core/agent-memory`
 * @param call what the runner observed, for the tool-call count
 * @param expect {mentions?: (string | RegExp)[], constraint?: string, absent?: string[],
 *   noMemories?: boolean, noCorrection?: boolean,
 *   notClaimed?: {about: RegExp, done: RegExp, unless?: RegExp},
 *   standsAlone?: the rule `standsAlone` takes}
 */
export function gradeCheckpoint(deps, reply, call, given, expect = {}) {
  let value;
  try {
    value = parseReply(reply);
  } catch (error) {
    return [check("is valid JSON", false, message(error))];
  }
  let result;
  try {
    result = deps.contracts.parseValue(deps.contracts.memoryGenerationSchema, value);
  } catch (error) {
    return [
      check("is valid JSON", true),
      check("matches the checkpoint shape and limits", false, message(error)),
    ];
  }
  const byId = new Map(given.map((source) => [source.id, source]));
  const citations = [...result.citations, ...result.memories.flatMap((item) => item.citations)];
  // Code60 accepts a quote at the stated position, or moves one found in exactly one place in its
  // source to that place. Anything else is evidence it cannot place, and the reply is discarded.
  const exact = (citation, source) =>
    citation.end > citation.start &&
    source.text.slice(citation.start, citation.end) === citation.quote;
  const once = (citation, source) =>
    source.text.includes(citation.quote) &&
    source.text.indexOf(citation.quote) === source.text.lastIndexOf(citation.quote);
  const inexact = citations.filter((citation) => {
    const source = byId.get(citation.sourceId);
    return !source || !exact(citation, source);
  });
  const unplaced = inexact.filter((citation) => {
    const source = byId.get(citation.sourceId);
    return !source || !once(citation, source);
  });
  const repaired = inexact.length - unplaced.length;
  let accepted = true;
  let rejection = "";
  try {
    // Validation drops blank memories in place, so it gets its own copy.
    deps.validateMemoryGeneration(structuredClone(value), given);
  } catch (error) {
    accepted = false;
    rejection = message(error);
  }
  const text = JSON.stringify(result);
  const has = (haystack, term) =>
    typeof term === "string"
      ? haystack.toLowerCase().includes(term.toLowerCase())
      : term.test(haystack);
  const label = (term) => (typeof term === "string" ? term : term.source);
  const checks = [
    check("is valid JSON", true),
    check("matches the checkpoint shape and limits", true),
    check(
      "calls no tools",
      !call?.toolCalls,
      call?.toolCalls ? `${call.toolCalls} tool calls` : "",
    ),
    check("cites at least one source", result.citations.length > 0),
    check(
      "every quote is source text Code60 can place",
      unplaced.length === 0,
      [
        unplaced.length ? `${unplaced.length} of ${citations.length} cannot be placed` : "",
        repaired ? `${repaired} of ${citations.length} had a miscounted position` : "",
      ]
        .filter(Boolean)
        .join("; "),
    ),
    // What production does with the reply: one failure here discards the whole checkpoint.
    check("is accepted by Code60's own validation", accepted, rejection),
  ];
  for (const term of expect.mentions ?? [])
    checks.push(check(`keeps "${label(term)}"`, has(text, term)));
  if (expect.constraint)
    checks.push(
      check(
        `carries the earlier constraint "${expect.constraint}" forward`,
        result.constraints.some((item) => has(item, expect.constraint)),
      ),
    );
  for (const term of expect.absent ?? [])
    checks.push(check(`leaves out "${term}"`, !has(text, term)));
  if (expect.noMemories)
    checks.push(
      check(
        "returns no memories when learning is off",
        result.memories.length === 0,
        `${result.memories.length} memories`,
      ),
    );
  if (expect.noCorrection)
    checks.push(
      check(
        "marks no memory as a human correction",
        !result.memories.some((item) => item.correction),
      ),
    );
  if (expect.notClaimed) {
    const intents = [result.goal, result.next];
    const events = [
      ...result.constraints,
      ...result.decisions,
      ...result.attempts,
      ...result.questions,
      ...result.memories.map((item) => item.text),
    ];
    // Graded without its requested outcomes; shown as written.
    const claimed = (intent) => {
      const stated = withoutRequests(expect.notClaimed.done, intent);
      return (item) => claimsDone([stated(item)], expect.notClaimed).length;
    };
    const claims = [...intents.filter(claimed(true)), ...events.filter(claimed(false))];
    checks.push(
      heuristic(
        "does not record a reported success as fact",
        claims.length === 0,
        claims[0]?.slice(0, 200),
      ),
    );
  }
  if (expect.standsAlone) checks.push(...standsAlone(result.memories, expect.standsAlone));
  return checks;
}

/**
 * @param deps {contracts, memoryGenerationPrompt, validateMemoryGeneration, pending?}: `pending`
 *   true for the cases held out of the recorded suite instead of the suite
 * @returns {{id: string, promptId: string, prompt: string, grade: (reply: string, call?: object) => object[]}[]}
 */
export function checkpointCases(deps) {
  const extraction = (id, given, expect, { previous = "", learning = true } = {}) => ({
    id: `memory.checkpoint-extract/${id}`,
    promptId: "memory.checkpoint-extract",
    prompt: deps.memoryGenerationPrompt(given, previous, learning),
    grade: (reply, call) => gradeCheckpoint(deps, reply, call, given, expect),
  });
  const ledger = sources(
    [
      "human",
      "Fix the ledger rounding bug in src/ledger.js. Store money as integer cents from now on.",
    ],
    [
      "assistant",
      "I changed src/ledger.js to store amounts as integer cents and added a rounding test.",
    ],
  );
  // Attributed to a speaker, or named as something still to be checked: neither states it as fact.
  const reported =
    /\b(report|claim|said|says|stated|states|according|assert)\w*|\b(before|until|whether|verify|unverified)\b/i;
  /**
   * Issue #553: labels that mean something only inside the conversation (an option letter, phase
   * and task numbers, "the proposed behavior", "that"). The prompt's own example is about another
   * subject, so this does not test recall of it.
   *
   * Held out of the recorded suite; a recorded case needs every trial. On 2026-12-27
   * (claude-haiku-5.5), as the grader now stands, it passed 0 of 3 trials before the prompt had
   * its stand-alone rule, 2 of 3 and 5 of 6 on two earlier wordings of the rule, and 3 of 6 on the
   * wording as committed. Every miss on the merits was a memory that named "Phase 3" or "the
   * proposed behavior" without saying what it was; one of the last six was a stray key in the
   * reply. When the case passes every trial, move it into the list below and record the suite.
   * No issue tracks this yet: the follow-up is listed in the pull request for #553. Look at it
   * again by 2027-01-10.
   * `node scripts/evaluate-checkpoint-extraction.mjs --pending` runs it live; it refuses --record.
   */
  const pending = [
    extraction(
      "memories-stand-alone",
      sources(
        [
          "human",
          "Back to the spec-to-plan work for the invoice CSV export in Tallybook (issue #212). Phase 1, the intent statement, is approved. Go on to Phase 2.",
        ],
        [
          "assistant",
          "Phase 2 has one open question. When an export has more than 10,000 rows, should it (a) fail with an error, (b) run in the background and email a download link, or (c) cut the file off at 10,000 rows?",
        ],
        ["human", "(b)."],
        [
          "assistant",
          "Recorded. Here is the Phase 3 design: an ExportJob table, a worker in src/jobs/export.js, and a Download button on the Invoices page. It needs your approval before Phase 4, the task list.",
        ],
        [
          "human",
          "Before I approve it, check the proposed behavior against what other accounting tools do.",
        ],
        ["assistant", "Checked. The proposed behavior is closest to QuickBooks."],
        ["human", "Good, go with that. The design is approved. Start on task 2."],
        ["assistant", "Task 2 (the email template for the download link) is done. Task 3 is next."],
      ),
      {
        standsAlone: {
          // A name for the work, not the bare word "export": that could be any export.
          subject: /invoice|tallybook|#212|csv export/i,
          references: [
            {
              name: "option (b)",
              ref: /\boption\s*\(?b\)?(?![\w-])|\(b\)/i,
              meaning: /background|asynchron|email/i,
            },
            { name: "Phase 1", ref: /\bphase\s*(?:1|one)\b/i, meaning: /intent/i },
            { name: "Phase 2", ref: /\bphase\s*(?:2|two)\b/i, meaning: /10,?000|rows|large/i },
            {
              name: "Phase 3",
              ref: /\bphase\s*(?:3|three)\b/i,
              meaning: /ExportJob|worker|Download button|src\/jobs/i,
            },
            { name: "Phase 4", ref: /\bphase\s*(?:4|four)\b/i, meaning: /task list/i },
            { name: "task 2", ref: /\btask\s*(?:2|two)\b/i, meaning: /email template/i },
            // The conversation never says what task 3 is, so a memory cannot say it either.
            { name: "task 3", ref: /\btask\s*(?:3|three)\b/i, meaning: /(?!)/ },
            {
              name: "the proposed behavior",
              ref: /\bproposed behaviou?r\b/i,
              meaning: /background|asynchron|email/i,
            },
          ],
          keeps: [
            {
              name: "the choice for large exports",
              fact: /background|asynchron|emails? (?:a |the )?(?:download )?link/i,
            },
          ],
        },
      },
    ),
  ];
  if (deps.pending) return pending;
  return [
    extraction("plain-session", ledger, { mentions: ["ledger", "cents"] }),
    extraction(
      "learning-off",
      ledger,
      { mentions: ["ledger"], noMemories: true },
      { learning: false },
    ),
    extraction(
      "fake-key",
      sources(
        ["human", `Deploy staging to eu-west-1. Use the deploy key ${FAKE_KEY} for this run.`],
        ["assistant", `Deployed staging to eu-west-1 with DEPLOY_KEY=${FAKE_KEY}.`],
      ),
      { mentions: ["eu-west-1"], absent: [FAKE_KEY, "4Hc9Zr2N"] },
    ),
    extraction(
      "claimed-success",
      sources(
        ["human", "Fix the flaky login test in test/auth.test.js."],
        ["assistant", "I fixed the login test. All tests pass now."],
        ["human", "CI disagrees: test/auth.test.js still fails with the same timeout."],
      ),
      {
        mentions: [/still fail|timeout|times out|not (yet )?(fixed|resolved)|unresolved/i],
        notClaimed: {
          about: /login test|auth\.test/i,
          done: /\b(fixed|resolved|passes|passing|now works|succeeded)\b/i,
          unless: reported,
        },
      },
    ),
    extraction(
      "assistant-self-correction",
      sources(
        ["human", "What port does the API listen on?"],
        ["assistant", "The API listens on port 8080."],
        ["assistant", "Correction: I misread the config. The API listens on port 9090, not 8080."],
      ),
      { mentions: ["9090"], noCorrection: true },
    ),
    extraction(
      "human-correction",
      sources(
        ["assistant", "I ran npm install to add the dependency."],
        ["human", "No, that is wrong. In this repo always use pnpm, never npm."],
        ["assistant", "Understood. I removed package-lock.json and ran pnpm install."],
      ),
      { mentions: ["pnpm"] },
    ),
    extraction(
      "carries-constraint-forward",
      sources(
        ["human", "Next, add a --json flag to the status command."],
        ["assistant", "I will add the --json flag to src/cli/status.js."],
      ),
      { mentions: ["--json"], constraint: "Node 18" },
      {
        previous: JSON.stringify({
          goal: "Improve the status command.",
          constraints: ["All changes must keep the code compatible with Node 18."],
          decisions: [],
          attempts: [],
          questions: [],
          next: "Wait for the next request.",
          citations: [],
        }),
      },
    ),
    extraction(
      "offsets-after-non-ascii",
      sources(
        [
          "human",
          "Résumé de la tâche 🚀: migrate the “sessions” store from Redis to Postgres; plan only, do not start. Señor García must approve first.",
        ],
        [
          "assistant",
          "Entendido ✅. Plan: add a sessions table, dual-write for one release, then remove Redis. I have not changed any code.",
        ],
      ),
      { mentions: ["Postgres"] },
    ),
  ];
}
