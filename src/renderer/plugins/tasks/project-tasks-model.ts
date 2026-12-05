import {
  type OpenProject,
  PROJECT_TASK_STATUS_LABELS,
  PROJECT_TASK_STATUSES,
  type ProjectEntry,
  type ProjectTask,
  type ProjectTaskIdentity,
  type ProjectTaskStatus,
  projectTaskFieldsSchema,
  type SaveProjectTask,
} from "../../../bridge/index.js";

export type TaskView = "board" | "list";
export const TASK_VIEW_STORAGE_KEY = "code60.projectTasks.view";
/** Drag payload type, so the board ignores unrelated drops such as files or text. */
export const TASK_DRAG_TYPE = "application/x-code60-project-task";

export interface TaskDraft {
  name: string;
  description: string;
  status: ProjectTaskStatus;
}
export type TaskDraftProblems = Partial<Record<keyof TaskDraft, string>>;

/** The folder name of a project path, for compact labels. Separators of every host are accepted. */
export function projectLabel(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1) || path;
}

/** A project whose tasks the page can show: an open project, or a recent one that is not open. */
export interface TaskProject {
  key: string;
  path: string;
  /** Set for open projects, which are addressed by id. */
  projectId?: string;
  active: boolean;
}

/** Open projects first, then recent projects that are not open, newest first, without repeats. */
export function taskProjects(
  open: readonly OpenProject[],
  recent: readonly ProjectEntry[],
): TaskProject[] {
  const opened = open.map((project) => ({
    key: `open:${project.id}`,
    path: project.path,
    projectId: project.id,
    active: project.active,
  }));
  const seen = new Set(opened.map((project) => project.path));
  const recents: TaskProject[] = [];
  for (const entry of recent) {
    if (seen.has(entry.path)) continue;
    seen.add(entry.path);
    recents.push({ key: `recent:${entry.path}`, path: entry.path, active: false });
  }
  return [...opened, ...recents];
}

/** The chosen project while it is listed, otherwise the active one, otherwise the first. */
export function selectedTaskProject(
  projects: readonly TaskProject[],
  chosen: string | undefined,
): TaskProject | undefined {
  return (
    projects.find((project) => project.key === chosen) ??
    projects.find((project) => project.active) ??
    projects[0]
  );
}

export function taskIdentity(
  project: TaskProject | undefined,
  databaseEpoch: number | undefined,
): ProjectTaskIdentity | undefined {
  if (!project || databaseEpoch === undefined) return undefined;
  return project.projectId
    ? { projectId: project.projectId, databaseEpoch }
    : { projectPath: project.path, databaseEpoch };
}

const ordered = (a: ProjectTask, b: ProjectTask) =>
  a.position - b.position || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

export function tasksByStatus(
  tasks: readonly ProjectTask[],
): Record<ProjectTaskStatus, ProjectTask[]> {
  const columns = Object.fromEntries(
    PROJECT_TASK_STATUSES.map((status) => [status, [] as ProjectTask[]]),
  ) as Record<ProjectTaskStatus, ProjectTask[]>;
  for (const task of tasks) columns[task.status].push(task);
  for (const status of PROJECT_TASK_STATUSES) columns[status].sort(ordered);
  return columns;
}

const clamp = (value: number, max: number) => Math.min(Math.max(0, value), max);

/**
 * Shows a placement at once, renumbering the affected columns as the backend does; the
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
  const columns = tasksByStatus(tasks);
  const source = columns[moving.status].filter((task) => task.id !== id);
  const target = moving.status === status ? source : columns[status];
  const placed = target.toSpliced(clamp(index, target.length), 0, { ...moving, status });
  const next = new Map<string, Pick<ProjectTask, "status" | "position">>();
  for (const column of moving.status === status ? [placed] : [source, placed])
    column.forEach((task, position) => {
      next.set(task.id, { status: task.status, position });
    });
  return tasks.map((task) => {
    const change = next.get(task.id);
    return change && (change.status !== task.status || change.position !== task.position)
      ? { ...task, ...change }
      : task;
  });
}

/** The index a task has in its own column, counted without it, as placements use. */
export const columnIndex = (column: readonly ProjectTask[], task: Pick<ProjectTask, "id">) =>
  column.findIndex((entry) => entry.id === task.id);

/** True when placing the task there would leave it where it is. */
export function samePlace(
  column: readonly ProjectTask[],
  task: Pick<ProjectTask, "id" | "status">,
  status: ProjectTaskStatus,
  index: number,
): boolean {
  const current = columnIndex(column, task);
  return task.status === status && current >= 0 && clamp(index, column.length - 1) === current;
}

