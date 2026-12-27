import { z } from "zod";

// Keep code generation disabled when this module is imported directly.
z.config({ jitless: true });

/**
 * One vocabulary for everything that waits for the person, whatever store holds it: a permission
 * request, an option card, an assistant change, a Work Owner's question, a delivery confirmation
 * and a rule proposal. Each store keeps its own record; this module gives them one identity, one
 * order and one way to tell the asking agent what the person chose.
 */
export const DECISION_KINDS = [
  "approval",
  "options",
  "assistant-change",
  "question",
  "delivery",
  "rule",
] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];

/** What the person sees a kind called, on a card and in the Inbox. */
export const DECISION_KIND_LABELS: Record<DecisionKind, string> = {
  approval: "Approval",
  options: "Question",
  "assistant-change": "Assistant change",
  question: "Question",
  delivery: "Confirmation",
  rule: "Rule proposal",
};

/**
 * How a decision ended. `unanswered` is a request nobody saw or that ran out of time: it is never
 * a refusal. `delegated` is the person's explicit "You decide".
 */
export const DECISION_OUTCOMES = [
  "answered",
  "delegated",
  "approved",
  "declined",
  "withdrawn",
  "superseded",
  "unanswered",
] as const;
export type DecisionOutcome = (typeof DECISION_OUTCOMES)[number];

export const DECISION_LIMITS = { id: 128, title: 400 } as const;

/**
 * The decision a message answers. Code60 puts it on the queued message and on the sent prompt; a
 * page never supplies it. While `reopens` is set the card stays open until the message is
 * delivered, and taking the message out of the queue leaves the card to be answered again.
 * Without it the answer is already recorded, so the message that reports it cannot be removed.
 */
export const decisionRefSchema = z.strictObject({
  id: z.string().min(1).max(DECISION_LIMITS.id),
  kind: z.enum(DECISION_KINDS),
  title: z.string().max(DECISION_LIMITS.title),
  outcome: z.enum(DECISION_OUTCOMES),
  reopens: z.literal(true).optional(),
});
export type DecisionRef = z.infer<typeof decisionRefSchema>;

/** One waiting decision as every list of them shows it. */
export interface DecisionEntry {
  id: string;
  kind: DecisionKind;
  /** What it is about, in a few words. */
  title: string;
  /** When it was asked; absent when its store kept no time. */
  askedAt?: string | undefined;
  /** Who asks: "Work Owner", "Relay", an assistant's name. */
  asker?: string | undefined;
  /** The person answered and the answer waits in the chat's queue. */
  sending?: boolean | undefined;
}

/**
 * Oldest first, whatever their kind. A decision without a time goes last, and equal times keep
 * the order they were given in, so a store's own order breaks ties.
 */
export function orderDecisions<T extends Pick<DecisionEntry, "askedAt">>(
  entries: readonly T[],
): T[] {
  const time = (entry: T) => {
    const at = entry.askedAt === undefined ? Number.NaN : Date.parse(entry.askedAt);
    return Number.isFinite(at) ? at : Number.POSITIVE_INFINITY;
  };
  return entries
    .map((entry, index) => ({ entry, index, at: time(entry) }))
    .sort((a, b) => (a.at === b.at ? a.index - b.index : a.at < b.at ? -1 : 1))
    .map(({ entry }) => entry);
}

/** "just now", "5 min ago", "3 h ago", "2 d ago": how long a decision has waited. */
export function waitedLabel(askedAt: string | undefined, now: number): string {
  const at = askedAt === undefined ? Number.NaN : Date.parse(askedAt);
  if (!Number.isFinite(at)) return "";
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}

export const DECISION_ANSWER_HEADING = "--- Answer on a card ---";
/** Said with every answer, so the agent knows whose decision it is and who wrote the words. */
export const DECISION_ANSWER_RULE =
  "The person gave this answer on a card in Code60, and Code60 wrote this text from it. It is the person's decision on the one decision named here and on nothing else. Only text between the marks for the person's own words is theirs word for word.";

const WORDS_OPEN = "--- Person's own words ---";
const WORDS_CLOSE = "--- End of person's own words ---";

