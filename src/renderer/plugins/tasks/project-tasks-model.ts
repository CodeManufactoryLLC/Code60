import {
  PROJECT_TASK_DESCRIPTION_MAX,
  PROJECT_TASK_MOVE_LABELS,
  PROJECT_TASK_NAME_MAX,
  PROJECT_TASK_STATUS_LIST,
  type ProjectTask,
  type ProjectTaskIdentity,
  type ProjectTaskMove,
  type ProjectTaskStatus,
  type ProjectTaskStatusEntry,
  parseSaveProjectTask,
  projectTaskFieldsSchema,
  projectTaskMoves,
  projectTaskTagKey,
  QUEUE_FROM_STATUS,
  QUEUE_STATUS,
  type SaveProjectTask,
  type SpecContextItemInput,
  specContextProblems,
} from "../../../bridge/index.js";
import { randomId } from "../../kit.js";

/**
 * What the editor changes. A task's status changes only by its spec and by the moves in its
 * menu. The description is only asked for a new task: it becomes the new spec's intent.
 */
interface DraftFields {
  name: string;
  description: string;
  tags: string[];
}
type NewTaskDraft = DraftFields & { creationId: string; context: SpecContextItemInput[] };
export type TaskDraft = NewTaskDraft | (DraftFields & { creationId?: never; context?: [] });
export type TaskDraftProblems = Partial<Record<keyof TaskDraft, string>>;

const ordered = (a: ProjectTask, b: ProjectTask) =>
  a.position - b.position || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/**
 * Each status's tasks in order, keyed by status. Every status has an entry; a task whose status
 * is unknown, as during a stale reload, shows with the first status.
 */
export function tasksByStatus(
  tasks: readonly ProjectTask[],
  statuses: readonly ProjectTaskStatusEntry[] = PROJECT_TASK_STATUS_LIST,
): Record<ProjectTaskStatus, ProjectTask[]> {
  const result = Object.fromEntries(
    statuses.map((entry) => [entry.id, [] as ProjectTask[]]),
  ) as Record<ProjectTaskStatus, ProjectTask[]>;
  const first = statuses[0]?.id;
  for (const task of tasks) {
    const status = Object.hasOwn(result, task.status) ? task.status : first;
    if (status !== undefined) result[status]?.push(task);
  }
  for (const group of Object.values(result)) group.sort(ordered);
  return result;
}

/** The tasks of one status in order; empty for an unknown status. */
export const statusTasks = (
  groups: Record<ProjectTaskStatus, ProjectTask[]>,
  status: ProjectTaskStatus,
): ProjectTask[] => (Object.hasOwn(groups, status) ? (groups[status] ?? []) : []);

/** The Factory's queue in build order: the first task is built next. */
export const queuedTasks = (tasks: readonly ProjectTask[]): ProjectTask[] =>
  statusTasks(tasksByStatus(tasks), QUEUE_STATUS);

const clamp = (value: number, max: number) => Math.min(Math.max(0, value), max);

/**
 * Shows a placement at once, renumbering the affected statuses as the backend does; the
 * backend's returned list replaces it, or the old list is restored.
 */
export function optimisticPlace(
  tasks: readonly ProjectTask[],
  id: string,
  status: ProjectTaskStatus,
  index: number,
): ProjectTask[] {
  const moving = tasks.find((task) => task.id === id);
  if (!moving) return [...tasks];
  const grouped = tasksByStatus(tasks);
  const source = statusTasks(grouped, moving.status).filter((task) => task.id !== id);
  const target = moving.status === status ? source : statusTasks(grouped, status);
  const placed = target.toSpliced(clamp(index, target.length), 0, { ...moving, status });
  const next = new Map<string, Pick<ProjectTask, "status" | "position">>();
  for (const group of moving.status === status ? [placed] : [source, placed])
    group.forEach((task, position) => {
      next.set(task.id, { status: task.status, position });
    });
  return tasks.map((task) => {
    const change = next.get(task.id);
    return change && (change.status !== task.status || change.position !== task.position)
      ? { ...task, ...change }
      : task;
  });
}

