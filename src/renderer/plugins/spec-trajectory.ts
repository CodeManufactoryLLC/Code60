import {
  canApproveSpec,
  type Factory,
  type FactoryItem,
  type ProjectTask,
  SPEC_STEP_LABELS,
  SPEC_STEPS,
  type SpecStep,
  type SpecSteps,
} from "../../bridge/index.js";
import { type FactoryNextPull, factoryNextPull } from "./factory/factory-model.js";

type Status = ProjectTask["status"];

/**
 * A spec's trajectory: the ten stages every spec passes, in order. The Factory line shows one card
 * per stage and an open spec shows one numbered tab per stage, so both read the same way. The
 * first four are the spec's steps as it is written; the rest are its task's statuses.
 */
export const TRAJECTORY = [
  { id: "intent", name: "Intent" },
  { id: "requirements", name: "Requirements" },
  { id: "design", name: "Design" },
  { id: "plan", name: "Plan" },
  { id: "ready", name: "Ready" },
  { id: "factory-queued", name: "Queued" },
  { id: "factory-building", name: "Building" },
  { id: "factory-review", name: "In review" },
  { id: "factory-deploying", name: "Deploying" },
  { id: "done", name: "Done" },
] as const satisfies readonly { id: SpecStep | Status; name: string }[];
export type TrajectoryStage = (typeof TRAJECTORY)[number]["id"];

const STAGE_IDS: readonly string[] = TRAJECTORY.map((stage) => stage.id);
export const isTrajectoryStage = (id: string): id is TrajectoryStage => STAGE_IDS.includes(id);
/** A stage's number on the line and on an open spec's tabs, from 1. */
export const trajectoryNumber = (stage: TrajectoryStage): number => STAGE_IDS.indexOf(stage) + 1;
export const trajectoryName = (stage: TrajectoryStage): string =>
  TRAJECTORY.find((entry) => entry.id === stage)?.name ?? stage;
/** A stage as both pages name it: its number, then its name. */
export const trajectoryLabel = (stage: TrajectoryStage): string =>
  `${trajectoryNumber(stage)} ${trajectoryName(stage)}`;

/** What happens to a spec in each stage, in a sentence or two. */
export const TRAJECTORY_ABOUT: Readonly<Record<TrajectoryStage, string>> = {
  intent: "What the spec is for and why, in plain words.",
  requirements: "What must be true when the work is done, each requirement with an id.",
  design: "How the work will meet the requirements.",
  plan: "The tasks that build the spec, by stage and lane. Approving the spec here makes it Ready.",
  ready: "The spec is approved. It waits for you to add it to the Factory queue.",
  "factory-queued":
    "The spec waits its turn. The Factory builds the first queued spec of a project on its schedule; Pull now starts it sooner.",
  "factory-building": "A workflow builds the spec on a branch of its own and pushes it.",
  "factory-review":
    "The Factory opens a pull request, a reviewer reads it and repairs follow its findings.",
  "factory-deploying":
    "The approved pull request merges and the Factory follows the checks of the merge commit.",
  done: "The work is merged and its checks passed.",
};

/** Where a spec is on its trajectory. */
export interface TrajectoryPlace {
  stage: TrajectoryStage;
  /** The spec needs attention: its work stopped in this stage and waits for a person. */
  stalled: boolean;
  /** A person started the spec's workflow by hand instead of the Factory. */
  byHand: boolean;
}

const STOPPED_STAGE = {
  build: "factory-building",
  review: "factory-review",
  repair: "factory-review",
  merge: "factory-deploying",
  deploy: "factory-deploying",
} as const satisfies Record<NonNullable<FactoryItem["stoppedAt"]>, TrajectoryStage>;

/** The first step that is not written or is out of date; none once all four stand. */
const stepToWrite = (steps: SpecSteps): SpecStep | undefined =>
  SPEC_STEPS.find((step) => steps[step].status === "empty" || steps[step].outdated === true);

/**
 * The stage a spec is in, from its steps, its task's status and its Factory item. While a draft it
 * is on the first step still to write, or on Plan once all four are written and it waits for
 * approval. A spec that needs attention stays on the stage where its work stopped, marked stalled:
 * where the Factory recorded, else where its pull request shows it got to. A run by hand sits on
 * Building. Steps not read yet place a draft on Intent.
 */
