import { z } from "zod";
import type { PluginManifest } from "./plugin.js";

z.config({ jitless: true });

/**
 * The columns every project starts with, in board order. A project keeps using them until its
 * columns are first changed; their ids stay the wire ids of tasks saved before custom columns.
 */
export const PROJECT_TASK_STATUSES = ["backlog", "ready", "in-progress", "done"] as const;
export const PROJECT_TASK_STATUS_LABELS = {
  backlog: "Backlog",
  ready: "Ready",
  "in-progress": "In-Progress",
  done: "Done",
} as const satisfies Record<(typeof PROJECT_TASK_STATUSES)[number], string>;

export const PROJECT_TASK_LIMIT = 500;
export const PROJECT_TASK_NAME_MAX = 200;
export const PROJECT_TASK_DESCRIPTION_MAX = 10_000;
export const PROJECT_TASK_COLUMN_LIMIT = 12;
export const PROJECT_TASK_COLUMN_NAME_MAX = 40;
export const PROJECT_TASK_TAG_LIMIT = 10;
export const PROJECT_TASK_TAG_MAX = 32;

const singleLine = (text: string): boolean =>
  text.trim().length > 0 &&
  [...text].every((character) => {
    const code = character.charCodeAt(0);
    return code >= 32 && code !== 127 && code !== 0x2028 && code !== 0x2029;
  });

/** A column id: one of the default ids above or a generated UUID. A task's status names it. */
export const projectTaskStatusSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "Invalid column");
export type ProjectTaskStatus = z.infer<typeof projectTaskStatusSchema>;

/** A tag is trimmed, single-line text; tags compare without regard to case. */
export const projectTaskTagSchema = z
  .string()
  .max(PROJECT_TASK_TAG_MAX, `Use at most ${PROJECT_TASK_TAG_MAX} characters per tag`)
  .refine(singleLine, "Enter a single-line tag")
  .refine((tag) => tag === tag.trim(), "Remove spaces around the tag");

export const projectTaskTagKey = (tag: string): string => tag.toLocaleLowerCase("en-US");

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
  tags: z
    .array(projectTaskTagSchema)
    .max(PROJECT_TASK_TAG_LIMIT, `Use at most ${PROJECT_TASK_TAG_LIMIT} tags`)
    .refine(
      (tags) => new Set(tags.map(projectTaskTagKey)).size === tags.length,
      "Each tag can be added once",
    )
    .default([]),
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

export const projectTaskColumnNameSchema = z
  .string()
  .max(PROJECT_TASK_COLUMN_NAME_MAX, `Use at most ${PROJECT_TASK_COLUMN_NAME_MAX} characters`)
  .refine(singleLine, "Enter a single-line name");

export const projectTaskColumnSchema = z.strictObject({
  id: projectTaskStatusSchema,
  name: projectTaskColumnNameSchema,
});
export type ProjectTaskColumn = z.infer<typeof projectTaskColumnSchema>;

/** The columns every project starts with. */
export const DEFAULT_PROJECT_TASK_COLUMNS: readonly ProjectTaskColumn[] = PROJECT_TASK_STATUSES.map(
  (id) => ({ id, name: PROJECT_TASK_STATUS_LABELS[id] }),
);

/** A project's columns in board order and its tasks; every task method returns it. */
export const projectTaskBoardSchema = z.strictObject({
  columns: z.array(projectTaskColumnSchema).min(1).max(PROJECT_TASK_COLUMN_LIMIT),
  tasks: z.array(projectTaskSchema).max(PROJECT_TASK_LIMIT),
  /**
   * Columns the project's Factory owns while it is on (KB-ARCH-019): a person cannot rename or
   * delete them, or move or create a task in them. Absent when there are none.
   */
  locked: z.array(projectTaskStatusSchema).max(PROJECT_TASK_COLUMN_LIMIT).optional(),
});
export type ProjectTaskBoard = z.infer<typeof projectTaskBoardSchema>;

/** The most tasks one read of every project's boards returns, counted across whole boards. */
export const ALL_PROJECT_TASKS_LIMIT = 5_000;

/** One project's board in the read of every project's tasks, naming the project by stored ID. */
export const projectTaskBoardOfSchema = projectTaskBoardSchema.extend({
  projectId: z.string().uuid(),
});
export type ProjectTaskBoardOf = z.infer<typeof projectTaskBoardOfSchema>;

/**
 * The boards of known projects that have tasks, the most recently changed first. Whole boards
 * are left out once the next would pass `ALL_PROJECT_TASKS_LIMIT`; `omitted` counts them.
 */
export const allProjectTasksSchema = z.strictObject({
  boards: z.array(projectTaskBoardOfSchema).max(ALL_PROJECT_TASKS_LIMIT),
  omitted: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});
export type AllProjectTasks = z.infer<typeof allProjectTasksSchema>;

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
      "Track tasks for each project the database knows, loaded or not, with a name, description, custom tags and a column (Backlog, Ready, In-Progress and Done by default, or columns you add, rename, reorder or delete) in a kanban board or a list.",
    access:
      "Sidebar → Projects; Project picks the board's project or filters the list; New task (asks for the project when listing all); click a task card or row (or Enter on a card) for details; task card or row → More actions → Edit, Move up, down, to top or to bottom (board only), Move to <status> or Delete; drag a card to a position in any column; Alt+Arrow keys on a focused card; Tags field in the editor (Enter or comma adds a tag); New column at the end of the board; column heading → More actions → Rename, Move left, Move right or Delete",
    prerequisite: "database",
    agentAccess: "human-only",
    limitations:
      "Stored in the connected database by project path, so tasks outlast closing a project. Up to 500 tasks per project, 200-character single-line names, 10,000-character descriptions and 10 tags of up to 32 characters per task. Up to 12 columns per project with 40-character unique names; the last column cannot be deleted; deleting a column moves its tasks to the bottom of the column before it (after it, for the first). The board shows one project, the active one by default. The list starts on all projects' tasks with a Project column, newest project first, up to 5,000 tasks; whole projects past that are left out and counted. Tasks are editable without opening their project; a forgotten project's tasks are hidden until it is added again. This browser remembers Kanban or List. Column order is saved; new tasks, and tasks moved to another column, go to the top. The list sorts by project, column, then that order. Details are read-only; Edit opens the editor. Stale edits are refused. While a project's Factory is on, only the Factory changes or fills its columns. No agent or MCP access.",
    confirmation: "Deleting a task or a column requires browser confirmation.",
    status: "shipped",
  },
} as const satisfies PluginManifest;
