import { z } from "zod";
import { parseValue } from "../contracts/index.js";

/** Bounds for one request to the bundled decision model. The model reads at most 512 tokens. */
export const DECISION_LIMITS = {
  state: 20_000,
  instructions: 1_000,
  questions: 8,
  options: 20,
  label: 80,
  description: 300,
} as const;

const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.trim().length > 0);
const base = { id: text(DECISION_LIMITS.label), instructions: text(DECISION_LIMITS.instructions) };
const unique = (values: readonly string[]) => new Set(values).size === values.length;
const question = z.discriminatedUnion("type", [
  // One label out of a fixed set. Options are an ordered list so that numeric labels keep their order.
  z.strictObject({
    ...base,
    type: z.literal("choice"),
    options: z
      .array(
        z.strictObject({
          label: text(DECISION_LIMITS.label),
          description: z.string().max(DECISION_LIMITS.description).optional(),
        }),
      )
      .min(2)
      .max(DECISION_LIMITS.options)
      .refine((options) => unique(options.map((option) => option.label))),
  }),
  // A level on an ordered scale, lowest first.
  z.strictObject({
    ...base,
    type: z.literal("score"),
    levels: z.array(text(DECISION_LIMITS.description)).min(2).max(DECISION_LIMITS.options),
  }),
  // Yes or no.
  z.strictObject({ ...base, type: z.literal("boolean") }),
]);
const request = z.strictObject({
  requestId: z.string().uuid(),
  state: text(DECISION_LIMITS.state),
  questions: z
    .array(question)
    .min(1)
    .max(DECISION_LIMITS.questions)
    .refine((questions) => unique(questions.map((item) => item.id))),
});

export type DecisionQuestion = z.infer<typeof question>;
export type DecisionRequest = z.infer<typeof request>;
export const parseDecisionRequest = (value: unknown): DecisionRequest => parseValue(request, value);
export const parseDecisionCancel = (value: unknown): string => parseValue(z.string().uuid(), value);

interface DecisionProbability {
  label: string;
  probability: number;
}
interface AnswerBase {
  id: string;
  /** 1 minus the normalized entropy of the answer distribution, from 0 to 1. */
  confidence: number;
  /** The model's own estimate that it can act on this answer without escalation. */
  actProbability: number;
  /** True when the state did not fit and its end was not read for this question. */
  stateTruncated: boolean;
}
export type DecisionAnswer =
  | (AnswerBase & { type: "choice"; choice: string; probabilities: DecisionProbability[] })
  | (AnswerBase & { type: "score"; score: number; probabilities: DecisionProbability[] })
  | (AnswerBase & { type: "boolean"; probability: number });
export interface DecisionResult {
  requestId: string;
  model: string;
  answers: DecisionAnswer[];
  inputTokens: number;
  milliseconds: number;
}
export interface DecisionStatus {
  model: string;
  source: string;
  license: string;
  /** False when the decision model files are not installed (packages never include them). */
  available: boolean;
  /** True while the model stays loaded in its sidecar process. */
  loaded: boolean;
  operation: { requestId: string } | null;
}
