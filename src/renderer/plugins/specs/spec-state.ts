import {
  type AllProjectTasks,
  canApproveSpecStep,
  currentSpecStep,
  type ProjectSpecSummary,
  type ProjectTask,
  projectTaskStatusName,
  SPEC_STEP_LABELS,
  type SpecStep,
  type SpecSteps,
} from "../../../bridge/index.js";

type Status = ProjectTask["status"];

/** A spec is a draft while its steps are written and approved, before anything builds it. */
const drafting = (status: Status | undefined) => !status || status === "spec" || status === "ready";

/**
 * The spec's one state, in words. While a draft: the next step that needs the person ("Intent
 * not written", "Plan needs approval"), then "Ready" once all four are approved. In the Factory
 * or a run by hand: its stage ("Queued", "Building", "Needs attention", "Done").
 */
export function specState(steps: SpecSteps, status: Status | undefined): string {
  if (!drafting(status) && status) return projectTaskStatusName(status);
  const next = currentSpecStep(steps);
  if (!next) return "Ready";
  const label = SPEC_STEP_LABELS[next];
  return steps[next].status === "empty" ? `${label} not written` : `${label} needs approval`;
}

/**
 * The step a person may approve beside the spec's chat: the next step, while the spec is a draft
 * and that step is written. Approve is the one action the spec offers there.
 */
export function approvableStep(steps: SpecSteps, status: Status | undefined): SpecStep | undefined {
  if (!drafting(status)) return undefined;
  const next = currentSpecStep(steps);
  return next && canApproveSpecStep(steps, next) ? next : undefined;
}

/** Each spec's task status by spec id, from every project's tasks. */
export function specStatuses(all: AllProjectTasks | undefined): ReadonlyMap<string, Status> {
  return new Map(
    (all?.boards ?? []).flatMap((board) =>
      board.tasks.map((task) => [task.specId, task.status] as const),
    ),
  );
}

/** A row of the list of every spec. */
export interface SpecListRow {
  id: string;
  title: string;
  project: string;
  state: string;
  updatedAt: string;
}

/** The list of every spec, newest first, each with its project's name and its one state. */
export function specListRows(
  specs: readonly ProjectSpecSummary[],
  statuses: ReadonlyMap<string, Status>,
  projectName: (projectId: string) => string,
): SpecListRow[] {
  return specs
    .map((spec) => ({
      id: spec.id,
      title: spec.title,
      project: projectName(spec.projectId),
      state: specState(spec.steps, statuses.get(spec.id)),
      updatedAt: spec.updatedAt,
    }))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}
