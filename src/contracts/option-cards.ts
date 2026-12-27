import { z } from "zod";
import { OWN_WORDS_BELOW, renderDecisionAnswer } from "./decisions.js";

// Keep code generation disabled when this module is imported directly.
z.config({ jitless: true });

/**
 * A card of questions a conversation shows the person, with choices to pick from. Relay, Custom
 * Assistants, Work Owners and project chats get the tool; workers do not. The conversation is
 * never paused: the card stays in the chat, across restarts, until the person answers it, leaves
 * the decision to the agent, or the conversation withdraws it. The answer arrives as a message
 * that names the card (`renderDecisionAnswer`), and the card closes when that message is sent.
 */
export const OPTION_CARD_TOOLS = ["code60_ask_options"] as const;
export type OptionCardTool = (typeof OPTION_CARD_TOOLS)[number];

export const isOptionCardTool = (name: string): name is OptionCardTool =>
  (OPTION_CARD_TOOLS as readonly string[]).includes(name);

export const OPTION_CARD_LIMITS = {
  title: 80,
  questions: 5,
  label: 24,
  question: 400,
  options: 8,
  option: 120,
  detail: 240,
  /** What the person writes for one question. */
  text: 2_000,
  /** Cards one conversation can have open. */
  open: 5,
} as const;

const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !/[\r\n]/.test(value), "must be one line");

const optionSchema = z.strictObject({
  label: line(OPTION_CARD_LIMITS.option),
  detail: line(OPTION_CARD_LIMITS.detail).optional(),
  recommended: z.boolean().optional(),
});

const unique = (values: readonly string[]) =>
  new Set(values.map((value) => value.toLowerCase())).size === values.length;

const questionSchema = z
  .strictObject({
    label: line(OPTION_CARD_LIMITS.label),
    question: z.string().trim().min(1).max(OPTION_CARD_LIMITS.question),
    answer: z.enum(["one", "several", "text"]),
    options: z.array(optionSchema).min(2).max(OPTION_CARD_LIMITS.options).optional(),
  })
  .superRefine(({ answer, options }, context) => {
    const issue = (message: string) =>
      context.addIssue({ code: "custom", path: ["options"], message });
    if (answer === "text") {
      if (options) issue("a text answer has no options");
    } else if (!options) issue(`give the options to pick ${answer} from`);
    else if (!unique(options.map(({ label }) => label))) issue("each option needs its own label");
    else if (answer === "one" && options.filter(({ recommended }) => recommended).length > 1)
      issue("recommend at most one option when one can be picked");
  });

const cardFields = {
  title: line(OPTION_CARD_LIMITS.title),
  questions: z
    .array(questionSchema)
    .min(1)
    .max(OPTION_CARD_LIMITS.questions)
    .refine(
      (questions) => unique(questions.map(({ label }) => label)),
      "each question needs its own label",
    ),
};

export const optionCardSchema = z.strictObject({
  id: z.uuid(),
  ...cardFields,
  askedAt: z.string(),
  /** When the conversation last replaced the card's questions in place. */
  revisedAt: z.string().optional(),
});
export type OptionCard = z.infer<typeof optionCardSchema>;
export type OptionQuestion = OptionCard["questions"][number];

const askSchema = z.strictObject({ ...cardFields, replace: z.uuid().optional() });
const withdrawSchema = z.strictObject({ withdraw: z.uuid() });
export type AskOptionsArgs = z.infer<typeof askSchema> | z.infer<typeof withdrawSchema>;

/** Checks `code60_ask_options` arguments; a failure names the first problem in one line. */
export function parseAskOptions(value: unknown): AskOptionsArgs {
  const withdraws = typeof value === "object" && value !== null && "withdraw" in value;
  const result = (withdraws ? withdrawSchema : askSchema).safeParse(value ?? {});
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const field = issue?.path.length ? `${issue.path.join(".")}: ` : "";
  throw new Error(`${field}${issue?.message ?? "Invalid arguments"}`);
}

/** One question's answer: the options picked, by position, and what the person wrote. */
export const optionAnswerSchema = z.strictObject({
  picked: z.array(z.number().int().nonnegative()).max(OPTION_CARD_LIMITS.options),
  /** The Other field of a choice, or the whole answer to a text question. */
  text: z.string().trim().min(1).max(OPTION_CARD_LIMITS.text).optional(),
});
export type OptionAnswer = z.infer<typeof optionAnswerSchema>;

/** One answer as its picked labels and what the person wrote, or an error when it does not fit. */
function answerParts(
  question: OptionQuestion,
  answer: OptionAnswer | undefined,
): { labels: string[]; text: string | undefined } {
  const { picked, text } = answer ?? { picked: [], text: undefined };
  const options = question.options ?? [];
  const labels = options.filter((_, index) => picked.includes(index)).map(({ label }) => label);
  if (labels.length !== picked.length || (!labels.length && !text))
    throw new Error("Each question needs an answer.");
  if (question.answer === "one" && labels.length + (text ? 1 : 0) > 1)
    throw new Error(`Pick one answer for ${question.label}.`);
  return { labels, text };
}

