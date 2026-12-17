import type { LineGroup, LineRow } from "./factory-line.js";
import type { LineProgress } from "./factory-line-progress.js";

/** Whether the machine is at work on a step of this progress: any segment is `working`. */
export function progressWorking(progress: LineProgress | undefined): boolean {
  return !!progress?.segments.some((segment) => segment.state === "working");
}

/**
 * Whether a stage's card shows its activity light: the machine is at work on a step of at least
 * one of its specs. `progressOf` gives each row's progress, or nothing while it is unknown.
 */
export function stageActive(
  group: Pick<LineGroup, "rows">,
  progressOf: (row: LineRow) => LineProgress | undefined,
): boolean {
  return group.rows.some((row) => progressWorking(progressOf(row)));
}
