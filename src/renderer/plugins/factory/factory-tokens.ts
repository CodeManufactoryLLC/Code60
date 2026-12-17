import {
  type FactorySpecTokens,
  type FactoryTokens,
  projectTaskStatusName,
} from "../../../bridge/index.js";

/** How often the line reads every spec's tokens while it is shown. */
export const LINE_TOKENS_REFRESH_MS = 15_000;
/** How often an open token dialog reads its spec's tokens again. */
export const SPEC_TOKENS_REFRESH_MS = 5_000;

/** Tokens by spec id, as the line shows them; a spec the Factory never built reads as none. */
export const lineTokens = (read: FactoryTokens): ReadonlyMap<string, number> =>
  new Map(read.specs.map(({ specId, totalTokens }) => [specId, totalTokens]));

/**
 * The tokens to keep after a read: the ones already shown when the read found the same totals, so
 * a periodic read that changes nothing does not draw the line again, shown or hidden.
 */
export function keptTokens(
  shown: ReadonlyMap<string, number> | undefined,
  read: ReadonlyMap<string, number>,
): ReadonlyMap<string, number> {
  if (!shown || shown.size !== read.size) return read;
  for (const [specId, tokens] of read) if (shown.get(specId) !== tokens) return read;
  return shown;
}

/** A count of tokens in a spec's card: whole under a thousand, then 12.4K, 310K or 2.1M. */
export function compactTokens(tokens: number): string {
  const value = Math.max(0, Math.round(tokens));
  const unit = (divisor: number, suffix: string) => {
    const scaled = value / divisor;
    // Rounding up to the next unit reads as that unit: 999,950 is 1.0M, not 1000K.
    return `${scaled >= 100 ? Math.round(scaled) : Number(scaled.toFixed(1))}${suffix}`;
  };
  if (value >= 999_950_000) return unit(1_000_000_000, "B");
  if (value >= 999_950) return unit(1_000_000, "M");
  if (value >= 1_000) return unit(1_000, "K");
  return String(value);
}

/** A count of tokens in full, as the dialog shows it. */
export const exactTokens = (tokens: number): string =>
  Math.max(0, Math.round(tokens)).toLocaleString("en-US");

/** What a spec's token button says, then what a screen reader hears. */
export function tokenButton(title: string, tokens: number): { text: string; label: string } {
  return {
    text: `${compactTokens(tokens)} tokens`,
    label: `${exactTokens(tokens)} tokens spent on ${title}. Show by stage`,
  };
}

/** The dialog's rows: each stage with tokens, by its name on the line, in line order. */
export const stageRows = (read: FactorySpecTokens): { stage: string; tokens: string }[] =>
  read.stages.map(({ status, totalTokens }) => ({
    stage: projectTaskStatusName(status),
    tokens: exactTokens(totalTokens),
  }));
