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
} from "../bridge/index.js";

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

/** Shows a move at once; the backend's returned list replaces it, or the old list is restored. */
export function optimisticMove(
  tasks: readonly ProjectTask[],
  id: string,
  status: ProjectTaskStatus,
): ProjectTask[] {
  const end = Math.max(
    -1,
    ...tasks.filter((task) => task.status === status).map((t) => t.position),
  );
  return tasks.map((task) =>
    task.id === id && task.status !== status ? { ...task, status, position: end + 1 } : task,
  );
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
  kind: "edit" | "move" | "delete";
  status?: ProjectTaskStatus;
}

/** Edit, a Move to item for every other status (the keyboard path for drag and drop), then Delete. */
export function taskMenuItems(task: ProjectTask): TaskMenuItem[] {
  return [
    { id: `project-task-edit-${task.id}`, label: "Edit", kind: "edit" },
    ...PROJECT_TASK_STATUSES.filter((status) => status !== task.status).map((status) => ({
      id: `project-task-move-${status}-${task.id}`,
      label: `Move to ${PROJECT_TASK_STATUS_LABELS[status]}`,
      kind: "move" as const,
      status,
    })),
    { id: `project-task-delete-${task.id}`, label: "Delete", danger: true, kind: "delete" },
  ];
}

export interface TaskActionHandlers {
  close(): void;
  edit(task: ProjectTask): void;
  move(task: ProjectTask, status: ProjectTaskStatus): void;
  remove(task: ProjectTask): void;
}

/** Menu actions for a card or row; each closes the menu before acting. */
export function taskActions(
  task: ProjectTask,
  busy: boolean,
  handlers: TaskActionHandlers,
): { id: string; label: string; danger?: boolean; disabled: boolean; run(): void }[] {
  return taskMenuItems(task).map((item) => ({
    id: item.id,
    label: item.label,
    ...(item.danger ? { danger: true } : {}),
    disabled: busy,
    run: () => {
      handlers.close();
      if (item.kind === "edit") handlers.edit(task);
      else if (item.kind === "delete") handlers.remove(task);
      else if (item.status) handlers.move(task, item.status);
    },
  }));
}

/** Adjacent column for Alt+Arrow keyboard moves, or undefined at the board's edge. */
export function adjacentStatus(
  status: ProjectTaskStatus,
  direction: -1 | 1,
): ProjectTaskStatus | undefined {
  return PROJECT_TASK_STATUSES[PROJECT_TASK_STATUSES.indexOf(status) + direction];
}

/** Alt+Left or Alt+Right moves a focused card to the neighbouring column. */
export function keyboardMoveStatus(
  status: ProjectTaskStatus,
  event: { altKey: boolean; key: string },
): ProjectTaskStatus | undefined {
  if (!event.altKey) return undefined;
  if (event.key === "ArrowLeft") return adjacentStatus(status, -1);
  if (event.key === "ArrowRight") return adjacentStatus(status, 1);
  return undefined;
}

/** The dragged task named by a drop, ignoring ids that are no longer on the board. */
export const droppedTask = (tasks: readonly ProjectTask[], id: string): ProjectTask | undefined =>
  id ? tasks.find((task) => task.id === id) : undefined;

/** A column previews the drop only when the dragged card would actually move into it. */
export const showsDropPlaceholder = (
  status: ProjectTaskStatus,
  target: ProjectTaskStatus | undefined,
  draggedStatus: ProjectTaskStatus | undefined,
): boolean => target === status && draggedStatus !== status;

export const statusOrder = (status: ProjectTaskStatus): number =>
  PROJECT_TASK_STATUSES.indexOf(status);

export const moveAnnouncement = (task: Pick<ProjectTask, "name">, status: ProjectTaskStatus) =>
  `Moved ${task.name} to ${PROJECT_TASK_STATUS_LABELS[status]}.`;
