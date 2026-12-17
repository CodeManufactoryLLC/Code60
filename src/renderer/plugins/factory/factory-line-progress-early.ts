import {
  type FactoryItem,
  type FactorySettings,
  SPEC_STEP_LABELS,
  SPEC_STEPS,
  type SpecStep,
  type SpecSteps,
} from "../../../bridge/index.js";
import type { LineRow } from "./factory-line.js";
import type { LineProgress, LineSegment, SegmentState } from "./factory-line-progress.js";
import type { LinePull } from "./factory-line-pull.js";
import { countdown, nextPullAt } from "./factory-model.js";

/**
 * Progress strips for the stages before review: Draft and Ready (the spec's four steps), Queued
 * (the place in the queue and the wait for the next pull) and Building (attempts and time used).
 */

/** A step's segment state: approved is done, a draft waits for a person, unless it is outdated. */
function stepState(step: SpecSteps[SpecStep]): SegmentState {
  if (step.status === "approved") return "done";
  if (step.status === "draft") return step.outdated ? "outdated" : "waiting";
  return "empty";
}

/**
 * A spec's four steps, Intent to Plan, as approved, a draft waiting for review, outdated or not
 * written. A chat writing a step is not visible to the line, so no step shows as working.
 */
export function draftProgress(steps: SpecSteps): LineProgress {
  const segments = SPEC_STEPS.map(
    (step): LineSegment => ({
      key: step,
      name: SPEC_STEP_LABELS[step],
      state: stepState(steps[step]),
    }),
  );
  const approved = segments.filter((segment) => segment.state === "done").length;
  return {
    segments,
    label: `Spec steps: ${approved} of ${segments.length} approved`,
  };
}

/** Whether every one of a spec's steps is approved. */
const specApproved = (steps: SpecSteps): boolean =>
  SPEC_STEPS.every((step) => steps[step].status === "approved");

/**
 * The Draft count beside New spec: how many of the specs being written, Intent to Ready, are
 * approved, out of all of them. A spec whose steps are not read yet counts as not approved.
 */
export function draftCount(rows: readonly Pick<LineRow, "steps">[]): string {
  const approved = rows.filter((row) => row.steps && specApproved(row.steps)).length;
  return `${approved} of ${rows.length} approved`;
}

/**
 * A queued spec's place in its project's queue as 'N of M' and, for the first in line, why it
 * waits: a bar that drains toward the next pull while the Factory waits to pull (in step with the
 * Queued timer), a still hatched bar with Waiting for and the building spec's title while the
 * project builds, or an empty bar with Off or Closed. None while the spec is not in `pull`.
 */
export function queuedProgress(
  row: Pick<LineRow, "specId">,
  pull: LinePull,
  now: number,
  {
    everyMinutes,
    building,
  }: {
    /** Minutes between two pulls, so the bar knows its whole length. */
    everyMinutes?: number | undefined;
    /** The title of the spec the project builds now, if known. */
    building?: string | undefined;
  } = {},
): LineProgress | undefined {
  const index = pull.queued.findIndex((queued) => queued.specId === row.specId);
  if (index < 0) return undefined;
  const place = `${index + 1} of ${pull.queued.length}`;
  if (index > 0) return { segments: [], caption: place, label: `Queued: ${place}` };
  const segment = (state: SegmentState, fill?: number): LineSegment[] => [
    { key: "pull", name: "Next pull", state, ...(fill === undefined ? {} : { fill }) },
  ];
  const { next } = pull;
  switch (next.kind) {
    case "waiting": {
      const at = nextPullAt(next, now);
      // Unknown, the next check may pull: the bar has run out.
      const remaining = at === undefined ? 0 : Math.max(0, at - now);
      const whole = Math.max(1, everyMinutes ?? 0) * 60_000;
      const fill = 1 - Math.min(1, remaining / whole);
      const words = at === undefined ? "next pull soon" : `next pull in ${countdown(remaining)}`;
      return {
        segments: segment("working", fill),
        caption: place,
        label: `Queued: ${place}, ${words}`,
      };
    }
    case "busy": {
      const words = building ? `Waiting for ${building}` : "Waiting for a build";
      return {
        segments: segment("waiting"),
        caption: `${place} · ${words}`,
        label: `Queued: ${place}, ${words}`,
      };
    }
    case "off":
    case "closed":
    case "manual":
    case "full": {
      const words = QUEUE_STOP_WORDS[next.kind];
      return {
        segments: segment("empty"),
        caption: `${place} · ${words}`,
        label: `Queued: ${place}, ${words}`,
      };
    }
  }
}

/** Why the first queued spec is not counting down to a pull, in the Queued timer's words. */
const QUEUE_STOP_WORDS = {
  off: "Off",
  closed: "Closed",
  manual: "By hand",
  full: "Full",
} as const;

/** The share of the time budget past which the time line turns amber. */
const BUILD_WARN_AT = 0.8;

/**
 * A building spec's attempt as 'Attempt N of M' and a thin time line that fills with the time
 * since the build started, as a share of the Factory's maximum build minutes, capped at full.
 * Without a start time the time line is left out.
 */
export function buildingProgress(
  item: Pick<FactoryItem, "attempts" | "startedAt">,
  settings: Pick<FactorySettings, "maxAttempts" | "maxMinutes">,
  now: number,
): LineProgress {
  const attempt = `Attempt ${item.attempts ?? 1} of ${settings.maxAttempts}`;
  const started = item.startedAt ? Date.parse(item.startedAt) : Number.NaN;
  if (Number.isNaN(started))
    return { segments: [], caption: attempt, label: `Building: ${attempt}` };
  const fill = Math.min(1, Math.max(0, (now - started) / (settings.maxMinutes * 60_000)));
  const used = Math.round(fill * 100);
  return {
    segments: [{ key: "time", name: "Time used", state: "working", fill }],
    caption: attempt,
    label: `Building: ${attempt}, ${used}% of ${settings.maxMinutes} minutes used`,
  };
}

/** Whether a progress has a timed segment past `BUILD_WARN_AT`: its time line turns amber. */
export const progressWarns = (progress: LineProgress | undefined): boolean =>
  !!progress?.segments.some(
    (segment) =>
      segment.fill !== undefined && segment.key === "time" && segment.fill > BUILD_WARN_AT,
  );

/** Whether a progress's next pull waits for a build: its bar is hatched and still. */
export const progressHolds = (progress: LineProgress | undefined): boolean =>
  !!progress?.segments.some((segment) => segment.key === "pull" && segment.state === "waiting");

/** Whether a progress has a timed segment that moves, so it is drawn again each second. */
export const progressTicks = (progress: LineProgress | undefined): boolean =>
  !!progress?.segments.some((segment) => segment.fill !== undefined && segment.state === "working");
