import {
  canApproveSpecStep,
  canWriteSpecStep,
  currentSpecStep,
  SPEC_LANES,
  SPEC_STEP_LABELS,
  SPEC_STEPS,
  type SpecPlan,
  type SpecPlanTask,
  type SpecStep,
  type SpecSteps,
} from "../../../bridge/index.js";

/**
 * How one step shows in the tracker: approved steps fill their bar, the current step fills half,
 * and later steps stay empty.
 */
type TrackerState = "approved" | "current" | "later";

export interface TrackerStep {
  step: SpecStep;
  label: string;
  number: number;
  state: TrackerState;
  /** An earlier step was saved after this one was written. */
  outdated: boolean;
}

export function trackerSteps(steps: SpecSteps): TrackerStep[] {
  const current = currentSpecStep(steps);
  return SPEC_STEPS.map((step, index) => ({
    step,
    label: SPEC_STEP_LABELS[step],
    number: index + 1,
    state: steps[step].status === "approved" ? "approved" : step === current ? "current" : "later",
    outdated: steps[step].outdated === true,
  }));
}

/** The step the page opens on: the one that waits on the person or the chat. */
export function openingStep(steps: SpecSteps): SpecStep {
  return currentSpecStep(steps) ?? "plan";
}

export type StepNote =
  | { kind: "approve" }
  | { kind: "approved" }
  | { kind: "write" }
  | { kind: "text"; text: string };

/**
 * What the panel shows beside a step: Approve for a draft, Write for the next step the chat may
 * write, a short note, or nothing for an approved step.
 */
export function stepNote(steps: SpecSteps, step: SpecStep): StepNote {
  const state = steps[step];
  if (state.status === "approved") return { kind: "approved" };
  if (state.status === "empty")
    return canWriteSpecStep(steps, step)
      ? { kind: "write" }
      : { kind: "text", text: "Approve the earlier steps first." };
  if (canApproveSpecStep(steps, step)) return { kind: "approve" };
  return { kind: "text", text: "Approve the earlier steps first." };
}

export interface PlanGrid {
  lanes: string[];
  stages: { name: string; count: number }[];
  /** `cells[lane][stage]`: the lane's tasks in that stage, in plan order. */
  cells: SpecPlanTask[][][];
}

/**
 * Lanes against stages in plan order: letter lanes in letter order, then any older topic lanes in
 * order of first use.
 */
export function planGrid(plan: SpecPlan): PlanGrid {
  const lanes: string[] = [];
  for (const stage of plan.stages)
    for (const task of stage.tasks) if (!lanes.includes(task.lane)) lanes.push(task.lane);
  const rank = (lane: string) => {
    const index = SPEC_LANES.indexOf(lane);
    return index < 0 ? SPEC_LANES.length : index;
  };
  lanes.sort((left, right) => rank(left) - rank(right));
  return {
    lanes,
    stages: plan.stages.map((stage) => ({ name: stage.name, count: stage.tasks.length })),
    cells: lanes.map((lane) =>
      plan.stages.map((stage) => stage.tasks.filter((task) => task.lane === lane)),
    ),
  };
}

export const atOnce = (count: number) => (count === 1 ? "1 task" : `${count} at once`);

export const needsText = (task: SpecPlanTask) =>
  task.needs.length ? `Needs ${task.needs.join(", ")}` : "Can start at once";

/** The tracker's arrow-key movement between steps, wrapping at both ends. */
export function movedStep(step: SpecStep, key: string): SpecStep | undefined {
  const index = SPEC_STEPS.indexOf(step);
  const last = SPEC_STEPS.length - 1;
  const target =
    key === "ArrowRight"
      ? index === last
        ? 0
        : index + 1
      : key === "ArrowLeft"
        ? index === 0
          ? last
          : index - 1
        : key === "Home"
          ? 0
          : key === "End"
            ? last
            : undefined;
  return target === undefined ? undefined : SPEC_STEPS[target];
}
