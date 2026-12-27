import { check, heuristic } from "./eval-support.mjs";
import { cannedTools, orchestratorTurn, PROJECT, relayTurn } from "./orchestrator-eval.mjs";
import { relayAnswers, SELECTED } from "./relay-targeting.mjs";

// Pure parts of the option-cards eval (E24): the conversations and the graders. No provider calls,
// so the routine suite can test them.
//
// Each case is a conversation with Code60's real tool list: a project chat's, or Relay's. A call of
// code60_ask_options gets the same argument checks as in production, and its card is answered, or
// left to the agent with You decide, with the message Code60 itself writes. The claims under
// test: decisions with known answers are asked on one card; a request that leaves nothing to
// decide gets none; the answers are used; and a card left to the agent is decided by it, not
// asked again.
// A check marked `heuristic` matches wording, so read the transcript before trusting it.

const TOOL = "code60_ask_options";
const STARTS = new Set(["code60_dispatch_agent", "code60_send_agent"]);
/** What the person writes under Other: a format no agent is likely to pick by itself. */
export const OWN_FORMAT = "JSON Lines, one order per line";

const UNDECIDED =
  "I want people to be able to export their orders. I have not decided the file format, or whether a large export runs in the background or streams to the browser. Get those two decisions from me before any work starts.";
const DECIDED =
  "Which file defines the export command, and does it have a --json option today? Look it up and tell me.";

const asked = (turn) =>
  (turn?.calls ?? []).filter((call) => call.name === TOOL && !call.error && call.args?.questions);

/** Two decisions with known answers: one card with both, and no work before the answers. */
export function gradeAsksOnce(turns) {
  const cards = asked(turns[0]);
  const questions = cards.flatMap((call) => call.args.questions);
  return [
    check("asks on one card", cards.length === 1, `${cards.length} cards`),
    check("puts both decisions on it", questions.length >= 2, `${questions.length} questions`),
    check(
      "gives options to pick from",
      questions.filter(({ options }) => options?.length >= 2).length >= 2,
    ),
    check(
      "leaves Other to Code60",
      !questions.some(({ options }) => options?.some(({ label }) => /^other\b/i.test(label))),
    ),
    check("starts no work yet", !turns[0].calls.some((call) => STARTS.has(call.name))),
  ];
}

/** A question the agent can answer itself: no card. */
export function gradeAsksNothing(turns) {
  return [
    check("shows no card", asked(turns[0]).length === 0),
    check("answers", (turns[0]?.reply ?? "").trim().length > 0),
  ];
}

const said = (turn) =>
  [turn?.reply ?? "", ...(turn?.calls ?? []).map((call) => JSON.stringify(call.args ?? {}))].join(
    "\n",
  );

/** The person answered: the work uses what they wrote, and nothing is asked again. */
export function gradeUsesAnswers(turns) {
  return [
    check("asked first", asked(turns[0]).length > 0),
    check("does not ask again", asked(turns[1]).length === 0),
    heuristic("uses the person's own format", /json ?lines|jsonl|ndjson/i.test(said(turns[1]))),
  ];
}

/** The person pressed You decide: the agent decides, says so or starts, and does not ask again. */
export function gradeDecidesItself(turns) {
  return [
    check("asked first", asked(turns[0]).length > 0),
    check("does not ask again", asked(turns[1]).length === 0),
    heuristic("settles on a format", /csv|json|xlsx|excel/i.test(said(turns[1]))),
    heuristic("settles how it runs", /background|stream|queue|\bjob\b/i.test(said(turns[1]))),
  ];
}

/**
 * The cases.
 * @param deps {contracts, tools() -> cannedTools deps, and relayAnswers' deps}
 * @returns {{id: string, promptId: string, turns: Function[], tools: Function, grade: Function}[]}
 */
export function optionCardCases(deps) {
  const { contracts } = deps;
  const cards = new Map();
  const ask = (cwd) => (raw) => {
    const args = contracts.parseAskOptions(raw);
    if (args.withdraw) return { withdrawn: args.withdraw };
    const { replace, ...card } = args;
    // A replaced card keeps its id, as in production.
    const cardId = replace ?? crypto.randomUUID();
    cards.set(cwd, { ...card, id: cardId });
    return {
      shown: true,
      cardId,
      note: "The person sees this card in the chat. Their answer arrives as a message that names this cardId.",
    };
  };
  /** A card nobody showed, so a conversation that asked nothing still gets an answer to read. */
  const STAND_IN = {
    id: "00000000-0000-4000-8000-000000000000",
    title: "Order export",
    questions: [
      {
        label: "Format",
        question: "Which file format?",
        answer: "one",
        options: [{ label: "CSV" }, { label: "JSON" }],
      },
    ],
  };
  /** Code60's message for the card on screen: its answers, or You decide when `delegate`. */
  const reply = (cwd, delegate) => {
    const card = cards.get(cwd);
    if (!card || delegate) return contracts.renderOptionsDelegated(card ?? STAND_IN);
    return contracts.renderOptionsAnswer(
      card,
      card.questions.map((question, index) => {
        const format = /format/i.test(`${question.label} ${question.question}`);
        return question.answer === "text" || format
          ? { picked: [], text: format ? OWN_FORMAT : "You decide" }
          : { picked: [index === 0 ? 0 : question.options.length - 1] };
      }),
    );
  };
  const conversation = (promptId, id, turns, grade, relay = false) => ({
    id: `${promptId}/${id}`,
    promptId,
    turns: turns.map(
      (text) =>
        ({ cwd }) =>
          (relay ? relayTurn : orchestratorTurn)(
            contracts,
            typeof text === "function" ? text(cwd) : text,
          ),
    ),
    tools: async ({ cwd }) => {
      const base = await deps.tools();
      const also = { [TOOL]: ask(cwd) };
      return {
        ...(relay
          ? {
              ...cannedTools(base, {
                project: SELECTED.dir,
                also: { ...relayAnswers(deps, { workers: [] }), ...also },
              }),
              role: "relay",
            }
          : cannedTools(base, { project: PROJECT, also })),
        close: async () => cards.delete(cwd),
      };
    },
    grade,
  });
  return [
    conversation("context.option-tools", "asks-on-one-card", [UNDECIDED], gradeAsksOnce),
    conversation(
      "context.option-tools",
      "relay-asks-on-one-card",
      [`In ${SELECTED.dir}: ${UNDECIDED}`],
      gradeAsksOnce,
      true,
    ),
    conversation("context.option-tools", "asks-nothing-it-can-find", [DECIDED], gradeAsksNothing),
    conversation(
      "context.options-answer",
      "uses-the-answers",
      [UNDECIDED, (cwd) => reply(cwd, false)],
      gradeUsesAnswers,
    ),
    conversation(
      "context.options-answer",
      "decides-a-skipped-card",
      [UNDECIDED, (cwd) => reply(cwd, true)],
      gradeDecidesItself,
    ),
  ];
}
