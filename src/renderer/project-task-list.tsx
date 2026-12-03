import { useMemo } from "react";
import { PROJECT_TASK_STATUS_LABELS, type ProjectTask } from "../bridge/index.js";
import { DataTable, type TableOptions } from "./data-table.js";
import { formatDateTime } from "./date-format.js";
import type { Rectangle } from "./table-types.js";

export interface ProjectTaskRow {
  id: string;
  name: string;
  status: string;
  description: string;
  updated: string;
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

export const projectTaskRow = (task: ProjectTask): ProjectTaskRow => ({
  id: task.id,
  name: task.name,
  status: PROJECT_TASK_STATUS_LABELS[task.status],
  // One line per row; the full text is in the edit dialog.
  description: task.description.replace(/\s+/g, " ").trim(),
  updated: task.updatedAt,
});

const display = (row: ProjectTaskRow, key: keyof ProjectTaskRow) =>
  key === "updated" ? formatDateTime(row.updated) : row[key];

/** Every task of the project in one sortable, filterable table. */
export function ProjectTaskList({
  tasks,
  ...options
}: TableOptions & {
  tasks: readonly ProjectTask[];
  onAdd(): void;
  addDisabled: boolean;
  onActions(id: string, bounds: Rectangle, contextual?: boolean): void;
}) {
  const rows = useMemo(() => tasks.map(projectTaskRow), [tasks]);
  return (
    <DataTable
      {...options}
      addLabel="New task"
      emptyMessage="No tasks yet."
      rows={rows}
      columns={projectTaskColumns}
      display={display}
      initialSort="updated"
      initialDescending
    />
  );
}
