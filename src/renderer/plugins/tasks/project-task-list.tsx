import { useMemo } from "react";
import {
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
] satisfies {
  key: keyof ProjectTaskRow;
  title: string;
  width: number;
  filter?: "date" | "text";
}[];

/**
 * `column` is the task's column and its index on the board. `rank` is the task's index in its
 * column. It defaults to the saved position, which can be larger for tasks saved before
 * positions were renumbered, so lists pass the rank.
 */
export const projectTaskRow = (
  task: ProjectTask,
  column: { name: string; index: number },
  rank = task.position,
): ProjectTaskRow => ({
  id: task.id,
  name: task.name,
  status: column.name,
  tags: task.tags.join(", "),
  // One line per row; the full text is in the edit dialog.
  description: task.description.replace(/\s+/g, " ").trim(),
  updated: task.updatedAt,
  order: column.index * (PROJECT_TASK_LIMIT + 1) + rank,
});

const display = (row: ProjectTaskRow, key: keyof ProjectTaskRow) =>
  key === "updated" ? formatDateTime(row.updated) : String(row[key]);

/** Every task of the project in one sortable, filterable table, in board order by default. */
export function ProjectTaskList({
  columns,
  tasks,
  ...options
}: TableOptions & {
  columns: readonly ProjectTaskColumn[];
  tasks: readonly ProjectTask[];
  onAdd(): void;
  addDisabled: boolean;
  onActions(id: string, bounds: Rectangle, contextual?: boolean): void;
  /** Enter on a focused row; opens that task's details. */
  onActivate(id: string): void;
}) {
  const rows = useMemo(() => {
    const grouped = tasksByStatus(tasks, columns);
    return columns.flatMap((column, index) =>
      columnTasks(grouped, column.id).map((task, rank) =>
        projectTaskRow(task, { name: column.name, index }, rank),
      ),
    );
  }, [tasks, columns]);
  return (
    <DataTable
      {...options}
      addLabel="New task"
      emptyMessage="No tasks yet."
      rows={rows}
      columns={projectTaskColumns}
      display={display}
      initialSort="order"
    />
  );
}
