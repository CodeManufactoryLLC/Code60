import { type AgentSpec, type Agents, providerRefusal } from "../agents/index.js";
import type { MemoryGeneration, MemorySource, SessionState } from "../contracts/index.js";
import {
  memoryGenerationSchema,
  parseValue,
  renderMemoryGenerationPrompt,
} from "../contracts/index.js";
import { oneShot, startFailure } from "./kernel/index.js";
import type { RunEvent, RunRecord } from "./types.js";

export interface MemoryTurn {
  /** Automatic decisions already include their evidence. Continuity still applies. */
  recall?: boolean;
  text: string;
  delivered: string;
  turn: number;
  usage: SessionState["usage"];
}
export interface MemoryPreparation {
  context: string;
  rollover: boolean;
  used: string[];
  warning?: string;
  /** Revalidate and commit the context budget immediately before dispatch. */
  validate?(): void;
}
export interface RunMemory {
  /** Explicit recovery evidence is live continuity only, never new learning. */
  restore?(context: string): void;
  /**
   * The agent session was replaced by a fresh one that received no summary: its context is
   * empty, so nothing counted so far is in it. Continuity evidence is kept.
   */
  sessionReplaced?(): void;
  event(event: RunEvent): void;
  prepare(turn: MemoryTurn, signal: AbortSignal): Promise<MemoryPreparation>;
  dispose(): void;
}
export type MemoryFactory = (record: RunRecord, repository: string) => RunMemory;

/**
 * Conservative fallback, not the embedding model's tokenizer: one token per three ASCII
 * characters (typical BPE averages about four) and two per other code point (CJK, emoji).
 */
export function estimateMemoryTokens(text: string): number {
  let ascii = 0;
  let other = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) ascii++;
    else {
      other++;
      const next = text.charCodeAt(index + 1);
      if (code >= 0xd800 && code < 0xdc00 && next >= 0xdc00 && next < 0xe000) index++;
    }
  }
  return Math.ceil(ascii / 3) + other * 2;
}
type Citation = MemoryGeneration["citations"][number];

/**
 * The citations of a previous checkpoint, by source and quote. They were checked against their
 * own sources when that checkpoint was made, and those sources are no longer in the page.
 */
function carriedCitations(previous: string): Map<string, Citation> {
  const carried = new Map<string, Citation>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(previous);
  } catch {
    return carried;
  }
  const result = memoryGenerationSchema.shape.citations.safeParse(
    (parsed as { citations?: unknown } | null)?.citations,
  );
  for (const citation of result.success ? result.data : [])
    carried.set(`${citation.sourceId}\n${citation.quote}`, citation);
  return carried;
}

const defaultableArrays = [
  "constraints",
  "decisions",
  "attempts",
  "questions",
  "memories",
] as const;

/** Models often omit an array that has no entries; treat an omitted array as empty. */
function withDefaultArrays(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const copy: Record<string, unknown> = { ...value };
  for (const key of defaultableArrays) if (copy[key] === undefined) copy[key] = [];
  return copy;
}

/**
 * Checks a generated checkpoint and its memory candidates against `sources`. A checkpoint
 * citation may also repeat, exactly, one of the `previous` checkpoint's citations: the prompt
 * asks the model to merge prior continuity, so it carries that evidence forward. Memory
 * candidates must cite the new sources.
 */
