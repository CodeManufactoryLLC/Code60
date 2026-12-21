import {
  renderSpecWriteRest,
  renderSpecWriteStep,
  SPEC_LANES,
  SPEC_LIMITS,
  SPEC_REQUIREMENT_STATE_LABELS,
  SPEC_STEP_LABELS,
  SPEC_STEPS,
  type Spec,
  type SpecContextChanges,
  type SpecContextItem,
  type SpecContextItemInput,
  type SpecContextKind,
  type SpecPlan,
  type SpecPlanTask,
  type SpecRequirement,
  type SpecRequirementState,
  type SpecStep,
  type SpecSteps,
  specContextItemSize,
  specOpenQuestions,
  specRequirementState,
  specStepCoverage,
  type WorkflowRecord,
} from "../../../bridge/index.js";
import { workflowWaitingText } from "../../kit.js";

/** "REQ-1", "REQ-1 and REQ-2", "REQ-1, REQ-2 and REQ-3". */
const listed = (items: readonly string[]): string =>
  items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

type SpecContent = Pick<Spec, "requirements" | "design" | "plan">;

/**
 * Warnings for a step: open questions left in the requirements, and for a written design or plan,
 * active requirements it does not cover and retired ones it still names. They inform the person
 * and never block Approve spec.
 */
