import {
  FACTORY_LIMITS,
  type FactoryItem,
  type FactorySettings,
  type ProjectTask,
} from "../../../bridge/index.js";
import { messageAgeText } from "../../kit.js";
import type { LineProgress, LineSegment, SegmentState } from "./factory-line-progress.js";

/** What the Factory does now for a spec in In review, as the caption says it. */
const REVIEWING = "Reviewing";
const POSTING = "Posting findings";
const REPAIRING = "Repairing";
const UPDATING = "Updating from base";
const WAITING_FOR_MERGE = "Waiting for merge";
const MERGING = "Merging";

type ReviewItem = Pick<
  FactoryItem,
  | "stage"
  | "reviews"
  | "extraReviews"
  | "commenting"
  | "repairing"
  | "updating"
  | "updates"
  | "merging"
  | "mergeAsked"
  | "heldFor"
  | "asked"
>;

/**
 * A spec's progress through In review: one slot per review round it is allowed (the Factory's
 * maximum plus any a person allowed on top), each a Review and a Repair segment, then Merge. The
 * rounds the reviewer finished are filled; the step running now is marked and named in the
 * caption. A round that approved has nothing to repair, unless the Factory brings the branch up
 * to its base branch afterwards: that update's repair takes the round's Repair segment. While the
 * spec's workflow waits with a question, the step it stopped at waits instead and a badge says so.
 */
export function reviewProgress(
  item: ReviewItem,
  settings: Pick<FactorySettings, "maxReviews">,
): LineProgress {
  const finished = item.reviews ?? 0;
  const allowed = Math.max(1, settings.maxReviews + (item.extraReviews ?? 0), finished);
  // Posting findings comes before the stage moves on to the repair.
  const reviewing =
    item.stage === "review" && !item.updating && !item.commenting && !item.repairing;
  const repairing =
    !reviewing &&
    (item.stage === "repair" || !!item.repairing || !!item.commenting || !!item.updating);
  // The round whose step runs now: the next review, or the repair after the last one.
  const current = reviewing ? finished : Math.max(0, finished - 1);
  const states = (round: number): [SegmentState, SegmentState] => {
    if (round < current) return ["done", "done"];
    if (round > current) return ["empty", "empty"];
    if (reviewing) return ["working", "empty"];
    if (repairing) return [finished > round ? "done" : "empty", "working"];
    // Approved, or nothing more to do: the round's review is done and it had nothing to repair.
    return [finished > round ? "done" : "empty", "empty"];
  };
  const segments: LineSegment[] = [];
  // Nothing runs until a person answers: the step that would run waits.
  const held = (state: SegmentState): SegmentState =>
    item.asked && state === "working" ? "waiting" : state;
  for (let round = 0; round < allowed; round++) {
    const [review, repair] = states(round).map(held) as [SegmentState, SegmentState];
    segments.push(
      { key: `review-${round + 1}`, name: `Review ${round + 1}`, state: review },
      { key: `repair-${round + 1}`, name: `Repair ${round + 1}`, state: repair },
    );
  }
  const merge = mergeState(item, reviewing || repairing);
  segments.push({ key: "merge", name: "Merge", state: held(merge) });
  const caption = item.asked
    ? undefined
    : reviewing
      ? REVIEWING
      : item.updating
        ? `${UPDATING} · Update ${baseUpdate(item)} of ${FACTORY_LIMITS.baseUpdates}`
        : item.commenting
          ? POSTING
          : repairing
            ? REPAIRING
            : merge === "waiting"
              ? WAITING_FOR_MERGE
              : merge === "working"
                ? MERGING
                : undefined;
  const round = Math.min(current + 1, allowed);
  return {
    segments,
    ...(caption ? { caption } : {}),
    ...(item.asked ? { badge: QUESTION_WAITING } : {}),
    label: `In review: round ${round} of ${allowed}${caption ? `, ${caption}` : item.asked ? `, ${QUESTION_WAITING}` : ""}`,
  };
}

/**
 * The base update under way, from 1. Git merges the base branch with the stage still at merge;
 * the count goes up once that is done, while the Factory repairs and pushes it.
 */
function baseUpdate(item: Pick<FactoryItem, "stage" | "updates">): number {
  const updates = item.updates ?? 0;
  const under = item.stage === "merge" ? updates + 1 : Math.max(1, updates);
  return Math.min(under, FACTORY_LIMITS.baseUpdates);
}

