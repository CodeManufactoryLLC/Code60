import {
  FACTORY_WAITING_FOR_SLOT,
  type FactoryItem,
  type FactorySettings,
  OUTCOME_STEPS,
  SPEC_STEP_LABELS,
  type SpecStep,
  type SpecSteps,
  type WorkflowRecord,
} from "../../../bridge/index.js";
import {
  type WorkflowStageStatus,
  workflowStages,
  workflowWaitingText,
  workflowWaitsForAnswer,
} from "../../kit.js";
import type { LineRow } from "./factory-line.js";
import {
  conditionsLabel,
  type LineProgress,
  type LineSegment,
  type SegmentState,
} from "./factory-line-progress.js";
import type { LinePull } from "./factory-line-pull.js";
import { countdown, nextPullAt } from "./factory-model.js";

/**
 * The conditions of the stages before review: each Draft step (written), Ready (approved), Queued
 * (Pull now may start the build) and Building (the workflow's tasks).
 */

/** Whether a step is written and current. */
const written = (step: SpecSteps[SpecStep]): boolean =>
  step.status !== "empty" && step.outdated !== true;

/**
 * A draft's conditions in its column: its steps up to and including the column's step, each done
 * once written. A spec sits on the first step still to write, so the steps before are written; it
 * leaves the column when the column's step is written, the moment the pie fills. On Plan, all four
 * written fills the pie and play approves the spec. `writing` names the step the Work Owner was asked to
 * write, which shows as at work.
 */
export function draftProgress(
  steps: SpecSteps,
  _column: SpecStep,
  writing?: SpecStep | undefined,
): LineProgress {
  const segments = OUTCOME_STEPS.map(
    (step): LineSegment => ({
      key: step,
      name: `${SPEC_STEP_LABELS[step]} written`,
      state: written(steps[step])
        ? "done"
        : steps[step].outdated
          ? "outdated"
          : step === writing
            ? "working"
            : "empty",
    }),
  );
  return { segments, label: conditionsLabel("Draft", segments) };
}

/** A Ready spec's conditions: its approved outcome. */
export function readyProgress(steps: SpecSteps): LineProgress {
  const segments = OUTCOME_STEPS.map(
    (step): LineSegment => ({
      key: step,
      name: `${SPEC_STEP_LABELS[step]} approved`,
      state: steps[step].status === "approved" && !steps[step].outdated ? "done" : "empty",
    }),
  );
  return { segments, label: conditionsLabel("Ready", segments) };
}

/** Whether every one of a spec's steps is approved. */
const specApproved = (steps: SpecSteps): boolean =>
  OUTCOME_STEPS.every((step) => steps[step].status === "approved");

/**
 * The Draft count beside the Intent card's name: how many of the Draft specs, Intent to Plan, are
 * approved, out of all of them. A spec whose steps are not read yet counts as not approved.
 */
export function draftCount(rows: readonly Pick<LineRow, "steps">[]): string {
  const approved = rows.filter((row) => row.steps && specApproved(row.steps)).length;
  return `${approved} of ${rows.length} approved`;
}

/**
 * A queued spec's conditions, the same ones Pull now checks: its project's Factory is on, its
 * project is open, the Factory has room to build, and the spec is first in line. The pie fills
 * exactly when Pull now may start the build. The place in line and when the system next pulls
 * go in the caption. None while the spec is not in `pull`.
 */
export function queuedProgress(
  row: Pick<LineRow, "specId">,
  pull: LinePull,
  now: number,
  {
    building,
  }: {
    /** The title of the spec the project builds now, if known. */
    building?: string | undefined;
  } = {},
): LineProgress | undefined {
  const index = pull.queued.findIndex((queued) => queued.specId === row.specId);
  if (index < 0) return undefined;
  const { next } = pull;
  const on = next.kind !== "off";
  const open = on && next.kind !== "closed";
  const segments: LineSegment[] = [
    { key: "on", name: "Factory on", state: on ? "done" : "waiting" },
    { key: "open", name: "Project open", state: open ? "done" : on ? "waiting" : "empty" },
    {
      key: "room",
      name: "Room to build",
      state: !open ? "empty" : next.kind === "busy" ? "held" : "done",
    },
    { key: "first", name: "First in line", state: index === 0 ? "done" : "held" },
  ];
  const place = `${index + 1} of ${pull.queued.length}`;
  const words = queuedWords(pull, now, index === 0, building);
  return {
    segments,
    ...(next.kind === "busy" ? { blocked: FACTORY_WAITING_FOR_SLOT } : {}),
    caption: words ? `${place}, ${words}` : place,
    label: `${conditionsLabel("Queued", segments)}, ${place} in line`,
    ...(next.kind === "waiting" && index === 0 ? { ticks: true } : {}),
  };
}