export function coverageWarnings(spec: SpecContent, step: SpecStep): string[] {
  if (step === "requirements") {
    const open = specOpenQuestions(spec.requirements);
    return open.length
      ? [`Open ${open.length === 1 ? "question" : "questions"}: ${listed(open)}`]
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

/**
 * The steps Generate full spec writes: every step after the Intent that is not written or is out
 * of date, in order. Empty when the rest of the spec is written and up to date.
 */
export function stepsToGenerate(steps: SpecSteps): SpecStep[] {
  return SPEC_STEPS.slice(1).filter(
    (step) => steps[step].status === "empty" || steps[step].outdated === true,
  );
}

/**
 * What a Generate button asks the spec's Work Owner to write: one step, or the rest of the spec.
 */
export type SpecWriteTarget = SpecStep | "rest";

/** The request a Generate button sends, saying when the spec has context. */
export function specWriteRequest(
  spec: { id: string; title: string; steps: SpecSteps; contextItems: number },
  target: SpecWriteTarget,
): string {
  const ask = { specId: spec.id, title: spec.title, contextItems: spec.contextItems };
  const lower = (step: SpecStep) => SPEC_STEP_LABELS[step].toLowerCase();
  return target === "rest"
    ? renderSpecWriteRest(ask, stepsToGenerate(spec.steps).map(lower))
    : renderSpecWriteStep({ ...ask, step: lower(target) });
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

type RunStatus = NonNullable<WorkflowRecord["snapshot"]>["status"];
type RunTaskState = NonNullable<WorkflowRecord["snapshot"]>["tasks"][number]["state"];

const RUN_STATUS_LABELS: Record<Exclude<RunStatus, "needs_input">, string> = {
  running: "Running",
  pausing: "Pausing",
  paused: "Paused",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

const RUN_TASK_LABELS: Record<RunTaskState, string> = {
  pending: "Waiting",
  pausing: "Pausing",
  paused: "Paused",
  implementing: "Working",
  verifying: "Verifying",
  repairing: "Repairing",
  needs_input: "Waiting for an answer",
  accepted: "Accepted",
  failed: "Failed",
  cancelled: "Cancelled",
};

/** How the workflow that runs a spec's plan stands, for the Plan section. */
export interface PlanRunView {
  /** The workflow's state in words. */
  status: string;
  /** No more work will happen in this workflow, so the plan may be run again. */
  ended: boolean;
  /** Each plan task's state by task id; a task the workflow does not have is absent. */
  tasks: ReadonlyMap<string, { state: RunTaskState; label: string }>;
}

export function planRunView(record: WorkflowRecord): PlanRunView {
  const snapshot = record.snapshot;
  const tasks = new Map<string, { state: RunTaskState; label: string }>();
  for (const [index, task] of record.definition.tasks.entries()) {
    if (!task.id) continue;
    const state = snapshot?.tasks.find((row) => row.index === index)?.state ?? "pending";
    tasks.set(task.id, { state, label: RUN_TASK_LABELS[state] });
  }
  return {
    status: !snapshot
      ? "Starting"
      : snapshot.status === "needs_input"
        ? workflowWaitingText(record)
        : RUN_STATUS_LABELS[snapshot.status],
    ended: !!snapshot && ["completed", "failed", "cancelled"].includes(snapshot.status),
    tasks,
  };
}

export type PlanRunState =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; value: PlanRunView };

/** How often the Plan section reads a workflow that is still working. */
export const PLAN_RUN_POLL_MS = 3_000;

/**
 * Reads the workflow now and again while it works, reporting each answer. A failed read or an
 * ended workflow stops the reading. Returns the way to stop.
 */
export function followPlanRun(
  read: () => Promise<{ record: WorkflowRecord }>,
  report: (run: PlanRunState) => void,
  timers: Pick<typeof globalThis, "setTimeout" | "clearTimeout"> = globalThis,
): () => void {
  let live = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const load = async () => {
    let run: PlanRunState;
    try {
      run = { state: "ready", value: planRunView((await read()).record) };
    } catch (cause) {
      run = {
        state: "failed",
        error:
          cause instanceof Error && cause.message ? cause.message : "It may have been deleted.",
      };
    }
    if (!live) return;
    report(run);
    if (run.state === "ready" && !run.value.ended)
      timer = timers.setTimeout(() => void load(), PLAN_RUN_POLL_MS);
  };
  void load();
  return () => {
    live = false;
    timers.clearTimeout(timer);
  };
}

/** "1 character", "20,000 characters" for a note or a file; nothing for a link. */
export function contextSize(item: SpecContextItem): string | undefined {
  if (item.fileOnly) return "Open in Files";
  if (item.kind === "link") return undefined;
  const size = specContextItemSize(item);
  return `${size.toLocaleString("en-US")} ${size === 1 ? "character" : "characters"}`;
}

/** The Note dialog's live count against the item limit: "120 / 20,000 characters". */
export const noteCount = (text: string): string =>
  `${text.length.toLocaleString("en-US")} / ${SPEC_LIMITS.contextItem.toLocaleString("en-US")} characters`;

export type ContextAction = "edit" | "refresh" | "open" | "remove";

const CONTEXT_ACTIONS: Record<SpecContextKind, ContextAction[]> = {
  note: ["edit", "remove"],
  file: ["refresh", "remove"],
  link: ["edit", "open", "remove"],
};

export const CONTEXT_ACTION_LABELS: Record<ContextAction, string> = {
  edit: "Edit",
  refresh: "Refresh",
  open: "Open",
  remove: "Remove",
};

export const CONTEXT_KIND_LABELS: Record<SpecContextKind, string> = {
  note: "Note",
  file: "File",
  link: "Link",
};

export interface ContextRow {
  item: SpecContextItem;
  /** The note's title, the file's path, or the link's label or address. */
  name: string;
  /** Characters, for a note or a file. */
  size: string | undefined;
  /** When a file's text was copied. */
  copiedAt: string | undefined;
  actions: ContextAction[];
}

/** HTML collapses whitespace. Quote escaped paths and distinguish a literal space symbol. */
export function contextPathLabel(path: string): string {
  if (!/(^|\/) | (\/|$)| {2}|[^\S ]|["\\]/u.test(path)) return path;
  return JSON.stringify(path)
    .replaceAll("␠", "\\u2420")
    .replaceAll(" ", "␠")
    .replace(/\s/gu, (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
}

/** The Context panel's rows, in the order the person added them. */
export function contextRows(context: readonly SpecContextItem[]): ContextRow[] {
  return context.map((item) => ({
    item,
    name:
      item.kind === "note"
        ? item.title
        : item.kind === "file"
          ? contextPathLabel(item.path)
          : (item.label ?? (item.fileOnly ? (item.fileName ?? "Link") : item.url)),
    size: contextSize(item),
    copiedAt: item.kind === "file" ? item.copiedAt : undefined,
    actions: item.fileOnly && item.kind !== "file" ? ["remove"] : CONTEXT_ACTIONS[item.kind],
  }));
}

/** A Note, File or Link dialog's fields; `itemId` marks an edit of a saved item. */
export type ContextDraft =
  | { kind: "note"; itemId?: string | undefined; title: string; text: string }
  | { kind: "file"; path: string }
  | { kind: "link"; itemId?: string | undefined; url: string; label: string };

export function newContextDraft(kind: SpecContextKind): ContextDraft {
  if (kind === "note") return { kind, title: "", text: "" };
  if (kind === "file") return { kind, path: "" };
  return { kind, url: "", label: "" };
}

/** The Edit dialog's fields for a saved note or link. Files change only by Refresh. */
export function editContextDraft(item: SpecContextItem): ContextDraft | undefined {
  if (item.fileOnly) return undefined;
  if (item.kind === "note")
    return { kind: "note", itemId: item.id, title: item.title, text: item.text };
  if (item.kind === "link")
    return { kind: "link", itemId: item.id, url: item.url, label: item.label ?? "" };
  return undefined;
}

export type ContextSave =
  | { action: "add"; item: SpecContextItemInput }
  | { action: "update"; itemId: string; changes: SpecContextChanges };

/**
 * What a dialog saves: a new item, or the fields that changed on a saved one. Undefined while a
 * required field is empty, or when an edit changes nothing. The host checks the rest.
 */
export function contextSave(draft: ContextDraft, saved?: SpecContextItem): ContextSave | undefined {
  if (draft.kind === "file") {
    // Spaces are part of the native path and may select a different file.
    const { path } = draft;
    return path ? { action: "add", item: { kind: "file", path } } : undefined;
  }
  if (draft.kind === "note") {
    const title = draft.title.trim();
    if (!title || !draft.text.trim()) return undefined;
    if (!draft.itemId) return { action: "add", item: { kind: "note", title, text: draft.text } };
    const before = saved?.kind === "note" ? saved : undefined;
    const changes = {
      ...(title !== before?.title ? { title } : {}),
      ...(draft.text !== before?.text ? { text: draft.text } : {}),
    };
    return Object.keys(changes).length
      ? { action: "update", itemId: draft.itemId, changes: { kind: "note", ...changes } }
      : undefined;
  }
  const url = draft.url.trim();
  const label = draft.label.trim();
  if (!url) return undefined;
  if (!draft.itemId)
    return { action: "add", item: { kind: "link", url, ...(label ? { label } : {}) } };
  const before = saved?.kind === "link" ? saved : undefined;
  const changes = {
    ...(url !== before?.url ? { url } : {}),
    ...(label !== (before?.label ?? "") ? { label: label || null } : {}),
  };
  return Object.keys(changes).length
    ? { action: "update", itemId: draft.itemId, changes: { kind: "link", ...changes } }
    : undefined;
}