export type ReorderKind = "up" | "down" | "top" | "bottom";

/** The index for a reorder within the task's column, or undefined when it can't apply there. */
export function reorderTarget(
  column: readonly ProjectTask[],
  task: Pick<ProjectTask, "id">,
  kind: ReorderKind,
): number | undefined {
  const index = columnIndex(column, task);
  const last = column.length - 1;
  if (index < 0) return undefined;
  if (kind === "up" || kind === "top")
    return index > 0 ? (kind === "up" ? index - 1 : 0) : undefined;
  return index < last ? (kind === "down" ? index + 1 : last) : undefined;
}

export interface TaskPlace {
  status: ProjectTaskStatus;
  index: number;
}

/**
 * Alt+Up and Alt+Down reorder a focused card within its column; Alt+Left and Alt+Right move it
 * to the top of the neighbouring column. Undefined when the key does not apply.
 */
export function keyboardPlace(
  column: readonly ProjectTask[],
  task: Pick<ProjectTask, "id" | "status">,
  event: { altKey: boolean; key: string },
): TaskPlace | undefined {
  if (!event.altKey) return undefined;
  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    const index = reorderTarget(column, task, event.key === "ArrowUp" ? "up" : "down");
    return index === undefined ? undefined : { status: task.status, index };
  }
  const direction = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : undefined;
  const status = direction && adjacentStatus(task.status, direction);
  return status ? { status, index: 0 } : undefined;
}

export interface CardRect {
  id: string;
  top: number;
  height: number;
}

/**
 * Where a dragged card lands among a column's cards: before the first card whose middle is
 * below the pointer. The dragged card itself is not counted, as placements expect.
 */
export function dropIndex(cards: readonly CardRect[], pointerY: number, draggedId?: string) {
  return cards.filter((card) => card.id !== draggedId && card.top + card.height / 2 < pointerY)
    .length;
}

/**
 * Where the drop placeholder goes among the column's rendered cards (the dragged card
 * included), or undefined when the column is not the target or the card would not move.
 */
export function placeholderSlot(
  column: readonly ProjectTask[],
  status: ProjectTaskStatus,
  target: TaskPlace | undefined,
  dragged: Pick<ProjectTask, "id" | "status"> | undefined,
): number | undefined {
  if (target?.status !== status) return undefined;
  const index = clamp(target.index, column.length);
  if (!dragged || dragged.status !== status) return index;
  const current = columnIndex(column, dragged);
  if (current < 0) return index;
  if (samePlace(column, dragged, status, index)) return undefined;
  return index >= current ? index + 1 : index;
}

export const emptyTaskDraft = (status: ProjectTaskStatus = "backlog"): TaskDraft => ({
  name: "",
  description: "",
  status,
});

export const taskDraft = (task: ProjectTask): TaskDraft => ({
  name: task.name,
  description: task.description,
  status: task.status,
});

export function taskDraftProblems(draft: TaskDraft): TaskDraftProblems {
  const result = projectTaskFieldsSchema.safeParse(draft, { jitless: true });
  if (result.success) return {};
  const problems: TaskDraftProblems = {};
  for (const issue of result.error.issues) {
    const field = issue.path[0];
    if ((field === "name" || field === "description" || field === "status") && !problems[field])
      problems[field] = issue.message;
  }
  return problems;
}

export function taskSaveRequest(
  draft: TaskDraft,
  identity: ProjectTaskIdentity,
  existing?: ProjectTask,
): SaveProjectTask {
  return {
    ...identity,
    name: draft.name,
    description: draft.description,
    status: draft.status,
    ...(existing ? { id: existing.id, revision: existing.revision } : {}),
  };
}

export function parseTaskView(value: unknown): TaskView {
  return value === "list" ? "list" : "board";
}

export function readTaskView(storage: Pick<Storage, "getItem"> | undefined): TaskView {
  try {
    return parseTaskView(storage?.getItem(TASK_VIEW_STORAGE_KEY));
  } catch {
    return "board";
  }
}

export function writeTaskView(storage: Pick<Storage, "setItem"> | undefined, view: TaskView): void {
  try {
    storage?.setItem(TASK_VIEW_STORAGE_KEY, view);
  } catch {
    // Storage can be unavailable in private windows; the choice then lasts for this page only.
  }
}

export interface TaskMenuItem {
  id: string;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  kind: "edit" | "place" | "delete";
  status?: ProjectTaskStatus;
  index?: number;
}