/** The index a task has in its group, as placements use. */
export const groupIndex = (group: readonly ProjectTask[], task: Pick<ProjectTask, "id">) =>
  group.findIndex((entry) => entry.id === task.id);

/** True when placing the task at `index` of its group would leave it where it is. */
export function samePlace(
  group: readonly ProjectTask[],
  task: Pick<ProjectTask, "id">,
  index: number,
): boolean {
  const current = groupIndex(group, task);
  return current >= 0 && clamp(index, group.length - 1) === current;
}

export type ReorderKind = "up" | "down" | "top" | "bottom";

/** The index for a reorder within the task's group, or undefined when it can't apply there. */
export function reorderTarget(
  group: readonly ProjectTask[],
  task: Pick<ProjectTask, "id">,
  kind: ReorderKind,
): number | undefined {
  const index = groupIndex(group, task);
  const last = group.length - 1;
  if (index < 0) return undefined;
  if (kind === "up" || kind === "top")
    return index > 0 ? (kind === "up" ? index - 1 : 0) : undefined;
  return index < last ? (kind === "down" ? index + 1 : last) : undefined;
}

/** Allocate once per new draft. Corrections and retries keep the same creation ID. */
export const emptyTaskDraft = (): NewTaskDraft => ({
  name: "",
  description: "",
  tags: [],
  creationId: randomId(),
  context: [],
});

export const taskDraft = (task: ProjectTask): TaskDraft => ({
  name: task.name,
  description: "",
  tags: [...task.tags],
});

const DRAFT_FIELDS = ["name", "description", "tags"] as const;

export function taskDraftProblems(draft: TaskDraft): TaskDraftProblems {
  const { name, description, tags, context } = draft;
  const result = projectTaskFieldsSchema.safeParse({ name, description, tags }, { jitless: true });
  const problems: TaskDraftProblems = {};
  const problem = context && specContextProblems(context);
  if (problem) problems.context = problem;
  if (result.success) return problems;
  for (const issue of result.error.issues) {
    const field = DRAFT_FIELDS.find((name) => name === issue.path[0]);
    if (field && !problems[field]) problems[field] = issue.message;
  }
  return problems;
}

/**
 * Adds the comma-separated tags typed in the tag field: trimmed, without empty entries or tags
 * the task already has (ignoring case). `rest` is what could not be added, left in the field:
 * an invalid tag or tags past the limit.
 */
export function addTags(
  tags: readonly string[],
  input: string,
): { tags: string[]; rest: string; problem?: string } {
  const next = [...tags];
  const left: string[] = [];
  let problem: string | undefined;
  for (const part of input.split(",")) {
    const tag = part.trim();
    if (!tag) continue;
    if (next.some((saved) => projectTaskTagKey(saved) === projectTaskTagKey(tag))) continue;
    const checked = projectTaskFieldsSchema.shape.tags.safeParse([...next, tag], {
      jitless: true,
    });
    if (checked.success) next.push(tag);
    else {
      left.push(tag);
      problem ??= checked.error.issues[0]?.message;
    }
  }
  return { tags: next, rest: left.join(", "), ...(problem ? { problem } : {}) };
}