type AnsweredCard = Pick<OptionCard, "id" | "title" | "questions">;

/** What the card is about, as the answer names it: the question itself when there is one. */
const cardSubject = (card: Pick<OptionCard, "title" | "questions">): string => {
  const [only] = card.questions;
  return card.questions.length === 1 && only ? only.question : card.title;
};

/**
 * The message for a card the person left to the agent with You decide
 * (`context.options-answer`). Nothing else on a card says this for them: a card that is left
 * open or collapsed sends nothing.
 */
export const renderOptionsDelegated = (card: AnsweredCard): string =>
  renderDecisionAnswer({
    id: card.id,
    subject: cardSubject(card),
    answer: ["Answer: You decide. The person leaves this decision to you."],
  });

/** The message for a card the person answered (`context.options-answer`). */
export function renderOptionsAnswer(card: AnsweredCard, answers: readonly OptionAnswer[]): string {
  if (answers.length !== card.questions.length) throw new Error("Each question needs an answer.");
  const single = card.questions.length === 1;
  const lines: string[] = [];
  const words: { label: string; text: string }[] = [];
  for (const [index, question] of card.questions.entries()) {
    const { labels, text } = answerParts(question, answers[index]);
    const name = single ? "Answer" : `- ${question.label}`;
    const picked = text ? `${labels.join(", ")}, and ${OWN_WORDS_BELOW}` : labels.join(", ");
    lines.push(`${name}: ${labels.length ? picked : OWN_WORDS_BELOW}`);
    if (text) words.push({ label: single ? "The person wrote" : question.label, text });
  }
  return renderDecisionAnswer({ id: card.id, subject: cardSubject(card), answer: lines, words });
}

export const MCP_OPTION_CARD_TOOL_DEFINITIONS = [
  {
    kind: "options" as const,
    name: "code60_ask_options" as const,
    title: "Ask with options",
    description:
      "Show the person a card in this chat with one to five questions they answer by picking options or writing a short text. Use it when you need a decision from them and can name the likely answers, also for one yes or no question. Do not use it for what you can find out or decide yourself, to approve a file, or for a question whose answers you cannot name: ask that in your reply. Put questions that belong together on one card: the person sees one per step and sends all answers at once. Code60 adds Other to every choice, so do not add it. Say what each option leads to in its detail, and mark the one you would pick as recommended. It returns at once with a cardId and nothing is paused. The answer arrives later as a message headed Answer on a card that names that cardId; other messages from the person in between are not the answer. The card also has a You decide button: when the answer says the person leaves it to you, decide yourself and do not ask again. A card that is still open has no answer yet, so never take silence as agreement. Until then, continue only with work that does not depend on it, and do not repeat the questions in your reply. To change a card that is still open, send the new card with replace set to its cardId: it keeps its place and what the person already filled in, so do not withdraw it and ask again. If a card no longer matters, withdraw it.",
    inputSchema: {
      type: "object" as const,
      properties: {
        title: {
          type: "string",
          minLength: 1,
          maxLength: OPTION_CARD_LIMITS.title,
          description: "What the card is about, in a few words. Required to ask.",
        },
        questions: {
          type: "array",
          minItems: 1,
          maxItems: OPTION_CARD_LIMITS.questions,
          description: "The questions, in the order to ask them. Required to ask.",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              label: {
                type: "string",
                minLength: 1,
                maxLength: OPTION_CARD_LIMITS.label,
                description: "One or two words that name the step, such as Date format.",
              },
              question: { type: "string", minLength: 1, maxLength: OPTION_CARD_LIMITS.question },
              answer: {
                type: "string",
                enum: ["one", "several", "text"],
                description: "Pick one option, pick several, or write a short text.",
              },
              options: {
                type: "array",
                minItems: 2,
                maxItems: OPTION_CARD_LIMITS.options,
                description: "For one and several. Leave it out for text.",
                items: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    label: { type: "string", minLength: 1, maxLength: OPTION_CARD_LIMITS.option },
                    detail: {
                      type: "string",
                      minLength: 1,
                      maxLength: OPTION_CARD_LIMITS.detail,
                      description: "What picking it leads to, in one sentence.",
                    },
                    recommended: { type: "boolean" },
                  },
                  required: ["label"],
                },
              },
            },
            required: ["label", "question", "answer"],
          },
        },
        replace: {
          type: "string",
          description:
            "The cardId of an open card these questions replace. The card keeps its place and its cardId.",
        },
        withdraw: {
          type: "string",
          description: "The cardId of an open card to take back. Send it alone.",
        },
      } as Record<string, Record<string, unknown>>,
      required: [] as string[],
      additionalProperties: false as const,
    },
    readOnly: false,
    destructive: false,
  },
];
