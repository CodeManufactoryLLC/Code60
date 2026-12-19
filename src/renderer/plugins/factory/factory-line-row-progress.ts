import type { WorkflowRecord } from "../../../bridge/index.js";
import type { LineGroup, LineRow } from "./factory-line.js";
import type { LineProgress } from "./factory-line-progress.js";
import { deployProgress } from "./factory-line-progress-deploy.js";
import {
  buildingProgress,
  draftProgress,
  queuedProgress,
  readyProgress,
} from "./factory-line-progress-early.js";
import { attentionProgress, reviewProgress } from "./factory-line-progress-review.js";
import type { LinePull } from "./factory-line-pull.js";

/** What the line knows besides a row that its progress strip reads. */
export interface RowProgressContext {
  /** The time the strip is drawn for. */
  now: number;
  /** Each project's queue and next pull, once the Factories are read. */
  pulls?: readonly LinePull[] | undefined;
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
 * A row's conditions for leaving the stage it is in, or none while what they read is unknown. A
 * spec that needs attention keeps its stage's conditions with the one that stopped it failed. A
 * run by hand shows its workflow's tasks. A spec in Done has nothing left to meet.
 */
export function rowProgress(row: LineRow, context: RowProgressContext): LineProgress | undefined {
  if (row.byHand)
    return row.run && row.settings
      ? buildingProgress({}, row.settings, context.now, row.run)
      : undefined;
  const base = stageProgress(row, context);
  if (row.stalled) return attentionProgress(base, row.item, row.task, context.now, asking(row));
  return base;
}

/**
 * The workflow whose question the spec waits on: the one the Factory's item names. Another
 * workflow of the same spec is not it, so its holder is never shown for this question.
 */
function asking(row: LineRow): WorkflowRecord | undefined {
  const record = row.run ?? row.asking;
  if (!record || !row.item?.asked) return undefined;
  return row.item.workflowId === undefined || row.item.workflowId === record.id
    ? record
    : undefined;
}

function stageProgress(row: LineRow, context: RowProgressContext): LineProgress | undefined {
  switch (row.stage) {
    case "intent":
    case "requirements":
    case "design":
    case "plan":
      return row.steps && draftProgress(row.steps, row.stage, row.asked?.step);
    case "ready":
      return row.steps && readyProgress(row.steps);
    case "factory-queued": {
      const pull = context.pulls?.find((entry) => entry.projectId === row.projectId);
      return (
        pull &&
        queuedProgress(row, pull, context.now, { building: context.building?.get(row.projectId) })
      );
    }
    case "factory-building":
      return row.item && row.settings
        ? buildingProgress(row.item, row.settings, context.now, row.run)
        : undefined;
    case "factory-deploying":
      return row.item ? deployProgress(row.item, row.settings, context.now) : undefined;
    case "factory-review":
      return row.item && row.settings
        ? reviewProgress(row.item, row.settings, asking(row))
        : undefined;
    default:
      return undefined;
  }
}
