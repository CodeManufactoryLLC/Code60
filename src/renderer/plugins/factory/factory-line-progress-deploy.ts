import { FACTORY_LIMITS, type FactoryCheckRun, type FactoryItem } from "../../../bridge/index.js";
import {
  conditionsLabel,
  type LineProgress,
  type LineSegment,
  type SegmentState,
} from "./factory-line-progress.js";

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

/**
 * A Deploying spec's conditions: Merged, then each check run on the merge commit passed. With no
 * check run on it, a Quiet window fills over its minutes and is met when they pass, whether or
 * not the Factory requires checks: that setting is about the approved commit before the merge.
 * The pie fills when the spec may be called done.
 */
export function deployProgress(item: FactoryItem, now: number): LineProgress {
  if (!item.mergeCommit) {
    const merging = item.merging || item.mergeAsked;
    const segments: LineSegment[] = [
      {
        key: "merge",
        name: "Merged",
        state: merging ? "working" : item.heldFor === "factory-deploying" ? "waiting" : "empty",
      },
    ];
    return {
      segments,
      ...(merging ? { caption: "Merging" } : {}),
      label: conditionsLabel("Deploying", segments),
    };
  }
  const merged: LineSegment = { key: "merge", name: "Merged", state: "done" };
  const runs = item.checks?.runs ?? [];
  if (runs.length > 0) {
    const passed = runs.filter((run) => run.state === "passed").length;
    const failed = runs.filter((run) => run.state === "failed").length;
    const segments = [
      merged,
      ...runs.map(
        (run, index): LineSegment => ({
          key: `check-${index}`,
          name: run.name,
          state: RUN_STATE[run.state],
        }),
      ),
    ];
    return {
      segments,
      caption: failed
        ? `${failed} of ${runs.length} checks failed`
        : `${passed} of ${runs.length} checks passed`,
      label: conditionsLabel("Deploying", segments),
    };
  }
  const start = quietSince(item);
  const window = FACTORY_LIMITS.quietMinutes * 60_000;
  const fill = start === undefined ? undefined : Math.min(1, Math.max(0, (now - start) / window));
  const quiet: LineSegment =
    fill === 1
      ? { key: "checks", name: "Quiet window", state: "done" }
      : {
          key: "checks",
          name: "Quiet window",
          state: "working",
          ...(fill === undefined ? {} : { fill }),
        };
  const segments = [merged, quiet];
  return { segments, caption: "No checks yet", label: conditionsLabel("Deploying", segments) };
}
