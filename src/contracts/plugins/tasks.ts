import { z } from "zod";
import type { PluginManifest } from "./plugin.js";

z.config({ jitless: true });

/**
 * Where a task stands. Every task has exactly one spec and every spec one task; the
 * status follows that spec and the work done on it. A person changes it only through the moves in
 * `PROJECT_TASK_MOVES`, Add To Factory Queue and Run Manually.
 */
export const PROJECT_TASK_STATUS_LIST = [
  { id: "spec", name: "Draft" },
  { id: "ready", name: "Ready" },
  { id: "factory-queued", name: "Queued" },
  { id: "factory-building", name: "Building" },
  { id: "factory-review", name: "In review" },
  { id: "factory-deploying", name: "Deploying" },
  { id: "running", name: "Running" },
  { id: "factory-attention", name: "Needs attention" },
  { id: "done", name: "Done" },
] as const;
export type ProjectTaskStatusEntry = (typeof PROJECT_TASK_STATUS_LIST)[number];
export const PROJECT_TASK_STATUSES = PROJECT_TASK_STATUS_LIST.map((entry) => entry.id) as [
  ProjectTaskStatusEntry["id"],
  ...ProjectTaskStatusEntry["id"][],
];
/** Where every new task starts: its spec is still being written. */
export const NEW_PROJECT_TASK_STATUS = "spec" satisfies ProjectTaskStatusEntry["id"];

/** The words for a status. */
export const projectTaskStatusName = (status: string): string =>
  PROJECT_TASK_STATUS_LIST.find((entry) => entry.id === status)?.name ?? status;

/**
 * The statuses a person sends a task to by hand, and the statuses each move starts from. Back to
 * Ready takes a task out of the queue or stops the work on it; a task whose spec is not fully
 * approved goes to Spec instead.
 */
export const PROJECT_TASK_MOVES = {
  ready: [
    "factory-queued",
    "factory-building",
    "factory-review",
    "factory-deploying",
    "running",
    "factory-attention",
    "done",
  ],
  done: ["ready", "running", "factory-attention"],
} as const satisfies Record<string, readonly ProjectTaskStatusEntry["id"][]>;
export type ProjectTaskMove = keyof typeof PROJECT_TASK_MOVES;
export const PROJECT_TASK_MOVE_LABELS = {
  ready: "Back to Ready",
  done: "Mark done",
} as const satisfies Record<ProjectTaskMove, string>;

/** The moves a person can make from `status`, in menu order. */
export const projectTaskMoves = (status: string): ProjectTaskMove[] =>
  (Object.keys(PROJECT_TASK_MOVES) as ProjectTaskMove[]).filter((move) =>
    (PROJECT_TASK_MOVES[move] as readonly string[]).includes(status),
  );

/** Where Add To Factory Queue starts: every step of the spec is approved. */
export const QUEUE_FROM_STATUS = "ready" satisfies ProjectTaskStatusEntry["id"];
/** The Factory's queue, the only status whose order a person sets: it builds the first task. */
export const QUEUE_STATUS = "factory-queued" satisfies ProjectTaskStatusEntry["id"];
/** Where Run Manually starts. */
export const RUN_MANUALLY_STATUSES = [
  "ready",
  "factory-attention",
  "done",
] as const satisfies readonly ProjectTaskStatusEntry["id"][];
export const canRunManually = (status: string): boolean =>
  (RUN_MANUALLY_STATUSES as readonly string[]).includes(status);

export const PROJECT_TASK_LIMIT = 500;
/** A task's name is its spec's title, so it has the same limit. */
export const PROJECT_TASK_NAME_MAX = 120;
/** What a new task's spec starts from: its intent, so it has the intent's limit. */
export const PROJECT_TASK_DESCRIPTION_MAX = 2_000;
export const PROJECT_TASK_TAG_LIMIT = 10;
export const PROJECT_TASK_TAG_MAX = 32;

const singleLine = (text: string): boolean =>
  text.trim().length > 0 &&
  [...text].every((character) => {
    const code = character.charCodeAt(0);
    return code >= 32 && code !== 127 && code !== 0x2028 && code !== 0x2029;
  });

/** A task's status. */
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
    .max(PROJECT_TASK_DESCRIPTION_MAX, "Use at most 2,000 characters")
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

/**
 * The GitHub issue a spec was made from with Make spec, by number in the repository of the
 * task's own project. A project has at most one spec per issue.
 */
export const projectTaskIssueSchema = z.strictObject({
  number: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
});
export type ProjectTaskIssue = z.infer<typeof projectTaskIssueSchema>;

