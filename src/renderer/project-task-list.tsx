import { useMemo } from "react";
import {
  PROJECT_TASK_LIMIT,
  PROJECT_TASK_STATUS_LABELS,
  PROJECT_TASK_STATUSES,
  type ProjectTask,
} from "../bridge/index.js";
import { DataTable, type TableOptions } from "./data-table.js";
import { formatDateTime } from "./date-format.js";
import { tasksByStatus } from "./project-tasks-model.js";
import type { Rectangle } from "./table-types.js";

export interface ProjectTaskRow {
  id: string;
  name: string;
  status: string;
  description: string;
  updated: string;
  /** Board order: the column, then the position in it. Sorts the list; not a visible column. */
  order: number;
}

export const projectTaskColumns = [
  { key: "name", title: "Name", width: 280 },
  { key: "status", title: "Status", width: 140, filter: "text" },
  { key: "description", title: "Description", width: 360 },
  { key: "updated", title: "Updated", width: 220, filter: "date" },
] satisfies {
  key: keyof ProjectTaskRow;
  title: string;
  width: number;
  filter?: "date" | "text";
}[];

/**
 * `rank` is the task's index in its column. It defaults to the saved position, which can be
 * larger for tasks saved before positions were renumbered, so lists pass the rank.
 */
export const projectTaskRow = (task: ProjectTask, rank = task.position): ProjectTaskRow => ({
  id: task.id,
  name: task.name,
  status: PROJECT_TASK_STATUS_LABELS[task.status],
  // One line per row; the full text is in the edit dialog.
  description: task.description.replace(/\s+/g, " ").trim(),
  updated: task.updatedAt,
  order: PROJECT_TASK_STATUSES.indexOf(task.status) * (PROJECT_TASK_LIMIT + 1) + rank,
});

const display = (row: ProjectTaskRow, key: keyof ProjectTaskRow) =>
  key === "updated" ? formatDateTime(row.updated) : String(row[key]);

/** Every task of the project in one sortable, filterable table, in board order by default. */
export function ProjectTaskList({
  tasks,
  ...options
}: TableOptions & {
  tasks: readonly ProjectTask[];
  onAdd(): void;
  addDisabled: boolean;
  onActions(id: string, bounds: Rectangle, contextual?: boolean): void;
  /** Enter on a focused row; opens that task's details. */
  onActivate(id: string): void;
}) {
  const rows = useMemo(
    () =>
      Object.values(tasksByStatus(tasks)).flatMap((column) =>
        column.map((task, rank) => projectTaskRow(task, rank)),
      ),
    [tasks],
  );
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
