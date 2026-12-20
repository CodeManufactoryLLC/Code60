import {
  FACTORY_WAITING_FOR_SLOT,
  type FactoryItem,
  type FactorySettings,
  type ProjectTask,
  type WorkflowRecord,
} from "../../../bridge/index.js";
import {
  holderWaitingText,
  messageAgeText,
  WAITING_ON_WORK_OWNER,
  workflowWaitingText,
} from "../../kit.js";
import {
  conditionsLabel,
  type LineProgress,
  type LineSegment,
  type SegmentState,
} from "./factory-line-progress.js";

/** What the Factory does now for a spec in In review, as the caption says it. */
const REVIEWING = "Reviewing";
const POSTING = "Posting findings";
const REPAIRING = "Repairing";
const WAITING_FOR_MERGE = "Waiting for merge";
const MERGING = "Merging";

type ReviewItem = Pick<
  FactoryItem,
  | "stage"
  | "note"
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

/** The workflow that asked a question, as far as the badge reads it. */
type Waiting = Pick<WorkflowRecord, "origin" | "owner" | "escalations">;

/**
 * Who holds the question a spec's workflow asked, and when it moves on (REQ-4.7), from the
 * escalations saved on that workflow. Until the workflow is read it names the Work Owner, who
 * gets a build's question first.
 */
const askedBadge = (asking: Waiting | undefined): string =>
  asking ? workflowWaitingText(asking) : WAITING_ON_WORK_OWNER;

/**
 * A spec's conditions in In review: each review round it has run so far (a Review and, when the
 * reviewer asked for changes, a Repair), then Approved, and Up to date with its base branch while
 * the Factory brings the branch up to date. Rounds not run are not drawn: the round budget is in
 * the caption. The pie fills when the reviewer approved and nothing more runs, which is when the
 * spec may be merged; the merge itself belongs to Deploying's gate. While the spec's workflow
 * waits on its Work Owner, the condition it stopped at waits instead and a badge says so.
 */
export function reviewProgress(
  item: ReviewItem,
  settings: Pick<FactorySettings, "maxReviews">,
  asking?: Waiting | undefined,
): LineProgress {
  const finished = item.reviews ?? 0;
  const allowed = Math.max(1, (settings.maxReviews ?? 0) + (item.extraReviews ?? 0), finished);
  const approved = item.stage === "merge" || item.stage === "deploy";
  // Posting findings comes before the stage moves on to the repair.
  const reviewing =
    item.stage === "review" && !item.updating && !item.commenting && !item.repairing;
  const repairing =
    !reviewing &&
    !item.updating &&
    (item.stage === "repair" || !!item.repairing || !!item.commenting);
  const waitingForSlot =
    item.stage === "repair" &&
    !item.repairing &&
    !item.asked &&
    item.note === FACTORY_WAITING_FOR_SLOT;
  const held = (state: SegmentState): SegmentState => {
    if (state !== "working") return state;
    return item.asked ? "waiting" : waitingForSlot ? "held" : state;
  };
  const segments: LineSegment[] = [];
  for (let round = 1; round <= finished; round++) {
    segments.push({ key: `review-${round}`, name: `Review ${round}`, state: "done" });
    // A round the reviewer did not approve had a repair: done once the next round started, at
    // work while it runs. The last round has none when it approved.
    const last = round === finished;
    if (!last || repairing || reviewing)
      segments.push({
        key: `repair-${round}`,
        name: `Repair ${round}`,
        state: last && repairing ? held("working") : "done",
      });
  }
  if (reviewing)
    segments.push({
      key: `review-${finished + 1}`,
      name: `Review ${finished + 1}`,
      state: held("working"),
    });
  if (item.updating || (item.updates ?? 0) > 0)
    segments.push({
      key: "base",
      name: "Up to date with base",
      state: held(item.updating ? "working" : "done"),
    });
  segments.push({
    key: "approved",
    name: "Approved",
    state: approved && !item.updating && !repairing ? "done" : "empty",
  });
  const merge = approved && !item.updating ? mergeState(item) : undefined;
  const activity =
    item.asked || waitingForSlot
      ? undefined
      : reviewing
        ? REVIEWING
        : item.updating
          ? `Base update ${baseUpdate(item)}`
          : item.commenting
            ? POSTING
            : repairing
              ? REPAIRING
              : merge === "waiting"
                ? WAITING_FOR_MERGE
                : merge === "working"
                  ? MERGING
                  : undefined;
  const round =
    settings.maxReviews === null
      ? `Round ${Math.max(1, finished + Number(reviewing))}`
      : `Round ${Math.min(reviewing ? finished + 1 : Math.max(1, finished), allowed)} of up to ${allowed}`;
  return {
    segments,
    ...(waitingForSlot ? { blocked: FACTORY_WAITING_FOR_SLOT } : {}),
    caption: activity ? `${round}, ${activity}` : round,
    ...(item.asked ? { badge: askedBadge(asking) } : {}),
    label: `${conditionsLabel("In review", segments)}, ${round.toLowerCase()}`,
  };
}

/**
 * The base update under way, from 1. Git merges the base branch with the stage still at merge;
 * the count goes up once that is done, while the Factory repairs and pushes it.
 */
function baseUpdate(item: Pick<FactoryItem, "stage" | "updates">): number {
  const updates = item.updates ?? 0;
  const under = item.stage === "merge" ? updates + 1 : Math.max(1, updates);
  return under;
}

/**
 * Who merges an approved spec. Deploying's gate decides: while it holds the spec, the host sets
 * `heldFor` and the spec waits for a person's play or a merge on GitHub; otherwise the Factory
 * merges.
 */
function mergeState(item: ReviewItem): "working" | "waiting" {
  if (item.merging || item.mergeAsked) return "working";
  return item.heldFor === "factory-deploying" ? "waiting" : "working";
}

/**
 * A spec in Needs attention keeps its stage's conditions, with the first one not met marked failed
 * (or a failed Stopped condition when every one was met). The caption says how long ago it
 * stopped and the badge who holds the stop now; play continues it, which is repair work, not an
 * advance.
 */
export function attentionProgress(
  base: LineProgress | undefined,
  item: Pick<FactoryItem, "asked" | "escalation"> | undefined,
  task: Pick<ProjectTask, "updatedAt">,
  now: number,
  asking?: Waiting | undefined,
): LineProgress {
  const segments = [...(base?.segments ?? [])];
  const blocking = segments.findIndex((segment) => segment.state !== "done");
  if (blocking < 0) segments.push({ key: "stopped", name: "Stopped", state: "failed" });
  else segments[blocking] = { ...(segments[blocking] as LineSegment), state: "failed" };
  const at = Date.parse(task.updatedAt);
  const caption = Number.isFinite(at) ? `Stopped ${messageAgeText(at, now)}` : "Stopped";
  const blocked = segments.find((segment) => segment.state === "failed")?.name ?? "Stopped";
  // Who holds the stop now and when it moves on (REQ-4.7); a waiting question's owner otherwise.
  const badge = item?.escalation
    ? holderWaitingText(item.escalation)
    : item?.asked
      ? askedBadge(asking)
      : "";
  return {
    segments,
    caption,
    ...(badge ? { badge } : {}),
    label: `Needs attention: stopped at ${blocked}`,
    ticks: true,
  };
}
