import type { DecisionAnswer, DecisionQuestion } from "../bridge/index.js";

// Pure parts of Laya inference, ported from `rl_common.py` and `rl_agent_api.py` in the upstream
// checkpoint (convaiinnovations/laya, Apache-2.0): how a question and a state become one token
// sequence, and how the logits become calibrated answers. No model or tokenizer is loaded here.

/** The tokenizer operations the sequence builder needs. */
export interface DecisionTokenizer {
  /** Token ids of the text, without special tokens. */
  encode(text: string): number[];
  readonly maskToken: string;
  readonly cls: number;
  readonly sep: number;
  readonly mask: number;
  readonly pad: number;
}
/** The fields of the checkpoint's `rl_agent_config.json` that inference reads. */
export interface DecisionConfig {
  max_len: number;
  head_max_len: number;
  /** Fallback temperature for each question type, in `QTYPES` order. */
  temperature: readonly number[];
  /** Temperature for each question type and option-count bucket. */
  temperature_by_options: Readonly<Record<string, number>>;
}
/** Upstream question type names and their ids. A yes/no question is a "noul". */
const QTYPES = { choice: 0, score: 1, noul: 2 } as const;
type Kind = keyof typeof QTYPES;
const OPTION_TOKENS = 48;

export function parseDecisionConfig(value: unknown): DecisionConfig {
  const config = value as Partial<DecisionConfig> | null;
  const count = (n: unknown) => Number.isInteger(n) && (n as number) > 0;
  const temperature = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n > 0;
  if (
    !config ||
    !count(config.max_len) ||
    !count(config.head_max_len) ||
    !Array.isArray(config.temperature) ||
    config.temperature.length !== 3 ||
    !config.temperature.every(temperature) ||
    typeof config.temperature_by_options !== "object" ||
    config.temperature_by_options === null ||
    !Object.values(config.temperature_by_options).every(temperature)
  )
    throw new Error("Invalid decision model configuration");
  return config as DecisionConfig;
}

const kindOf = (question: DecisionQuestion): Kind =>
  question.type === "boolean" ? "noul" : question.type;

/** Option texts in label order. A yes/no question is always [false, true]. */
export function renderOptions(question: DecisionQuestion): string[] {
  if (question.type === "choice")
    return question.options.map(({ label, description }) =>
      description ? `${label}: ${description}` : label,
    );
  if (question.type === "score") return question.levels.map((level, i) => `level ${i}: ${level}`);
  return ["false: no, the statement does not hold", "true: yes, the statement holds"];
}

export interface DecisionSequence {
  ids: number[];
  /** Position of the marker token of each option. */
  markers: number[];
  qtype: number;
  stateTruncated: boolean;
}

/**
 * `[CLS] <type> question: instructions [SEP] [MASK] option 0 [MASK] option 1 ... [SEP] state [SEP]`.
 * The head scores the marker in front of each option.
 */
export function buildSequence(
  tokenizer: DecisionTokenizer,
  state: string,
  question: DecisionQuestion,
  config: Pick<DecisionConfig, "max_len" | "head_max_len">,
): DecisionSequence {
  const clean = (text: string) => text.replaceAll(tokenizer.maskToken, " ");
  const kind = kindOf(question);
  let options = renderOptions(question).map((option) => [
    tokenizer.mask,
    ...tokenizer.encode(` ${clean(option)}`).slice(0, OPTION_TOKENS),
  ]);
  const used = () => options.reduce((sum, option) => sum + option.length, 0);
  let budget = config.head_max_len - used();
  if (budget < 16) {
    // Too many or too long options: shorten each option text by the same amount.
    const each = Math.max(4, Math.floor((config.head_max_len - 16) / options.length));
    options = options.map((option) => option.slice(0, each));
    budget = config.head_max_len - used();
  }
  const ids = [
    tokenizer.cls,
    ...tokenizer
      .encode(`${kind} question: ${clean(question.instructions)}`)
      .slice(0, Math.max(8, budget)),
    tokenizer.sep,
  ];
  const markers: number[] = [];
  for (const option of options) {
    markers.push(ids.length);
    ids.push(...option);
  }
  ids.push(tokenizer.sep);
  const room = Math.max(0, config.max_len - ids.length - 1);
  const tokens = tokenizer.encode(clean(state));
  ids.push(...tokens.slice(0, room), tokenizer.sep);
  if (ids.length > config.max_len || markers.length !== options.length)
    throw new Error(`Decision question "${question.id}" has options that do not fit the model`);
  return { ids, markers, qtype: QTYPES[kind], stateTruncated: tokens.length > room };
}

/** Upstream fits one temperature for each question type and number of options. */
function temperature(config: DecisionConfig, kind: Kind, options: number): number {
  const size = options <= 2 ? "2" : options <= 5 ? "3-5" : options <= 10 ? "6-10" : "11+";
  return config.temperature_by_options[`${kind}:${size}`] ?? config.temperature[QTYPES[kind]] ?? 1;
}

const round = (value: number) => Math.round(value * 10_000) / 10_000;

/** Calibrated answer for one question from its option logits and the two act logits. */
export function decodeAnswer(
  question: DecisionQuestion,
  logits: readonly number[],
  act: readonly [number, number],
  config: DecisionConfig,
  stateTruncated: boolean,
): DecisionAnswer {
  const count = logits.length;
  if (count !== renderOptions(question).length || !logits.every(Number.isFinite))
    throw new Error("Unexpected decision model output");
  const scale = temperature(config, kindOf(question), count);
  const scaled = logits.map((logit) => logit / scale);
  const top = Math.max(...scaled);
  const weights = scaled.map((value) => Math.exp(value - top));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const p = weights.map((weight) => weight / total);
  const entropy = -p.reduce((sum, value) => sum + value * Math.log(Math.max(value, 1e-12)), 0);
  const shared = {
    id: question.id,
    confidence: round(Math.min(1, Math.max(0, 1 - entropy / Math.log(count)))),
    // Softmax over [act, escalate].
    actProbability: round(1 / (1 + Math.exp(act[1] - act[0]))),
    stateTruncated,
  };
  if (question.type === "boolean")
    return { ...shared, type: "boolean", probability: round(p[1] ?? 0) };
  const labels =
    question.type === "choice" ? question.options.map((o) => o.label) : question.levels;
  const probabilities = labels.map((label, i) => ({ label, probability: round(p[i] ?? 0) }));
  if (question.type === "score")
    return {
      ...shared,
      type: "score",
      score: round(p.reduce((sum, value, level) => sum + value * level, 0)),
      probabilities,
    };
  return {
    ...shared,
    type: "choice",
    choice: labels[p.indexOf(Math.max(...p))] as string,
    probabilities,
  };
}
