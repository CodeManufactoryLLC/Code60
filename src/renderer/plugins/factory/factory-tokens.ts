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
 * Whether two reads of the line's tokens hold the same totals, so an unchanged poll can keep
 * the Map already shown and React skips re-rendering the Factory page, hidden or not.
 */
export function sameLineTokens(
  shown: ReadonlyMap<string, number> | undefined,
  next: ReadonlyMap<string, number>,
): boolean {
  if (!shown || shown.size !== next.size) return false;
  for (const [specId, tokens] of next) {
    if (shown.get(specId) !== tokens) return false;
  }
  return true;
}

/** Whether two reads of one spec's tokens hold the same total and stages, in the same order. */
export const sameSpecTokens = (shown: FactorySpecTokens, next: FactorySpecTokens): boolean =>
  shown.totalTokens === next.totalTokens &&
  shown.stages.length === next.stages.length &&
  shown.stages.every(
    ({ status, totalTokens }, at) =>
      next.stages[at]?.status === status && next.stages[at]?.totalTokens === totalTokens,
  );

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