export function validateMemoryGeneration(
  value: unknown,
  sources: readonly MemorySource[],
  previous = "",
): MemoryGeneration {
  const result = parseValue(memoryGenerationSchema, withDefaultArrays(value));
  const byId = new Map(sources.map((s) => [s.id, s]));
  const carried = carriedCitations(previous);
  const validateCheckpoint = (citation: Citation) => {
    const prior = byId.has(citation.sourceId)
      ? undefined
      : carried.get(`${citation.sourceId}\n${citation.quote}`);
    if (!prior) return validate(citation);
    citation.start = prior.start;
    citation.end = prior.end;
  };
  const validate = (citation: Citation) => {
    const source = byId.get(citation.sourceId);
    if (
      source &&
      citation.end > citation.start &&
      source.text.slice(citation.start, citation.end) === citation.quote
    )
      return;
    // Models copy a quote exactly far more reliably than they count its position. When the quote
    // is real source text found in exactly one place, that place is the position. A quote found
    // nowhere, or in more than one place, is still rejected: its position cannot be known.
    const found = source && citation.quote ? source.text.indexOf(citation.quote) : -1;
    if (!source || found < 0 || found !== source.text.lastIndexOf(citation.quote))
      throw new Error("Generated memory has invalid source evidence");
    citation.start = found;
    citation.end = found + citation.quote.length;
  };
  result.citations.forEach(validateCheckpoint);
  // A blank memory has nothing to recall and nothing to embed, so it is dropped, not stored.
  result.memories = result.memories.filter((memory) => memory.text.trim());
  if (sources.length && result.citations.length === 0)
    throw new Error("Continuity checkpoint has no source evidence");
  for (const memory of result.memories) {
    memory.citations.forEach(validate);
    if (memory.type === "lesson" && !memory.condition.trim())
      throw new Error("A lesson requires applicability conditions");
    if (
      memory.type === "lesson" &&
      /\balways\b/i.test(memory.text) &&
      !memory.citations.some(
        (c) => byId.get(c.sourceId)?.role === "human" && /\balways\b/i.test(c.quote),
      )
    )
      throw new Error("An unconditional lesson needs explicit human evidence");
    if (memory.correction && !memory.citations.some((c) => byId.get(c.sourceId)?.role === "human"))
      throw new Error("A correction requires human evidence");
  }
  return result;
}
/** Fit only the continuity summary. Durable memories have their own, independent evidence. */
export function fitCheckpoint(result: MemoryGeneration, budget: number): MemoryGeneration {
  const fits = (value: MemoryGeneration) => estimateMemoryTokens(checkpointText(value)) <= budget;
  if (fits(result)) return result;

  // Keep the full narrative if dropping trailing citations is enough.
  const fitted = { ...result, citations: [...result.citations] };
  while (fitted.citations.length > 1) {
    fitted.citations.pop();
    if (fits(fitted)) return fitted;
  }

  // A long history can overflow even with one citation. Reserve the smallest intact
  // piece of validated evidence, then rebuild the summary in priority order.
  if (result.citations.length > 1) {
    const cost = (citation: Citation) => estimateMemoryTokens(JSON.stringify(citation));
    fitted.citations = [result.citations.reduce((a, b) => (cost(a) <= cost(b) ? a : b))];
  }
  const fields = ["constraints", "questions", "decisions", "attempts"] as const;
  for (const field of fields) fitted[field] = [];

  if (!fits(fitted)) {
    // Cap both strings by code point, measuring the serialized result including escapes.
    const goal = Array.from(result.goal);
    const next = Array.from(result.next);
    const clip = (text: string[], limit: number) =>
      text.length <= limit ? text.join("") : `${text.slice(0, limit).join("")}…`;
    let low = 0;
    let high = Math.max(goal.length, next.length);
    let best: MemoryGeneration | undefined;
    while (low <= high) {
      const limit = Math.floor((low + high) / 2);
      const candidate = { ...fitted, goal: clip(goal, limit), next: clip(next, limit) };
      if (fits(candidate)) {
        best = candidate;
        low = limit + 1;
      } else high = limit - 1;
    }
    if (!best) throw new Error("Generated checkpoint exceeds the context budget");
    return best;
  }

  // Keep whole statements, favoring recent history without reversing its order.
  for (const field of fields) {
    for (const item of result[field].toReversed()) {
      fitted[field].unshift(item);
      if (!fits(fitted)) fitted[field].shift();
    }
  }
  return fitted;
}
export function memoryGenerationPrompt(
  sources: readonly MemorySource[],
  previous: string,
  learning = true,
): string {
  return renderMemoryGenerationPrompt(previous, JSON.stringify(sources), learning);
}
export function checkpointText(result: MemoryGeneration): string {
  const { memories: _, ...checkpoint } = result;
  return JSON.stringify(checkpoint);
}

export const MEMORY_GENERATION_IDLE_MS = 120_000;
export const MEMORY_GENERATION_TIMEOUT_MS = 5 * 60_000;

export class MemoryGenerationTimeoutError extends Error {
  constructor() {
    super("Memory generation timed out");
  }
}

/** Only a helper that failed to start or explicitly refused work can be replaced. */
export function memoryProviderFailure(error: unknown) {
  return startFailure(error) ?? providerRefusal(error);
}

export async function generateAgentMemory(
  agents: Agents,
  spec: AgentSpec,
  prompt: string,
  signal: AbortSignal,
): Promise<unknown> {
  const limit = new AbortController();
  const timer = setTimeout(
    () => limit.abort(new MemoryGenerationTimeoutError()),
    MEMORY_GENERATION_IDLE_MS,
  );
  const combined = AbortSignal.any([signal, limit.signal]);
  try {
    const { stopReason, text } = await oneShot(agents, spec, prompt, combined, {
      promptId: "memory.checkpoint-extract",
      helperKind: "agent-memory",
      // Its sources are transcripts the run records already hold.
      keepText: false,
      outputLimit: 64000,
      // Large checkpoints can still be streaming at two minutes. Only reply text
      // buys more time, and never beyond the caller's shared deadline.
      onText: (chunk) => {
        if (chunk.trim()) timer.refresh();
      },
      onOverflow: () => limit.abort(new Error("Memory output exceeds its limit")),
      exitError: () => new Error("Memory generator exited"),
    });
    if (stopReason !== "end_turn") throw new Error("Memory generation did not finish");
    try {
      return JSON.parse(text.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/, "$1"));
    } catch {
      throw new Error("Memory generator returned invalid JSON");
    }
  } finally {
    clearTimeout(timer);
  }
}