/**
 * The Merge segment. Deploying's gate decides who merges an approved pull request, not the old
 * auto merge setting (which only seeds that gate): while the gate holds the spec, the host sets
 * `heldFor` and it waits, for a person's play or a merge on GitHub, or for the gate's turn or
 * room; otherwise the Factory merges.
 */
function mergeState(item: ReviewItem, busy: boolean): SegmentState {
  if (item.stage === "deploy") return "done";
  if (item.stage !== "merge" || busy) return "empty";
  if (item.merging || item.mergeAsked) return "working";
  return item.heldFor === "factory-deploying" ? "waiting" : "working";
}

/** The steps a spec in Needs attention may have stopped at, in the order the Factory takes them. */
const PIPELINE = [
  { key: "build", name: "Build" },
  { key: "review", name: "Review" },
  { key: "repair", name: "Repair" },
  { key: "merge", name: "Merge" },
  { key: "deploy", name: "Deploy" },
] as const satisfies readonly { key: NonNullable<FactoryItem["stoppedAt"]>; name: string }[];

/** The badge of a spec whose workflow waits with a question for a person. */
export const QUESTION_WAITING = "Question waiting";

/**
 * A spec's place in Needs attention: the Factory's pipeline with the steps before the one it
 * stopped at done and that one failed; Build when no stopping point was saved. The caption says
 * how long ago the spec moved there.
 */
export function attentionProgress(
  item: Pick<FactoryItem, "stoppedAt" | "asked"> | undefined,
  task: Pick<ProjectTask, "updatedAt">,
  now: number,
): LineProgress {
  const stopped = Math.max(
    0,
    PIPELINE.findIndex((step) => step.key === item?.stoppedAt),
  );
  const segments = PIPELINE.map(
    (step, index): LineSegment => ({
      ...step,
      state: index < stopped ? "done" : index === stopped ? "failed" : "empty",
    }),
  );
  const at = Date.parse(task.updatedAt);
  const caption = Number.isFinite(at) ? `Stopped ${messageAgeText(at, now)}` : "Stopped";
  return {
    segments,
    caption,
    ...(item?.asked ? { badge: QUESTION_WAITING } : {}),
    label: `Needs attention: stopped at step ${stopped + 1} of ${PIPELINE.length}, ${PIPELINE[stopped]?.name ?? "Build"}`,
  };
}

const counted = (count: number | undefined, one: string, many: string): string | undefined =>
  count ? `${count} ${count === 1 ? one : many}` : undefined;

/** A total time in its two largest whole units, such as "2d 3h", "4h 12m" or "35m". */
export function totalTimeText(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  if (days) return hours ? `${days}d ${hours}h` : `${days}d`;
  if (hours) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  return minutes ? `${minutes}m` : "under 1m";
}

/**
 * A spec in Done: one full, still segment and what it took. First the time from its first build's
 * start (`firstStartedAt`) to the time it reached Done (`doneAt`, stamped whether the Factory or a
 * person moved it there), left out when either is missing: for a spec that never started a build,
 * or one an older release finished. Then the counts,
 * leaving out any that is zero: build attempts, review rounds and base updates.
 */
export function doneProgress(
  item:
    | Pick<FactoryItem, "attempts" | "reviews" | "updates" | "firstStartedAt" | "doneAt">
    | undefined,
): LineProgress {
  const from = Date.parse(item?.firstStartedAt ?? "");
  const to = Date.parse(item?.doneAt ?? "");
  const time = Number.isFinite(from) && Number.isFinite(to) && to >= from ? to - from : undefined;
  const total = time === undefined ? undefined : totalTimeText(time);
  const counts = [
    counted(item?.attempts, "attempt", "attempts"),
    counted(item?.reviews, "review", "reviews"),
    counted(item?.updates, "base update", "base updates"),
  ].filter((part): part is string => part !== undefined);
  const caption = [...(total ? [total] : []), ...counts].join(" · ");
  const label = `Done: step 1 of 1${total ? `, in ${total}` : ""}${counts.length ? `, ${counts.join(" · ")}` : ""}`;
  return {
    segments: [{ key: "done", name: "Done", state: "done" }],
    ...(caption ? { caption } : {}),
    label,
  };
}
