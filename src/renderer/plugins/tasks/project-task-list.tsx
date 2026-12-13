import { useMemo } from "react";
import {
  PROJECT_TASK_LIMIT,
  PROJECT_TASK_STATUS_LIST,
  type ProjectTask,
} from "../../../bridge/index.js";
import type { Rectangle } from "../../kit.js";
import { DataTable, formatDateTime, type TableOptions } from "../../kit.js";
import { statusTasks, tasksByStatus } from "./project-tasks-model.js";

export interface ProjectTaskRow {
  id: string;
  name: string;
  /** The project's folder name; empty when the list shows one project. */
  project: string;
  status: string;
  tags: string;
  updated: string;
  /** Status order, then the position within the status. Sorts the list; not a visible column. */
  order: number;
}

export const projectTaskColumns = [
  { key: "name", title: "Name", width: 360 },
  { key: "status", title: "Status", width: 160, filter: "text" },
  { key: "tags", title: "Tags", width: 240, filter: "text" },
  { key: "updated", title: "Updated", width: 220, filter: "date" },
] satisfies ProjectTaskTableColumn[];

/** The list's columns when it shows tasks of several projects: Project follows Name. */
export const allProjectTaskColumns: ProjectTaskTableColumn[] = [
  { key: "name", title: "Name", width: 360 },
  { key: "project", title: "Project", width: 160, filter: "text" },
  ...projectTaskColumns.filter((column) => column.key !== "name"),
];

interface ProjectTaskTableColumn {
  key: keyof ProjectTaskRow;
  title: string;
  width: number;
  filter?: "date" | "text";
}

/**
 * `status` is the task's status and its index in `PROJECT_TASK_STATUS_LIST`. `rank` is the
 * task's index among the tasks of that status. It defaults to the saved position, which can be
 * larger for tasks saved before positions were renumbered, so lists pass the rank.
 */
export const projectTaskRow = (
  task: ProjectTask,
  status: { name: string; index: number },
  rank = task.position,
  project?: { label: string; index: number },
): ProjectTaskRow => ({
  id: task.id,
  name: task.name,
  project: project?.label ?? "",
  status: status.name,
  tags: task.tags.join(", "),
  updated: task.updatedAt,
  // Several projects sort by project first, in the order they are given.
  order:
    (project?.index ?? 0) * PROJECT_TASK_STATUS_LIST.length * (PROJECT_TASK_LIMIT + 1) +
    status.index * (PROJECT_TASK_LIMIT + 1) +
    rank,
});

/** One project's tasks in a list of several projects' tasks. */
export interface ProjectTaskListBoard {
  /** The project's folder name. */
  label: string;
  tasks: readonly ProjectTask[];
}

/** Rows of each project in status order, the projects in the order given. */
export function projectTaskRows(boards: readonly ProjectTaskListBoard[], spanning: boolean) {
  return boards.flatMap((board, projectIndex) => {
    const grouped = tasksByStatus(board.tasks);
    const project = spanning ? { label: board.label, index: projectIndex } : undefined;
    return PROJECT_TASK_STATUS_LIST.flatMap((entry, index) =>
      statusTasks(grouped, entry.id).map((task, rank) =>
        projectTaskRow(task, { name: entry.name, index }, rank, project),
      ),
    );
  });
}

const display = (row: ProjectTaskRow, key: keyof ProjectTaskRow) =>
  key === "updated" ? formatDateTime(row.updated) : String(row[key]);

/**
 * Every task of the project in one sortable, filterable table, in status order by default, the
 * Factory's queue in build order. With `projects`, the tasks of each of those projects, with a
 * Project column.
 */
export function ProjectTaskList({
  tasks,
  projects,
  loading = false,
  ...options
}: TableOptions & {
  tasks: readonly ProjectTask[];
  /** Tasks of several projects, listed in place of `tasks`. */
  projects?: readonly ProjectTaskListBoard[] | undefined;
  /** The tasks are still being read: the empty table says so instead of "No tasks yet." */
  loading?: boolean;
  onAdd(): void;
  addDisabled: boolean;
  onActions(id: string, bounds: Rectangle, contextual?: boolean): void;
  /** Enter on a focused row; opens that task's details. */
  onActivate(id: string): void;
}) {
  const rows = useMemo(
    () => projectTaskRows(projects ?? [{ label: "", tasks }], !!projects),
    [projects, tasks],
  );
  return (
    <DataTable
      {...options}
      addLabel="New task"
      emptyMessage={loading ? "Loading tasks…" : "No tasks yet."}
      rows={rows}
      columns={projects ? allProjectTaskColumns : projectTaskColumns}
      display={display}
      initialSort="order"
    />
  );
}
