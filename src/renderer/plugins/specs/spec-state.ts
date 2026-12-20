import {
  type AllProjectTasks,
  actorLabel,
  nextSpecStepToWrite,
  type ProjectSpecSummary,
  type ProjectTask,
  projectTaskStatusName,
  SPEC_STEP_LABELS,
  type SpecSteps,
  specStepsApproved,
} from "../../../bridge/index.js";

type Status = ProjectTask["status"];

/** A spec is a draft while its steps are written and it is approved, before anything builds it. */
const drafting = (status: Status | undefined) => !status || status === "spec" || status === "ready";

/**
 * The spec's one state, in words. While a draft: the next step to write ("Design not written"),
 * then "Needs approval" once all four are written, then "Ready" once it is approved. In the Factory
 * or a run by hand: its stage ("Queued", "Building", "Needs attention", "Done").
 */
export function specState(steps: SpecSteps, status: Status | undefined): string {
  if (!drafting(status) && status) return projectTaskStatusName(status);
  const next = nextSpecStepToWrite(steps);
  if (next) return `${SPEC_STEP_LABELS[next]} not written`;
  return specStepsApproved(steps) ? "Ready" : "Needs approval";
}

/**
 * Who approved the spec, in words: "Approved by you", "Approved by Relay" or "Approved by Code60
 * (factory line)". Undefined before approval, and for a spec approved before Code60 recorded who.
 */
export function specApprover(steps: SpecSteps): string | undefined {
  const by = specStepsApproved(steps) ? steps.requirements.approvedBy : undefined;
  if (!by) return undefined;
  return `Approved by ${by.kind === "person" ? "you" : actorLabel(by)}`;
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
