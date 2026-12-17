import type { LineRow } from "./factory-line.js";
import type { LineProgress } from "./factory-line-progress.js";
import { deployProgress } from "./factory-line-progress-deploy.js";

/** What every row's progress reads besides the row itself. */
export interface RowProgressContext {
  /** The time the line was drawn, in milliseconds. */
  now: number;
}

/** A row's progress strip for the stage it is on; absent when its stage or data has none. */
export function rowProgress(row: LineRow, context: RowProgressContext): LineProgress | undefined {
  switch (row.stage) {
    case "factory-deploying":
      return row.item ? deployProgress(row.item, row.settings, context.now) : undefined;
    default:
      return undefined;
  }
}