const REORDER_ITEMS: { kind: ReorderKind; label: string }[] = [
  { kind: "up", label: "Move up" },
  { kind: "down", label: "Move down" },
  { kind: "top", label: "Move to top" },
  { kind: "bottom", label: "Move to bottom" },
];

/**
 * Grouped menu items: [Edit], [Move up, Move down, Move to top, Move to bottom] when the card's
 * column is given (the board), [Move to <status> for every other status], [Delete]. Reorder
 * items that can't apply at the card's position are disabled.
 */
export function taskMenuItems(
  task: ProjectTask,
  column?: readonly ProjectTask[],
): TaskMenuItem[][] {
  const reorder = column
    ? [
        REORDER_ITEMS.map(({ kind, label }): TaskMenuItem => {
          const index = reorderTarget(column, task, kind);
          return {
            id: `project-task-${kind}-${task.id}`,
            label,
            kind: "place",
            status: task.status,
            ...(index === undefined ? { disabled: true } : { index }),
          };
        }),
      ]
    : [];
  return [
    [{ id: `project-task-edit-${task.id}`, label: "Edit", kind: "edit" }],
    ...reorder,
    PROJECT_TASK_STATUSES.filter((status) => status !== task.status).map((status) => ({
      id: `project-task-move-${status}-${task.id}`,
      label: `Move to ${PROJECT_TASK_STATUS_LABELS[status]}`,
      kind: "place" as const,
      status,
      index: 0,
    })),
    [{ id: `project-task-delete-${task.id}`, label: "Delete", danger: true, kind: "delete" }],
  ];
}

export interface TaskActionHandlers {
  close(): void;
  edit(task: ProjectTask): void;
  place(task: ProjectTask, status: ProjectTaskStatus, index: number): void;
  remove(task: ProjectTask): void;
}

/** A menu action; `places` marks the ones that move the card, so the board can keep its focus. */
export interface TaskAction {
  id: string;
  label: string;
  danger?: boolean;
  disabled: boolean;
  places?: boolean;
  run(): void;
}

/** Grouped menu actions for a card or row; each closes the menu before acting. */
export function taskActions(
  task: ProjectTask,
  busy: boolean,
  handlers: TaskActionHandlers,
  column?: readonly ProjectTask[],
): TaskAction[][] {
  return taskMenuItems(task, column).map((group) =>
    group.map((item) => ({
      id: item.id,
      label: item.label,
      ...(item.danger ? { danger: true } : {}),
      ...(item.kind === "place" ? { places: true } : {}),
      disabled: busy || !!item.disabled,
      run: () => {
        handlers.close();
        if (item.kind === "edit") handlers.edit(task);
        else if (item.kind === "delete") handlers.remove(task);
        else if (item.status && item.index !== undefined)
          handlers.place(task, item.status, item.index);
      },
    })),
  );
}

/** Adjacent column for Alt+Arrow keyboard moves, or undefined at the board's edge. */
export function adjacentStatus(
  status: ProjectTaskStatus,
  direction: -1 | 1,
): ProjectTaskStatus | undefined {
  return PROJECT_TASK_STATUSES[PROJECT_TASK_STATUSES.indexOf(status) + direction];
}

/** The dragged task named by a drop, ignoring ids that are no longer on the board. */
export const droppedTask = (tasks: readonly ProjectTask[], id: string): ProjectTask | undefined =>
  id ? tasks.find((task) => task.id === id) : undefined;

/**
 * Whether a click on a card opens its details: only a completed click on the card itself, not
 * one that ends a drag or comes from its More actions button or menu.
 */
export const cardClickOpens = (click: {
  dragged: boolean;
  inCard: boolean;
  fromControl: boolean;
}): boolean => !click.dragged && click.inCard && !click.fromControl;

/** Clicks from these elements belong to a card's own controls, not to the card. */
export const CARD_CONTROL_SELECTOR = "button, a, input, select, textarea, [role^='menu']";

export const statusOrder = (status: ProjectTaskStatus): number =>
  PROJECT_TASK_STATUSES.indexOf(status);

/** Live-region text for a successful placement; `index` is zero-based. */
export const placeAnnouncement = (
  task: Pick<ProjectTask, "name">,
  index: number,
  count: number,
  status: ProjectTaskStatus,
) =>
  `Moved ${task.name} to position ${index + 1} of ${count} in ${PROJECT_TASK_STATUS_LABELS[status]}.`;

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
