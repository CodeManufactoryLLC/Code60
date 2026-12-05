import { z } from "zod";
import type { PluginManifest } from "./plugin.js";

z.config({ jitless: true });

/** Wire ids in board order. Labels are the user-facing names. */
export const PROJECT_TASK_STATUSES = ["backlog", "ready", "in-progress", "done"] as const;
export const projectTaskStatusSchema = z.enum(PROJECT_TASK_STATUSES);
export type ProjectTaskStatus = z.infer<typeof projectTaskStatusSchema>;
export const PROJECT_TASK_STATUS_LABELS = {
  backlog: "Backlog",
  ready: "Ready",
  "in-progress": "In-Progress",
  done: "Done",
} as const satisfies Record<ProjectTaskStatus, string>;

export const PROJECT_TASK_LIMIT = 500;
export const PROJECT_TASK_NAME_MAX = 200;
export const PROJECT_TASK_DESCRIPTION_MAX = 10_000;

const singleLine = (text: string): boolean =>
  text.trim().length > 0 &&
  [...text].every((character) => {
    const code = character.charCodeAt(0);
    return code >= 32 && code !== 127 && code !== 0x2028 && code !== 0x2029;
  });

export const projectTaskFieldsSchema = z.strictObject({
  name: z
    .string()
    .max(PROJECT_TASK_NAME_MAX, `Use at most ${PROJECT_TASK_NAME_MAX} characters`)
    .refine(singleLine, "Enter a single-line name"),
  description: z
    .string()
    .max(PROJECT_TASK_DESCRIPTION_MAX, "Use at most 10,000 characters")
    .default(""),
  status: projectTaskStatusSchema,
});

const counter = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const projectTaskSchema = projectTaskFieldsSchema.extend({
  id: z.string().uuid(),
  position: counter,
  revision: counter.min(1),
  createdAt: z.string().max(64),
  updatedAt: z.string().max(64),
});
export type ProjectTask = z.infer<typeof projectTaskSchema>;

export const TASKS_PLUGIN = {
  id: "tasks",
  label: "Project Tasks",
  defaultEnabled: true,
  page: {
    id: "projects",
    initialOrder: 37,
    label: "Projects",
    group: "primary",
    order: 3,
    database: true,
    icon: "app-folder",
  },
  capability: {
    id: "project-tasks",
    label: "Project Tasks",
    purpose:
      "Track tasks for each open or recent project with a name, description and status (Backlog, Ready, In-Progress or Done) in a kanban board or a list.",
    access:
      "Sidebar → Projects; New task; click a task card or row (or press Enter on a card) for its details panel; task card or row → More actions → Edit, Move up, Move down, Move to top, Move to bottom (board only), Move to <status> or Delete; drag a card to a position in any column; Alt+Arrow keys on a focused card",
    prerequisite: "database",
    agentAccess: "human-only",
    limitations:
      "Stored in the connected database and keyed by project path, so tasks remain when a project is closed or removed from recent projects. Up to 500 tasks per project, 200-character single-line names and 10,000-character descriptions. Shows the active project's tasks. When there is more than one project, a picker lists open projects, then recent projects that are not open; a recent project's tasks can be edited without opening it, and a project removed from recent projects is hidden until it is opened again. The Kanban or List choice is remembered in this browser. Each column's order is saved; new tasks and tasks moved to another column by menu, keyboard or edit go to the top. The List view sorts by column, then by that order. The details panel is read-only, with Edit for the editor. Stale edits are refused. No agent or MCP access.",
    confirmation: "Deleting a task requires browser confirmation.",
    status: "shipped",
  },
} as const satisfies PluginManifest;
