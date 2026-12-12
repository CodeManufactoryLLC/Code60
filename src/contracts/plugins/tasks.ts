import { z } from "zod";
import type { PluginManifest } from "./plugin.js";

z.config({ jitless: true });

/**
 * Every project's board, in order (KB-ARCH-019): the Factory's lifecycle. The columns are fixed,
 * so nobody adds, renames, moves or deletes one, and every new task starts in the first.
 */
export const PROJECT_TASK_COLUMNS = [
  { id: "backlog", name: "Backlog" },
  { id: "factory-spec", name: "Spec" },
  { id: "factory-queued", name: "Queued" },
  { id: "factory-building", name: "Building" },
  { id: "factory-review", name: "In review" },
  { id: "factory-deploying", name: "Deploying" },
  { id: "factory-attention", name: "Needs attention" },
  { id: "done", name: "Done" },
] as const;
export type ProjectTaskColumn = (typeof PROJECT_TASK_COLUMNS)[number];
export const PROJECT_TASK_STATUSES = PROJECT_TASK_COLUMNS.map((column) => column.id) as [
  ProjectTaskColumn["id"],
  ...ProjectTaskColumn["id"][],
];
/** Where every new task starts. */
export const NEW_PROJECT_TASK_STATUS = "backlog" satisfies ProjectTaskColumn["id"];

export const PROJECT_TASK_LIMIT = 500;
export const PROJECT_TASK_NAME_MAX = 200;
export const PROJECT_TASK_DESCRIPTION_MAX = 10_000;
export const PROJECT_TASK_TAG_LIMIT = 10;
export const PROJECT_TASK_TAG_MAX = 32;

const singleLine = (text: string): boolean =>
  text.trim().length > 0 &&
  [...text].every((character) => {
    const code = character.charCodeAt(0);
    return code >= 32 && code !== 127 && code !== 0x2028 && code !== 0x2029;
  });

/** A task's column. */
export const projectTaskStatusSchema = z.enum(PROJECT_TASK_STATUSES);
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
  status: projectTaskStatusSchema,
  position: counter,
  revision: counter.min(1),
  createdAt: z.string().max(64),
  updatedAt: z.string().max(64),
});
export type ProjectTask = z.infer<typeof projectTaskSchema>;

/** A project's tasks in board order; every task method returns it. */
export const projectTaskBoardSchema = z.strictObject({
  tasks: z.array(projectTaskSchema).max(PROJECT_TASK_LIMIT),
  /**
   * Columns the project's Factory owns while it is on (KB-ARCH-019): a person cannot move or
   * create a task in them. Absent when there are none.
   */
  locked: z.array(projectTaskStatusSchema).max(PROJECT_TASK_COLUMNS.length).optional(),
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
      "Track tasks for each project the database knows, loaded or not, with a name, description and custom tags, in a kanban board or a list. Every board has the same fixed columns, the Factory's lifecycle: Backlog, Spec, Queued, Building, In review, Deploying, Needs attention and Done.",
    access:
      "Sidebar → Projects; Project picks the board's project or filters the list; New task (asks for the project when listing all); click a task card or row (or Enter on a card) for details; task card or row → More actions → Edit, Move up, down, to top or to bottom (board only), Move to <status> or Delete; drag a card to a position in any column; Alt+Arrow keys on a focused card; Tags field in the editor (Enter or comma adds a tag)",
    prerequisite: "database",
    agentAccess: "human-only",
    limitations:
      "Stored in the connected database by project path, so tasks outlast closing a project. Up to 500 tasks per project, 200-character single-line names, 10,000-character descriptions and 10 tags of up to 32 characters per task. The board shows one project, the active one by default. The list starts on all projects' tasks with a Project column, newest project first, up to 5,000 tasks; whole projects past that are left out and counted. Tasks are editable without opening their project; a forgotten project's tasks are hidden until it is added again. This browser remembers Kanban or List. Columns cannot be added, renamed, moved or deleted. New tasks always start at the top of Backlog; tasks moved to another column go to the top. The list sorts by project, column, then that order. Details are read-only; Edit opens the editor. Stale edits are refused. While a project's Factory is on, only the Factory moves tasks into Spec, Queued, Building, In review, Deploying and Needs attention. No agent or MCP access.",
    confirmation: "Deleting a task requires browser confirmation.",
    status: "shipped",
  },
} as const satisfies PluginManifest;
