import type { LineRow } from "./factory-line.js";
import type { LineProgress } from "./factory-line-progress.js";
import { attentionProgress, doneProgress, reviewProgress } from "./factory-line-progress-review.js";
import type { LinePull } from "./factory-line-pull.js";

/** What a row's progress strip reads besides the row itself. */
export interface RowProgressContext {
  /** The clock, in milliseconds, for times shown relative to now. */
  now: number;
  /** Each project's part of the queue, for Queued's strips. */
  pulls?: readonly LinePull[] | undefined;
}

/**
 * The progress strip of one spec on the line, by its stage; undefined when the row shows none.
 * Running (a workflow a person started) keeps the workflow stages bar.
 */
export function rowProgress(row: LineRow, context: RowProgressContext): LineProgress | undefined {
  if (row.byHand) return undefined;
  if (row.stalled) return attentionProgress(row.item, row.task, context.now);
  switch (row.stage) {
    case "factory-review":
      return row.item && row.settings ? reviewProgress(row.item, row.settings) : undefined;
    case "done":
      return doneProgress(row.item);
    default:
      return undefined;
  }
}