/** What the first queued spec waits for, in the Queued timer's words; nothing for the rest. */
function queuedWords(
  { next }: LinePull,
  now: number,
  first: boolean,
  building: string | undefined,
): string | undefined {
  switch (next.kind) {
    case "off":
      return "Factory off";
    case "closed":
      return "Project closed";
    case "busy":
      return first ? (building ? `Waiting for ${building}` : "Waiting for a build") : undefined;
    case "manual":
      return first ? "Pulled by hand" : undefined;
    case "full":
      return first ? "Building is full" : undefined;
    case "waiting": {
      if (!first) return undefined;
      const at = nextPullAt(next, now);
      return at === undefined
        ? "Next pull soon"
        : `Next pull in ${countdown(Math.max(0, at - now))}`;
    }
  }
}

const TASK_STATE: Record<WorkflowStageStatus, SegmentState> = {
  accepted: "done",
  active: "working",
  paused: "waiting",
  failed: "failed",
  cancelled: "failed",
  pending: "empty",
};

/** The share of the time budget past which the caption warns. */
const BUILD_WARN_AT = 0.8;

/**
 * A building spec's conditions: each task of its workflow accepted. Before the workflow is read,
 * one Build condition stands for them, done once the Factory holds the spec for review. The
 * caption counts the attempt and the minutes used of the Factory's budget, and warns past 80%.
 * While the workflow waits for an answer, a badge says what it waits on.
 */
export function buildingProgress(
  item: Pick<FactoryItem, "attempts" | "startedAt" | "heldFor">,
  settings: Pick<FactorySettings, "maxAttempts" | "maxMinutes">,
  now: number,
  run?: WorkflowRecord | undefined,
): LineProgress {
  const built = item.heldFor === "factory-review";
  const tasks = run ? workflowStages(run) : [];
  const segments: LineSegment[] =
    tasks.length > 0
      ? tasks.map((task) => ({
          key: `task-${task.index}`,
          name: task.name,
          state: built ? "done" : TASK_STATE[task.status],
        }))
      : [{ key: "build", name: "Build", state: built ? "done" : "working" }];
  const attempt = settings.maxAttempts
    ? `Attempt ${item.attempts ?? 1} of ${settings.maxAttempts}`
    : `Build ${item.attempts ?? 1}`;
  const started = item.startedAt ? Date.parse(item.startedAt) : Number.NaN;
  const label = conditionsLabel("Building", segments);
  const badge = run && !built && workflowWaitsForAnswer(run) ? workflowWaitingText(run) : "";
  const waiting = badge ? { badge } : {};
  const budget = run?.snapshot?.budget;
  if (budget) {
    const minutes = Math.ceil(budget.remainingMs / 60000);
    const caption = `${minutes} agent-min left`;
    return { segments, caption, label: `${label}, ${caption}`, ...waiting };
  }
  if (Number.isNaN(started) || built) return { segments, caption: attempt, label, ...waiting };
  const used = Math.max(0, now - started);
  const share = used / (settings.maxMinutes * 60_000);
  const minutes = Math.floor(used / 60_000);
  return {
    segments,
    caption: `${attempt}, ${minutes} of ${settings.maxMinutes} min`,
    label: `${label}, ${minutes} of ${settings.maxMinutes} minutes used`,
    ticks: true,
    ...(share > BUILD_WARN_AT ? { warn: true } : {}),
    ...waiting,
  };
}

/** Whether a progress counts time, so it is drawn again each second. */
export const progressTicks = (progress: LineProgress | undefined): boolean =>
  !!progress?.ticks ||
  !!progress?.segments.some((segment) => segment.fill !== undefined && segment.state === "working");

/** Whether a progress's caption warns. */
export const progressWarns = (progress: LineProgress | undefined): boolean => !!progress?.warn;
