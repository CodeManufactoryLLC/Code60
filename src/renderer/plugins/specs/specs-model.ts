import {
  canApproveSpecStep,
  canWriteSpecStep,
  currentSpecStep,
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
}

export function trackerSteps(steps: SpecSteps): TrackerStep[] {
  const current = currentSpecStep(steps);
  return SPEC_STEPS.map((step, index) => ({
    step,
    label: SPEC_STEP_LABELS[step],
    number: index + 1,
    state: steps[step].status === "approved" ? "approved" : step === current ? "current" : "later",
  }));
}

function approvedCount(steps: SpecSteps): number {
  return SPEC_STEPS.filter((step) => steps[step].status === "approved").length;
}

/** One line under the spec title: how far the spec is and what waits on the person. */
export function specProgress(steps: SpecSteps): string {
  const done = `${approvedCount(steps)} of ${SPEC_STEPS.length} steps approved.`;
  const current = currentSpecStep(steps);
  if (current === null) return done;
  const label = SPEC_STEP_LABELS[current];
  return steps[current].status === "draft"
    ? `${done} ${label} needs your review.`
    : `${done} Waiting for the chat to write ${label.toLowerCase()}.`;
}

/** The step the page opens on: the one that waits on the person or the chat. */
export function openingStep(steps: SpecSteps): SpecStep {
  return currentSpecStep(steps) ?? "plan";
}

export type StepNote =
  | { kind: "approve" }
  | { kind: "approved"; at: string | undefined }
  | { kind: "write" }
  | { kind: "text"; text: string };

/**
 * What the panel shows beside a step: Approve for a draft, the approval time, Write for the next
 * step the chat may write, or a short note.
 */
export function stepNote(steps: SpecSteps, step: SpecStep): StepNote {
  const state = steps[step];
  if (state.status === "approved") return { kind: "approved", at: state.approvedAt };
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

/** Lanes in order of first use, against stages in plan order. */
export function planGrid(plan: SpecPlan): PlanGrid {
  const lanes: string[] = [];
  for (const stage of plan.stages)
    for (const task of stage.tasks) if (!lanes.includes(task.lane)) lanes.push(task.lane);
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