/** Every tag used in the project, once each (first spelling wins), in alphabetical order. */
export function projectTags(tasks: readonly ProjectTask[]): string[] {
  const seen = new Map<string, string>();
  for (const task of tasks)
    for (const tag of task.tags)
      if (!seen.has(projectTaskTagKey(tag))) seen.set(projectTaskTagKey(tag), tag);
  return [...seen.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

/** Carbon tag colors for custom tags; red is left out so a tag never reads as an error. */
const TAG_COLORS = [
  "blue",
  "cyan",
  "teal",
  "green",
  "purple",
  "magenta",
  "cool-gray",
  "warm-gray",
] as const;
export type TagColor = (typeof TAG_COLORS)[number];

/** The same tag always gets the same color, whatever its case, in every list. */
export function tagColor(tag: string): TagColor {
  let hash = 0;
  for (const character of projectTaskTagKey(tag))
    hash = (hash * 31 + (character.codePointAt(0) ?? 0)) >>> 0;
  return TAG_COLORS[hash % TAG_COLORS.length] ?? "cool-gray";
}

export function taskSaveRequest(
  draft: TaskDraft,
  identity: ProjectTaskIdentity,
  existing?: ProjectTask,
): SaveProjectTask {
  const fields = {
    ...identity,
    name: draft.name,
    // An edit changes the name and tags; only a new task's description seeds its spec.
    description: existing ? "" : draft.description,
    tags: draft.tags,
  };
  if (existing) return { ...fields, id: existing.id, revision: existing.revision };
  // Removing the last attachment after a lost reply must still recover the committed pair.
  if (!draft.context?.length)
    return draft.creationId === undefined ? fields : { ...fields, creationId: draft.creationId };
  return parseSaveProjectTask({ ...fields, context: draft.context, creationId: draft.creationId });
}

/** The issue Make spec reads: its number and title, as the Issues tab lists it. */
export interface IssueRef {
  number: number;
  title: string;
}

/** Line breaks and control characters become spaces, since a spec's name is one line. */
const oneLine = (text: string): string =>
  [...text]
    .map((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127 || code === 0x2028 || code === 0x2029 ? " " : character;
    })
    .join("");

/**
 * Make spec on a GitHub issue: a new spec named for the issue and linked to it. Its intent is the
 * issue's body, cut to the description limit; with no body, the spec takes its title as intent.
 */
export function issueSpecRequest(
  identity: ProjectTaskIdentity,
  issue: IssueRef,
  body: string,
): SaveProjectTask {
  const name = oneLine(issue.title).trim().slice(0, PROJECT_TASK_NAME_MAX).trim();
  return {
    ...identity,
    name: name || `Issue #${issue.number}`,
    description: body.trim().slice(0, PROJECT_TASK_DESCRIPTION_MAX),
    tags: [],
    issue: { number: issue.number },
  };
}

/** The spec Make spec made from issue `number` of the project, if any. */
export const specOfIssue = (
  tasks: readonly ProjectTask[],
  number: number,
): ProjectTask | undefined => tasks.find((task) => task.issue?.number === number);

export interface TaskMenuItem {
  id: string;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  kind: "edit" | "spec" | "queue" | "move" | "reorder" | "delete";
  move?: ProjectTaskMove;
  index?: number;
}

const REORDER_ITEMS: { kind: ReorderKind; label: string }[] = [
  { kind: "up", label: "Move up" },
  { kind: "down", label: "Move down" },
  { kind: "top", label: "Move to top" },
  { kind: "bottom", label: "Move to bottom" },
];

/** Which of the other plugins' actions the page can offer. */
export interface TaskMenuOptions {
  /** Open spec: the Specs plugin is on. */
  spec?: boolean;
  /** Add to Factory queue: the Factory plugin is on. */
  queue?: boolean;
}

/**
 * Grouped menu items: [Edit, Open spec], [Add to Factory queue, Back to Ready, Mark done] as the task's status allows, [Move up, Move down, Move to top, Move to bottom] for
 * a queued task, given the queue, and [Delete]. Reorder items that can't apply are disabled.
 */
export function taskMenuItems(
  task: ProjectTask,
  queue: readonly ProjectTask[] = [],
  options: TaskMenuOptions = {},
): TaskMenuItem[][] {
  const work: TaskMenuItem[] = [
    ...(options.queue && task.status === QUEUE_FROM_STATUS
      ? [
          {
            id: `project-task-queue-${task.id}`,
            label: "Add to Factory queue",
            kind: "queue" as const,
          },
        ]
      : []),
    ...projectTaskMoves(task.status).map(
      (move): TaskMenuItem => ({
        id: `project-task-move-${move}-${task.id}`,
        label: PROJECT_TASK_MOVE_LABELS[move],
        kind: "move",
        move,
      }),
    ),
  ];
  const reorder =
    task.status === QUEUE_STATUS
      ? REORDER_ITEMS.map(({ kind, label }): TaskMenuItem => {
          const index = reorderTarget(queue, task, kind);
          return {
            id: `project-task-${kind}-${task.id}`,
            label,
            kind: "reorder",
            ...(index === undefined ? { disabled: true } : { index }),
          };
        })
      : [];
  return [
    [
      { id: `project-task-edit-${task.id}`, label: "Edit", kind: "edit" },
      ...(options.spec
        ? [{ id: `project-task-spec-${task.id}`, label: "Open spec", kind: "spec" as const }]
        : []),
    ],
    work,
    reorder,
    [{ id: `project-task-delete-${task.id}`, label: "Delete", danger: true, kind: "delete" }],
  ];
}

export interface TaskActionHandlers {
  close(): void;
  edit(task: ProjectTask): void;
  move(task: ProjectTask, to: ProjectTaskMove): void;
  reorder(task: ProjectTask, index: number): void;
  remove(task: ProjectTask): void;
  /** Open spec; absent where the page offers none. */
  spec?(task: ProjectTask): void;
  /** Add to Factory queue; absent where the page offers none. */
  queue?(task: ProjectTask): void;
}

/** A menu action; `places` marks the ones that move the task, so the list can keep its focus. */
export interface TaskAction {
  id: string;
  label: string;
  danger?: boolean;
  disabled: boolean;
  places?: boolean;
  run(): void;
}

/** Grouped menu actions for a row; each closes the menu before acting. */
export function taskActions(
  task: ProjectTask,
  busy: boolean,
  handlers: TaskActionHandlers,
  queue: readonly ProjectTask[] = [],
): TaskAction[][] {
  return taskMenuItems(task, queue, {
    spec: !!handlers.spec,
    queue: !!handlers.queue,
  })
    .filter((group) => group.length > 0)
    .map((group) =>
      group.map((item) => ({
        id: item.id,
        label: item.label,
        ...(item.danger ? { danger: true } : {}),
        ...(item.kind === "move" || item.kind === "reorder" || item.kind === "queue"
          ? { places: true }
          : {}),
        disabled: busy || !!item.disabled,
        run: () => {
          handlers.close();
          if (item.kind === "edit") handlers.edit(task);
          else if (item.kind === "delete") handlers.remove(task);
          else if (item.kind === "spec") handlers.spec?.(task);
          else if (item.kind === "queue") handlers.queue?.(task);
          else if (item.kind === "move" && item.move) handlers.move(task, item.move);
          else if (item.kind === "reorder" && item.index !== undefined)
            handlers.reorder(task, item.index);
        },
      })),
    );
}

/** Live-region text for a successful placement; `index` is zero-based. */
export const placeAnnouncement = (
  task: Pick<ProjectTask, "name">,
  index: number,
  count: number,
  status: string,
) => `Moved ${task.name} to position ${index + 1} of ${count} in ${status}.`;

/** The task the details panel shows, read live so it follows moves and edits. */
export const detailsTask = (
  tasks: readonly ProjectTask[],
  id: string | undefined,
): ProjectTask | undefined => (id ? tasks.find((task) => task.id === id) : undefined);

/** The task the details panel shows, and whether the panel takes focus when it opens. */
export type TaskDetails = { id: string; focus: boolean } | undefined;
export type TaskDetailsEvent =
  | { type: "open"; task: Pick<ProjectTask, "id">; focus: boolean }
  | { type: "close" }
  | { type: "project" }
  | { type: "tasks"; tasks: readonly ProjectTask[]; loaded: boolean };

/**
 * Opening another task switches the panel. Close and a project or database switch close it,
 * and so does a loaded list without the shown task, such as after a delete.
 */
export function taskDetails(state: TaskDetails, event: TaskDetailsEvent): TaskDetails {
  if (event.type === "open") return { id: event.task.id, focus: event.focus };
  if (event.type === "tasks")
    return state && event.loaded && !detailsTask(event.tasks, state.id) ? undefined : state;
  return undefined;
}
