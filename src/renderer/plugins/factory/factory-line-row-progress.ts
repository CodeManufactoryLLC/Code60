import type { LineGroup, LineRow } from "./factory-line.js";
import type { LineProgress } from "./factory-line-progress.js";
import { deployProgress } from "./factory-line-progress-deploy.js";
import { buildingProgress, draftProgress, queuedProgress } from "./factory-line-progress-early.js";
import { attentionProgress, doneProgress, reviewProgress } from "./factory-line-progress-review.js";
import type { LinePull } from "./factory-line-pull.js";

/** What the line knows besides a row that its progress strip reads. */
export interface RowProgressContext {
  /** The time the strip is drawn for. */
  now: number;
  /** Each project's queue and next pull, once the Factories are read. */
  pulls?: readonly LinePull[] | undefined;
  /** Minutes between two pulls of Building's gate, once the gates are read. */
  pullEveryMinutes?: number | undefined;
  /** The title of the spec each project builds now, by project id. */
  building?: ReadonlyMap<string, string> | undefined;
}

/**
 * What the strips read from the line itself: the spec each project is busy with, the one its
 * Factory builds, reviews or repairs, or else its first spec in Building.
 */
export function lineProgressContext(
  groups: readonly LineGroup[],
  context: Omit<RowProgressContext, "now" | "building">,
): Omit<RowProgressContext, "now"> {
  const building = new Map<string, string>();
  const rows = groups.flatMap((group) => group.rows);
  for (const row of rows) {
    const item = row.item;
    const busy = item && (item.building || item.stage === "review" || item.stage === "repair");
    if (busy && !building.has(row.projectId)) building.set(row.projectId, row.title);
  }
  for (const row of groups.find((group) => group.stage === "factory-building")?.rows ?? [])
    if (!building.has(row.projectId)) building.set(row.projectId, row.title);
  return { ...context, building };
}

/**
 * A row's progress strip for the stage it is in, or none while what it reads is unknown. Running (a
 * workflow a person started) keeps only the workflow stages bar; a spec that needs attention shows
 * where it stopped, whatever stage it sits in.
 */
export function rowProgress(row: LineRow, context: RowProgressContext): LineProgress | undefined {
  if (row.byHand) return undefined;
  if (row.stalled) return attentionProgress(row.item, row.task, context.now);
  switch (row.stage) {
    case "intent":
    case "requirements":
    case "design":
    case "plan":
      return row.steps && draftProgress(row.steps, "Draft");
    case "ready":
      return row.steps && draftProgress(row.steps, "Ready");
    case "factory-queued": {
      const pull = context.pulls?.find((entry) => entry.projectId === row.projectId);
      return (
        pull &&
        queuedProgress(row, pull, context.now, {
          everyMinutes: context.pullEveryMinutes ?? row.settings?.everyMinutes,
          building: context.building?.get(row.projectId),
        })
      );
    }
    case "factory-building":
      return row.item && row.settings && buildingProgress(row.item, row.settings, context.now);
    case "factory-deploying":
      return row.item ? deployProgress(row.item, row.settings, context.now) : undefined;
    case "factory-review":
      return row.item && row.settings ? reviewProgress(row.item, row.settings) : undefined;
    case "done":
      return doneProgress(row.item);
    default:
      return undefined;
  }
}
