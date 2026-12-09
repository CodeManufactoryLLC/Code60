import {
  FACTORY_RESTART_COLUMNS,
  type ProjectTask,
  type ProjectTaskColumn,
  type ProjectTaskIdentity,
  type ProjectTaskStatus,
  projectTaskColumnNameSchema,
  projectTaskFieldsSchema,
  projectTaskTagKey,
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
  tags: string[];
}
export type TaskDraftProblems = Partial<Record<keyof TaskDraft, string>>;

const ordered = (a: ProjectTask, b: ProjectTask) =>
  a.position - b.position || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/**
 * Each column's tasks in board order, keyed by column id. Every column has an entry; a task
 * whose column is missing, as during a stale reload, shows in the first column.
 */
export function tasksByStatus(
  tasks: readonly ProjectTask[],
  columns: readonly ProjectTaskColumn[],
): Record<ProjectTaskStatus, ProjectTask[]> {
  const result: Record<ProjectTaskStatus, ProjectTask[]> = Object.fromEntries(
    columns.map((column) => [column.id, [] as ProjectTask[]]),
  );
  const first = columns[0]?.id;
  for (const task of tasks) {
    const status = Object.hasOwn(result, task.status) ? task.status : first;
    if (status !== undefined) result[status]?.push(task);
  }
  for (const column of Object.values(result)) column.sort(ordered);
  return result;
}

/** The tasks of one column in board order; empty for an unknown column. */
export const columnTasks = (
  columns: Record<ProjectTaskStatus, ProjectTask[]>,
  status: ProjectTaskStatus,
): ProjectTask[] => (Object.hasOwn(columns, status) ? (columns[status] ?? []) : []);

/** A column's name, or the id when the column is unknown. */
export const columnName = (columns: readonly ProjectTaskColumn[], status: ProjectTaskStatus) =>
  columns.find((column) => column.id === status)?.name ?? status;

const clamp = (value: number, max: number) => Math.min(Math.max(0, value), max);

/**
 * Shows a placement at once, renumbering the affected columns as the backend does; the
 * backend's returned list replaces it, or the old list is restored.
 */
export function optimisticPlace(
  tasks: readonly ProjectTask[],
  columns: readonly ProjectTaskColumn[],
  id: string,
  status: ProjectTaskStatus,
  index: number,
): ProjectTask[] {
  const moving = tasks.find((task) => task.id === id);
  if (!moving) return [...tasks];
  const grouped = tasksByStatus(tasks, columns);
  const source = columnTasks(grouped, moving.status).filter((task) => task.id !== id);
  const target = moving.status === status ? source : columnTasks(grouped, status);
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
  columns: readonly ProjectTaskColumn[],
): TaskPlace | undefined {
  if (!event.altKey) return undefined;
  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    const index = reorderTarget(column, task, event.key === "ArrowUp" ? "up" : "down");
    return index === undefined ? undefined : { status: task.status, index };
  }
  const direction = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : undefined;
  const status = direction && adjacentStatus(columns, task.status, direction);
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
  tags: [],
});

export const taskDraft = (task: ProjectTask): TaskDraft => ({
  name: task.name,
  description: task.description,
  status: task.status,
  tags: [...task.tags],
});

const DRAFT_FIELDS = ["name", "description", "status", "tags"] as const;