/**
 * A saved task. It has no description of its own: the description a person gives a new task
 * becomes its spec's intent.
 */
export const projectTaskSchema = projectTaskFieldsSchema.omit({ description: true }).extend({
  id: z.string().uuid(),
  /** The task's spec; each spec belongs to exactly one task. */
  specId: z.string().uuid(),
  /** Absent for a spec not made from a GitHub issue. */
  issue: projectTaskIssueSchema.optional(),
  status: projectTaskStatusSchema,
  position: counter,
  revision: counter.min(1),
  createdAt: z.string().max(64),
  updatedAt: z.string().max(64),
});
export type ProjectTask = z.infer<typeof projectTaskSchema>;

/** A project's tasks in status order, then queue order; every task method returns it. */
export const projectTaskBoardSchema = z.strictObject({
  tasks: z.array(projectTaskSchema).max(PROJECT_TASK_LIMIT),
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
  label: "Projects",
  defaultEnabled: true,
  switchable: false,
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
    label: "Projects",
    purpose:
      "Track the work of each project the database knows, loaded or not, as a list of specs with a name, tags and a status. A spec is the unit of work; the tasks of its plan are its steps. New spec on the list creates a spec, as does a spec written on the Specs page or by a chat, and deleting it removes it everywhere. The status follows the spec and the work: Draft, Ready, Queued, Building, In review, Deploying, Running, Needs attention and Done.",
    access:
<<<<<<< HEAD
      "Sidebar → Projects shows one project, the first known project until Project chooses another, in tabs that stay as the project changes: Specs lists its specs; Pull requests lists its open pull requests with checks, then merged ones newest first, and Issues its open issues, each title linking to GitHub, read only while shown; an issue's Actions → Make spec creates a spec from it and opens it, or Open spec once it has one; Chats lists its chats (open projects only), a row opening the chat; Settings holds its Factory, or New Factory when it has none; on Specs, New spec creates the spec and opens it; click a row for details; a row's Actions → Edit, Open spec, Add To Factory Queue (Ready), Run Manually (Ready, Needs attention, Done), Back to Ready, Mark done, Move up, down, to top or to bottom (Queued only) or Delete; Tags field in the editor (Enter or comma adds a tag); every project's specs, with the same Actions and New spec, are on Factory → Line",
=======
      "Sidebar → Projects shows one project, the first known project until Project chooses another, in tabs that stay as the project changes: Specs lists its specs; Pull requests lists its open pull requests with checks, then merged ones newest first, and Issues its open issues, each title linking to GitHub, read only while shown; Chats lists its chats (open projects only), a row opening the chat; Settings holds its Factory, or New Factory when it has none; on Specs, New spec creates the spec and opens it; click a row for details; a row's Actions → Edit, Open spec, Add To Factory Queue (Ready), Run Manually (Ready, Needs attention, Done), Back to Ready, Mark done, Move up, down, to top or to bottom (Queued only) or Delete; Tags field in the editor (Enter or comma adds a tag); every project's specs, with the same Actions and New spec, are on Factory → Line",
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
    prerequisite: "database",
    agentAccess: "human-only",
    limitations:
      "Stored in the connected database by project path, so specs outlast closing a project. Up to 500 specs per project, 120-character single-line names (the spec's title), a 2,000-character description that becomes the new spec's intent, and 10 tags of up to 32 characters per spec. The Line reads every project's specs, newest project first, up to 5,000 specs; whole projects past that are left out and counted. Specs are editable without opening their project; a forgotten project's specs are hidden until it is added again. Make spec names the spec for the issue's title and starts its intent from the issue's body, cut to 2,000 characters, read from GitHub only while the project is open (otherwise the title alone); the spec keeps the issue's number, and an issue has one spec per project. A new spec starts in Draft. Approving every step moves it to Ready; a chat writing a step again moves a Ready, Queued, Needs attention or Done spec back to Draft. Add To Factory Queue puts it at the end of Queued; Run Manually opens the Workflows wizard and the spec shows Running until that workflow completes (Done) or fails, is cancelled or is gone (Needs attention). Back to Ready takes a spec out of the queue and stops the Factory's work on it. Only the Factory moves specs into Building, In review and Deploying. The list sorts by status, then queue order. Details are read-only; Edit opens the editor. Stale edits are refused. No agent or MCP access.",
    confirmation: "Deleting a spec requires browser confirmation.",
    status: "shipped",
  },
} as const satisfies PluginManifest;
