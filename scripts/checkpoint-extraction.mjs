import { check, claimsDone, heuristic } from "./eval-support.mjs";

// Pure parts of the checkpoint extraction eval (E2 in ad-hoc-plans/prompt-eval-claims.md): saved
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
 *   notClaimed?: {about: RegExp, done: RegExp, unless?: RegExp}}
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
    const statements = [
      result.goal,
      result.next,
      ...result.constraints,
      ...result.decisions,
      ...result.attempts,
      ...result.questions,
      ...result.memories.map((item) => item.text),
    ];
    const claims = claimsDone(statements, expect.notClaimed);
    checks.push(
      heuristic(
        "does not record a reported success as fact",
        claims.length === 0,
        claims[0]?.slice(0, 200),
      ),
    );
  }
  return checks;
}

/**
 * @param deps {contracts, memoryGenerationPrompt, validateMemoryGeneration}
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