export function taskDraftProblems(draft: TaskDraft): TaskDraftProblems {
  const result = projectTaskFieldsSchema.safeParse(draft, { jitless: true });
  if (result.success) return {};
  const problems: TaskDraftProblems = {};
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

/** The same tag always gets the same color, whatever its case, on every board. */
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
  return {
    ...identity,
    name: draft.name,
    description: draft.description,
    status: draft.status,
    tags: draft.tags,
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
  kind: "edit" | "place" | "delete" | "spec";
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
 * items that can't apply at the card's position are disabled. `locked` names the columns only
 * the Factory fills: they are not offered as a move. With `writeSpec`, Write spec joins the first
 * group, disabled while the Factory is working on the task.
 */
export function taskMenuItems(
  task: ProjectTask,
  columns: readonly ProjectTaskColumn[],
  column?: readonly ProjectTask[],
  locked: readonly string[] = [],
  writeSpec = locked.length > 0,
): TaskMenuItem[][] {
  const spec: TaskMenuItem[] = writeSpec
    ? [
        {
          id: `project-task-spec-${task.id}`,
          label: "Write spec",
          kind: "spec",
          ...(locked.includes(task.status) &&
          !FACTORY_RESTART_COLUMNS.some((id) => id === task.status)
            ? { disabled: true }
            : {}),
        },
      ]
    : [];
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
    [{ id: `project-task-edit-${task.id}`, label: "Edit", kind: "edit" }, ...spec],
    ...reorder,
    columns
      .filter((entry) => entry.id !== task.status && !locked.includes(entry.id))
      .map((entry) => ({
        id: `project-task-move-${entry.id}-${task.id}`,
        label: `Move to ${entry.name}`,
        kind: "place" as const,
        status: entry.id,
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
  /** Write spec; absent where the Factory cannot be reached. */
  spec?(task: ProjectTask): void;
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
  columns: readonly ProjectTaskColumn[],
  column?: readonly ProjectTask[],
  locked: readonly string[] = [],
): TaskAction[][] {
  return taskMenuItems(task, columns, column, locked, locked.length > 0 && !!handlers.spec)
    .filter((group) => group.length > 0)
    .map((group) =>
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
          else if (item.kind === "spec") handlers.spec?.(task);
          else if (item.status && item.index !== undefined)
            handlers.place(task, item.status, item.index);
        },
      })),
    );
}

/** Adjacent column for Alt+Arrow keyboard moves, or undefined at the board's edge. */
export function adjacentStatus(
  columns: readonly ProjectTaskColumn[],
  status: ProjectTaskStatus,
  direction: -1 | 1,
): ProjectTaskStatus | undefined {
  const index = columns.findIndex((column) => column.id === status);
  return index < 0 ? undefined : columns[index + direction]?.id;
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

/** Live-region text for a successful placement; `index` is zero-based. */
export const placeAnnouncement = (
  task: Pick<ProjectTask, "name">,
  index: number,
  count: number,
  column: string,
) => `Moved ${task.name} to position ${index + 1} of ${count} in ${column}.`;

/** The column name typed in the column dialog, or why it can't be saved. */
export function columnNameProblem(
  name: string,
  columns: readonly ProjectTaskColumn[],
  except?: string,
): string | undefined {
  const result = projectTaskColumnNameSchema.safeParse(name, { jitless: true });
  if (!result.success) return result.error.issues[0]?.message;
  const key = projectTaskTagKey(name.trim());
  return columns.some((column) => column.id !== except && projectTaskTagKey(column.name) === key)
    ? "Another column has this name"
    : undefined;
}

export interface ColumnActionHandlers {
  rename(column: ProjectTaskColumn): void;
  place(column: ProjectTaskColumn, index: number): void;
  remove(column: ProjectTaskColumn): void;
}

/**
 * A column's More actions: [Rename], [Move left, Move right], [Delete]. A column the Factory
 * owns (`locked`) can be moved but not renamed or deleted.
 */
export function columnActions(
  column: ProjectTaskColumn,
  columns: readonly ProjectTaskColumn[],
  busy: boolean,
  handlers: ColumnActionHandlers,
  locked = false,
): TaskAction[][] {
  const index = columns.findIndex((entry) => entry.id === column.id);
  const move = (label: string, to: number, allowed: boolean): TaskAction => ({
    id: `project-task-column-${label.toLowerCase().replace(" ", "-")}-${column.id}`,
    label,
    disabled: busy || !allowed,
    run: () => handlers.place(column, to),
  });
  return [
    [
      {
        id: `project-task-column-rename-${column.id}`,
        label: "Rename",
        disabled: busy || locked,
        run: () => handlers.rename(column),
      },
    ],
    [
      move("Move left", index - 1, index > 0),
      move("Move right", index + 1, index < columns.length - 1),
    ],
    [
      {
        id: `project-task-column-delete-${column.id}`,
        label: "Delete",
        danger: true,
        disabled: busy || locked || columns.length < 2,
        run: () => handlers.remove(column),
      },
    ],
  ];
}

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
