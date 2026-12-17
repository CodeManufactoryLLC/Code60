import {
  FACTORY_DEFAULT_SETTINGS,
  FACTORY_LIMITS,
  type FactoryCheckRun,
  type FactoryItem,
  type FactorySettings,
} from "../../../bridge/index.js";
import type { LineProgress, LineSegment, SegmentState } from "./factory-line-progress.js";

const RUN_STATE: Record<FactoryCheckRun["state"], SegmentState> = {
  passed: "done",
  failed: "failed",
  running: "working",
};

/**
 * When the quiet window started, in milliseconds: the item's `startedAt`, which the Factory sets
 * when it learns the merge commit (and again when a person continues the deploy), and times the
 * window from. Absent when it is not recorded.
 */
function quietSince(item: FactoryItem): number | undefined {
  const at = Date.parse(item.startedAt ?? "");
  return Number.isNaN(at) ? undefined : at;
}

function mergeState(item: FactoryItem): SegmentState {
  if (item.mergeCommit) return "done";
  if (item.merging || item.mergeAsked) return "working";
  if (item.heldFor === "factory-deploying") return "waiting";
  return "empty";
}

/**
 * The Checks step after the merge: one segment per check run on the merge commit; with none yet, a
 * bar filling over the quiet window when the Factory needs no checks, else one that waits for them.
 */
function checkSegments(
  item: FactoryItem,
  requireChecks: boolean,
  now: number,
): { segments: LineSegment[]; caption: string } {
  const runs = item.checks?.runs ?? [];
  if (runs.length > 0) {
    const passed = runs.filter((run) => run.state === "passed").length;
    const failed = runs.filter((run) => run.state === "failed").length;
    return {
      segments: runs.map((run, index) => ({
        key: `check-${index}`,
        name: run.name,
        state: RUN_STATE[run.state],
      })),
      caption: failed
        ? `${failed} of ${runs.length} checks failed`
        : `${passed} of ${runs.length} checks passed`,
    };
  }
  if (requireChecks)
    return {
      segments: [{ key: "checks", name: "Checks", state: "working" }],
      caption: "Waiting for checks",
    };
  const start = quietSince(item);
  const window = FACTORY_LIMITS.quietMinutes * 60_000;
  const segment: LineSegment = { key: "checks", name: "Quiet window", state: "working" };
  if (start !== undefined) segment.fill = Math.min(1, Math.max(0, (now - start) / window));
  return { segments: [segment], caption: "No checks yet" };
}

/**
 * A Deploying spec's progress: Merge, then the merge commit's Checks, then Built. Built stays
 * empty here; it is reached when the task moves to Done.
 */
export function deployProgress(
  item: FactoryItem,
  settings: Pick<FactorySettings, "requireChecks"> | undefined,
  now: number,
): LineProgress {
  const merge: LineSegment = { key: "merge", name: "Merge", state: mergeState(item) };
  const built: LineSegment = { key: "built", name: "Built", state: "empty" };
  if (!item.mergeCommit) {
    const caption =
      merge.state === "working" ? "Merging" : merge.state === "waiting" ? "Waiting to merge" : "";
    return {
      segments: [merge, { key: "checks", name: "Checks", state: "empty" }, built],
      ...(caption ? { caption } : {}),
      label: "Deploying: step 1 of 3, Merge",
    };
  }
  const requireChecks = settings?.requireChecks ?? FACTORY_DEFAULT_SETTINGS.requireChecks;
  const checks = checkSegments(item, requireChecks, now);
  return {
    segments: [merge, ...checks.segments, built],
    caption: checks.caption,
    label: `Deploying: step 2 of 3, Checks, ${checks.caption}`,
  };
}