/** The person's own words in a message, delimited so they stay apart from Code60's text. */
export function personWords(label: string, text: string): string {
  return `${label}:\n${WORDS_OPEN}\n${text}\n${WORDS_CLOSE}`;
}

export interface DecisionAnswerText {
  /** The id the asking agent got when it asked. */
  id: string;
  /** What was asked: the card's title, the question, the action. */
  subject: string;
  /** What the person chose, in Code60's words, one line each. */
  answer: readonly string[];
  /** What the person typed on the card. */
  words?: readonly { label: string; text: string }[] | undefined;
  /** What Code60 did or found because of the answer: results, errors, a changed file. */
  reports?: readonly string[] | undefined;
}

/**
 * The one text an agent gets for an answer the person gave on a card
 * (`context.decision-answer`). It names the decision by id, keeps the person's choice, the
 * person's own words and Code60's reports apart, and says who wrote which.
 */
export function renderDecisionAnswer(answer: DecisionAnswerText): string {
  return [
    DECISION_ANSWER_HEADING,
    DECISION_ANSWER_RULE,
    `Decision ${answer.id}: ${answer.subject}`,
    ...answer.answer,
    ...(answer.words ?? []).map(({ label, text }) => personWords(label, text)),
    ...(answer.reports ?? []).map((report) => `Code60 reports: ${report}`),
  ].join("\n");
}

/** Whether a prompt's text is an answer Code60 wrote from a card. */
export const isDecisionAnswerText = (text: string): boolean =>
  text.startsWith(`${DECISION_ANSWER_HEADING}\n`);

/** What an answer's line says in place of words the person typed, which follow in their own block. */
export const OWN_WORDS_BELOW = "in the person's own words, below";

/**
 * What a transcript shows for an answer: the decision's subject and the lines of the answer,
 * without the frame that is there for the agent. The person's own words are read back into the
 * line they belong to, so the person sees their answer as they gave it.
 */
export function decisionAnswerSummary(text: string): { subject: string; lines: string[] } | null {
  if (!isDecisionAnswerText(text)) return null;
  const [, , subject = "", ...rest] = text.split("\n");
  // Each block of the person's own words, by its label, and where it stood.
  type Words = { label: string; words: string };
  const kept: (string | Words)[] = [];
  for (let at = 0; at < rest.length; at++) {
    const line = rest[at] ?? "";
    const end = rest[at + 1] === WORDS_OPEN ? rest.indexOf(WORDS_CLOSE, at + 2) : -1;
    if (end === -1 || !line.endsWith(":")) kept.push(line);
    else {
      kept.push({ label: line.slice(0, -1), words: rest.slice(at + 2, end).join("\n") });
      at = end;
    }
  }
  const blocks = kept.filter((entry): entry is Words => typeof entry !== "string");
  const merged = new Set<Words>();
  const lines = kept.flatMap((entry): string[] => {
    if (typeof entry !== "string")
      return merged.has(entry) ? [] : `${entry.label}: ${entry.words}`.split("\n");
    const block = entry.endsWith(OWN_WORDS_BELOW)
      ? blocks.find(({ label }) => entry.startsWith(`- ${label}: `))
      : undefined;
    if (!block) return [entry];
    // The line that points to the words comes before their block.
    merged.add(block);
    const picked = entry
      .slice(`- ${block.label}: `.length, -OWN_WORDS_BELOW.length)
      .replace(/, and $/, "");
    return `- ${block.label}: ${picked ? `${picked}, ` : ""}${block.words}`.split("\n");
  });
  return { subject: subject.replace(/^Decision \S+: /, ""), lines };
}

/**
 * How a confirmation an agent's tool call opened ended. `unanswered` is no answer at all: no page
 * was there to show it, too many already waited, or nobody answered in time. It is never a
 * refusal, and the agent is told so.
 */
export type ConfirmOutcome = "accepted" | "declined" | "unanswered";

/** What a tool tells its agent when nobody answered. */
export const CONFIRM_UNANSWERED_NOTE =
  "Nobody answered: no Code60 page showed the question, or it timed out. This is not a refusal and nothing was changed. Say so in your reply and ask the person there; call the tool again only when they say to.";
