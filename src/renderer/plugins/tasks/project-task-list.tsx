import { useMemo } from "react";
import {
  PROJECT_TASK_COLUMN_LIMIT,
  PROJECT_TASK_LIMIT,
  type ProjectTask,
  type ProjectTaskColumn,
} from "../../../bridge/index.js";
import type { Rectangle } from "../../kit.js";
import { DataTable, formatDateTime, type TableOptions } from "../../kit.js";
import { columnTasks, tasksByStatus } from "./project-tasks-model.js";

export interface ProjectTaskRow {
  id: string;
  name: string;
  /** The project's folder name; empty when the list shows one project. */
  project: string;
  status: string;
  tags: string;
  description: string;
  updated: string;
  /** Board order: the column, then the position in it. Sorts the list; not a visible column. */
  order: number;
}

export const projectTaskColumns = [
  { key: "name", title: "Name", width: 280 },
  { key: "status", title: "Column", width: 140, filter: "text" },
  { key: "tags", title: "Tags", width: 200, filter: "text" },
  { key: "description", title: "Description", width: 360 },
  { key: "updated", title: "Updated", width: 220, filter: "date" },
] satisfies ProjectTaskTableColumn[];

/** The list's columns when it shows tasks of several projects: Project follows Name. */
export const allProjectTaskColumns: ProjectTaskTableColumn[] = [
  { key: "name", title: "Name", width: 280 },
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
 * `column` is the task's column and its index on the board. `rank` is the task's index in its
 * column. It defaults to the saved position, which can be larger for tasks saved before
 * positions were renumbered, so lists pass the rank.
 */
export const projectTaskRow = (
  task: ProjectTask,
  column: { name: string; index: number },
  rank = task.position,
  project?: { label: string; index: number },
): ProjectTaskRow => ({
  id: task.id,
  name: task.name,
  project: project?.label ?? "",
  status: column.name,
  tags: task.tags.join(", "),
  // One line per row; the full text is in the edit dialog.
  description: task.description.replace(/\s+/g, " ").trim(),
  updated: task.updatedAt,
  // Several projects sort by project first, in the order they are given.
  order:
    (project?.index ?? 0) * PROJECT_TASK_COLUMN_LIMIT * (PROJECT_TASK_LIMIT + 1) +
    column.index * (PROJECT_TASK_LIMIT + 1) +
    rank,
});

/** One project's tasks in a list of several projects' tasks. */
export interface ProjectTaskListBoard {
  /** The project's folder name. */
  label: string;
  columns: readonly ProjectTaskColumn[];
  tasks: readonly ProjectTask[];
}

/** Rows of each board in board order, the boards in the order given. */
export function projectTaskRows(boards: readonly ProjectTaskListBoard[], spanning: boolean) {
  return boards.flatMap((board, projectIndex) => {
    const grouped = tasksByStatus(board.tasks, board.columns);
    const project = spanning ? { label: board.label, index: projectIndex } : undefined;
    return board.columns.flatMap((column, index) =>
      columnTasks(grouped, column.id).map((task, rank) =>
        projectTaskRow(task, { name: column.name, index }, rank, project),
      ),
    );
  });
}

const display = (row: ProjectTaskRow, key: keyof ProjectTaskRow) =>
  key === "updated" ? formatDateTime(row.updated) : String(row[key]);

/**
 * Every task of the project in one sortable, filterable table, in board order by default. With
 * `projects`, the tasks of each of those projects, with a Project column.
 */
export function ProjectTaskList({
  columns,
  tasks,
  projects,
  ...options
}: TableOptions & {
  columns: readonly ProjectTaskColumn[];
  tasks: readonly ProjectTask[];
  /** Boards of several projects, listed in place of `columns` and `tasks`. */
  projects?: readonly ProjectTaskListBoard[] | undefined;
  onAdd(): void;
  addDisabled: boolean;
  onActions(id: string, bounds: Rectangle, contextual?: boolean): void;
  /** Enter on a focused row; opens that task's details. */
  onActivate(id: string): void;
}) {
  const rows = useMemo(
    () => projectTaskRows(projects ?? [{ label: "", columns, tasks }], !!projects),
    [projects, tasks, columns],
  );
  return (
    <DataTable
      {...options}
      addLabel="New task"
      emptyMessage="No tasks yet."
      rows={rows}
      columns={projects ? allProjectTaskColumns : projectTaskColumns}
      display={display}
      initialSort="order"
    />
  );
}
