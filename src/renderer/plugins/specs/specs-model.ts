import {
  canApproveSpecStep,
  canWriteSpecStep,
  currentSpecStep,
  SPEC_LANES,
  SPEC_REQUIREMENT_STATE_LABELS,
  SPEC_STEP_LABELS,
  SPEC_STEPS,
  type Spec,
  type SpecPlan,
  type SpecPlanTask,
  type SpecRequirement,
  type SpecRequirementState,
  type SpecStep,
  type SpecSteps,
  specOpenQuestions,
  specRequirementState,
  specStepCoverage,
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

/** "REQ-1", "REQ-1 and REQ-2", "REQ-1, REQ-2 and REQ-3". */
const listed = (items: readonly string[]): string =>
  items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

type SpecContent = Pick<Spec, "requirements" | "design" | "plan">;

/**
 * Warnings for a step: open questions left in the requirements, and for a written design or plan,
 * active requirements it does not cover and retired ones it still names. They inform the person
 * and never block Approve.
 */
export function coverageWarnings(spec: SpecContent, step: SpecStep): string[] {
  if (step === "requirements") {
    const open = specOpenQuestions(spec.requirements);
    return open.length
      ? [
          `${listed(open)} ${open.length === 1 ? "is still an open question" : "are still open questions"}. Answer ${open.length === 1 ? "it" : "them"} in the chat before you approve.`,
        ]
      : [];
  }
  const coverage = specStepCoverage(spec, step);
  if (!coverage) return [];
  const warnings: string[] = [];
  if (coverage.uncovered.length)
    warnings.push(
      step === "design"
        ? `No design section covers ${listed(coverage.uncovered)}.`
        : `No plan task delivers ${listed(coverage.uncovered)}.`,
    );
  if (coverage.retired.length)
    warnings.push(
      `The ${step} still names ${listed(coverage.retired)}, which ${coverage.retired.length === 1 ? "is" : "are"} retired.`,
    );
  return warnings;
}

export interface RequirementRow {
  requirement: SpecRequirement;
  state: SpecRequirementState;
  /** The state's label, for a requirement that is not active. */
  stateLabel: string | undefined;
  /** "Not in design" and "Not in plan", for an active requirement a written step leaves out. */
  gaps: string[];
  /** The requirements this one depends on, each marked when it is still an open question. */
  dependsOn: string[];
}

/** The requirements table's rows, with each requirement's state and where it is not covered. */
export function requirementRows(spec: SpecContent): RequirementRow[] {
  const missing = (step: "design" | "plan") =>
    new Set(specStepCoverage(spec, step)?.uncovered ?? []);
  const design = missing("design");
  const plan = missing("plan");
  const open = new Set(specOpenQuestions(spec.requirements));
  return spec.requirements.map((requirement) => {
    const state = specRequirementState(requirement);
    return {
      requirement,
      state,
      stateLabel: state === "active" ? undefined : SPEC_REQUIREMENT_STATE_LABELS[state],
      gaps: [
        ...(design.has(requirement.id) ? ["Not in design"] : []),
        ...(plan.has(requirement.id) ? ["Not in plan"] : []),
      ],
      dependsOn: (requirement.dependsOn ?? []).map((id) =>
        open.has(id) ? `${id} (open question)` : id,
      ),
    };
  });
}

export interface PlanGrid {
  lanes: string[];
  /** The stages' names, in plan order. */
  stages: string[];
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
    stages: plan.stages.map((stage) => stage.name),
    cells: lanes.map((lane) =>
      plan.stages.map((stage) => stage.tasks.filter((task) => task.lane === lane)),
    ),
  };
}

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
