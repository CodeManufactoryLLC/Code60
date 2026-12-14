import {
  type AllProjectTasks,
  canApproveSpecStep,
  canRunManually,
  currentSpecStep,
  type ProjectSpecSummary,
  type ProjectTask,
  projectTaskMoves,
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

/** What a person can do with an open spec from its header. */
export type SpecAction =
  | "write"
  | "approve"
  | "queue"
  | "run"
  | "open-workflow"
  | "continue"
  | "resync"
  | "back";

/** What the page can offer for the open spec. */
export interface SpecActionInput {
  steps: SpecSteps;
  /** The spec's task status; absent until it is read. */
  status: Status | undefined;
  /** The project's Factory is on. */
  factoryOn: boolean;
  /** The spec has an assistant chat to open. */
  assistant: boolean;
  /** Add to Factory queue is wired. */
  queue: boolean;
  /** Run manually is wired. */
  run: boolean;
  /** Back to Ready is wired. */
  back: boolean;
  /** Continue (a spec in Needs attention goes on from where it stopped) is wired. */
  resume?: boolean;
  /** Resync is possible: steps are outdated and the spec has an assistant. */
  resync: boolean;
  /** The workflow building the spec, the Factory's or one started by hand. */
  workflowId: string | undefined;
}

export interface SpecActions {
  /** The one primary action, or none when nothing applies. */
  primary: SpecAction | undefined;
  /** The overflow menu's actions in order; Delete always follows them. */
  menu: SpecAction[];
}

/**
 * The header's actions for an open spec: one primary action that depends on its state, and the
 * rest in the overflow menu.
 */
export function specActions(input: SpecActionInput): SpecActions {
  const { steps, status } = input;
  const next = currentSpecStep(steps);
  let primary: SpecAction | undefined;
  const secondary: SpecAction[] = [];
  if (drafting(status) && next) {
    if (steps[next].status === "empty") primary = input.assistant ? "write" : undefined;
    else if (canApproveSpecStep(steps, next)) primary = "approve";
  } else if (drafting(status)) {
    const queue: SpecAction | undefined = input.queue ? "queue" : undefined;
    const run: SpecAction | undefined = input.run ? "run" : undefined;
    // The Factory builds it when it is on; otherwise the person runs it. The other stays in the menu.
    const [first, other] = input.factoryOn ? [queue, run] : [run, queue];
    primary = first ?? other;
    if (first && other) secondary.push(other);
  } else if (status) {
    const building = status === "factory-building" || status === "running";
    if (building && input.workflowId) primary = "open-workflow";
    // The Factory goes on with what it holds; whether it holds anything, it says when asked.
    if (status === "factory-attention" && input.resume) primary = "continue";
    if (input.run && canRunManually(status)) secondary.push("run");
  }
  const menu: SpecAction[] = [];
  if (input.resync) menu.push("resync");
  if (input.back && status && projectTaskMoves(status).includes("ready")) menu.push("back");
  menu.push(...secondary);
  if (input.assistant && primary !== "write") menu.push("write");
  return { primary, menu };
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