export function trajectoryPlace(
  steps: SpecSteps | undefined,
  status: Status | undefined,
  item?: FactoryItem | undefined,
): TrajectoryPlace {
  const at = (stage: TrajectoryStage, flags: Partial<TrajectoryPlace> = {}): TrajectoryPlace => ({
    stage,
    stalled: false,
    byHand: false,
    ...flags,
  });
  switch (status) {
    case undefined:
    case "spec":
      return at(steps ? (stepToWrite(steps) ?? "plan") : "intent");
    case "running":
      return at("factory-building", { byHand: true });
    case "factory-attention": {
      const stopped = item?.stoppedAt
        ? STOPPED_STAGE[item.stoppedAt]
        : item?.mergeCommit
          ? "factory-deploying"
          : item?.pull
            ? "factory-review"
            : "factory-building";
      return at(stopped, { stalled: true });
    }
    default:
      return at(status);
  }
}

/** How a stage stands for a spec at `place`: behind it, where it is, or still ahead. */
export type StageStanding = "done" | "current" | "stalled" | "ahead";
export function stageStanding(stage: TrajectoryStage, place: TrajectoryPlace): StageStanding {
  const here = trajectoryNumber(place.stage);
  const number = trajectoryNumber(stage);
  if (number > here) return "ahead";
  if (number < here) return "done";
  if (place.stalled) return "stalled";
  // Done is the end of the line: a spec there has finished it.
  return stage === "done" ? "done" : "current";
}

/** A stage's standing in a few words, for its tab's title and its panel's first line. */
export function standingWords(stage: TrajectoryStage, place: TrajectoryPlace): string {
  switch (stageStanding(stage, place)) {
    case "done":
      return "Finished";
    case "stalled":
      return "Needs attention: the work stopped here";
    case "current":
      return place.byHand ? "This spec is here, run by hand" : "This spec is here";
    case "ahead":
      return `Not reached yet: this spec is at ${trajectoryLabel(place.stage)}`;
  }
}

/** What the play button does for a spec: its one next step. */
type Advance =
  | { kind: "write"; step: SpecStep }
  | { kind: "approve" }
  | { kind: "queue" }
  | { kind: "pull" }
  | { kind: "continue" };

/** The play button of a spec: what it does when it can advance, and its hover text either way. */
export interface AdvanceOffer {
  /** Absent when the spec cannot advance now; `label` then says why. */
  action?: Advance | undefined;
  label: string;
}

/** Why a queued spec cannot be pulled now; absent when Pull now would start its build. */
export function pullBlock(
  task: Pick<ProjectTask, "id">,
  /** The project's queued specs, first in line first. */
  queued: readonly Pick<ProjectTask, "id" | "name">[],
  next: FactoryNextPull | undefined,
): string | undefined {
  if (!next) return "Reading the Factory";
  if (next.kind === "off") return "The Factory of this project is off";
  if (next.kind === "closed") return "Open the project to build its queue";
  if (next.kind === "busy") return "The Factory is building another spec";
  const first = queued[0];
  if (first && first.id !== task.id) return `Waits behind ${first.name}`;
  return undefined;
}

/** When a project's Factory next pulls, once it is read. */
export const nextPullOf = (
  factory: Factory | undefined,
  open: boolean,
): FactoryNextPull | undefined => (factory ? factoryNextPull(factory, open) : undefined);

const WAITING: Readonly<Partial<Record<TrajectoryStage, string>>> = {
  "factory-building": "The Factory is building it",
  "factory-review": "The Factory is reviewing it",
  "factory-deploying": "The Factory is deploying it",
  done: "Done",
};

/**
 * What play does for a spec at `place`, the same on the Factory line and on the open spec: write
 * the next step, approve a fully written spec, add a Ready spec to the queue, pull a queued spec
 * now, or continue one that needs attention. While the Factory works on the spec, and once it is
 * done, play is off and its text says why.
 */
export function specAdvance(
  place: TrajectoryPlace,
  steps: SpecSteps | undefined,
  /** For a queued spec: why Pull now cannot start it, if anything. */
  pullBlocked?: string | undefined,
): AdvanceOffer {
  if (place.stalled) return { action: { kind: "continue" }, label: "Continue" };
  if (place.byHand) return { label: "Run by hand: follow its workflow" };
  switch (place.stage) {
    case "intent":
    case "requirements":
    case "design":
    case "plan": {
      if (!steps) return { label: "Reading the spec" };
      const step = stepToWrite(steps);
      if (step)
        return {
          action: { kind: "write", step },
          label: `Write ${SPEC_STEP_LABELS[step].toLowerCase()}`,
        };
      return canApproveSpec(steps)
        ? { action: { kind: "approve" }, label: "Approve spec" }
        : { label: "Nothing left to approve" };
    }
    case "ready":
      return { action: { kind: "queue" }, label: "Add to Factory queue" };
    case "factory-queued":
      return pullBlocked ? { label: pullBlocked } : { action: { kind: "pull" }, label: "Pull now" };
    default:
      return { label: WAITING[place.stage] ?? "" };
  }
}
