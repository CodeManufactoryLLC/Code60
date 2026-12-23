import { z } from "zod";

// Keep code generation disabled when this module is imported directly.
z.config({ jitless: true });

export const WORKSTREAM_LIMITS = {
  title: 120,
  request: 20_000,
  taskTitle: 200,
  notes: 20_000,
  step: 300,
  steps: 100,
  links: 200,
  question: 2_000,
  /** Task folders read for one workstream. */
  tasks: 1_000,
  /** Progress boxes shown before the row shows a count instead. */
  boxes: 10,
  /** The longest daily limit is a whole day of one agent, times this many agents. */
  dailyMinutes: 24 * 60 * 10,
  /** A pull request's text, and what an agent asks a reviewer to look at. */
  pullText: 60_000,
  reviewBrief: 20_000,
  /** What is kept of a re-orientation brief. */
  brief: 8_000,
} as const;

export const WORKSTREAM_TASK_FORMAT = 1;
export const WORKSTREAM_TASK_STATUSES = [
  "open",
  "in_progress",
  "blocked",
  "done",
  "cancelled",
] as const;
export type WorkstreamTaskStatus = (typeof WORKSTREAM_TASK_STATUSES)[number];
export const isFinishedTask = (status: WorkstreamTaskStatus) =>
  status === "done" || status === "cancelled";

const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !/[\r\n\0]/.test(value), "must be a single line");
/** A task's folder name, which is also its id. */
export const workstreamTaskId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,79}$/, "use lowercase letters, digits and hyphens");
const runId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

// Loose objects: a field Code60 does not know is kept when the file is written again.
const step = z.looseObject({
  text: line(WORKSTREAM_LIMITS.step),
  done: z.boolean().optional(),
  agent: runId.optional(),
});
const agentLink = z.looseObject({ id: runId, label: z.string().max(200).optional() });
const fileLink = z.looseObject({ path: z.string().min(1).max(4_096) });
const pullRequestLink = z.looseObject({
  repository: z.string().min(1).max(256),
  number: z.number().int().positive(),
});

/** `tasks/<id>/task.json`, the only authoritative copy of a task. */
export const workstreamTaskFileSchema = z.looseObject({
  format: z.literal(WORKSTREAM_TASK_FORMAT),
  id: workstreamTaskId,
  title: line(WORKSTREAM_LIMITS.taskTitle),
  status: z.enum(WORKSTREAM_TASK_STATUSES),
  notes: z.string().max(WORKSTREAM_LIMITS.notes).optional(),
  steps: z.array(step).max(WORKSTREAM_LIMITS.steps).optional(),
  agents: z.array(agentLink).max(WORKSTREAM_LIMITS.links).optional(),
  files: z.array(fileLink).max(WORKSTREAM_LIMITS.links).optional(),
  pullRequests: z.array(pullRequestLink).max(WORKSTREAM_LIMITS.links).optional(),
  project: z.string().max(4_096).optional(),
});
export type WorkstreamTaskFile = z.infer<typeof workstreamTaskFileSchema>;

/** A task with the digest of the file it was read from, which every change must name. */
export const workstreamTaskSchema = z.strictObject({
  task: workstreamTaskFileSchema,
  digest: z.string(),
  modified: z.string(),
});
export type WorkstreamTask = z.infer<typeof workstreamTaskSchema>;

const stepInput = z.strictObject({
  text: line(WORKSTREAM_LIMITS.step),
  done: z.boolean().optional(),
  agent: runId.optional(),
});
/** What a person or an agent may set on a task. `steps` replaces the whole list. */
export const workstreamTaskChangesSchema = z.strictObject({
  title: line(WORKSTREAM_LIMITS.taskTitle).optional(),
  status: z.enum(WORKSTREAM_TASK_STATUSES).optional(),
  notes: z.string().max(WORKSTREAM_LIMITS.notes).optional(),
  steps: z.array(stepInput).max(WORKSTREAM_LIMITS.steps).optional(),
  files: z
    .array(z.strictObject({ path: z.string().min(1).max(4_096) }))
    .max(200)
    .optional(),
});
export type WorkstreamTaskChanges = z.infer<typeof workstreamTaskChangesSchema>;

/** How far a workstream's agents may go without asking, in order (REQ-9.1). */
export const WORKSTREAM_AUTONOMY = ["report", "pull_request", "merge"] as const;
export type WorkstreamAutonomy = (typeof WORKSTREAM_AUTONOMY)[number];

/** The two things Code60 enforces for a workstream. Only a person changes them. */
export const workstreamLimitsSchema = z.strictObject({
  autonomy: z.enum(WORKSTREAM_AUTONOMY),
  /** Minutes of agent time a day, over all its agents; null for no limit. */
  dailyMinutes: z.number().int().min(1).max(WORKSTREAM_LIMITS.dailyMinutes).nullable(),
});
export type WorkstreamLimits = z.infer<typeof workstreamLimitsSchema>;
export const DEFAULT_WORKSTREAM_LIMITS: WorkstreamLimits = {
  autonomy: "merge",
  dailyMinutes: null,
};

/** What a workstream's agents can send to GitHub. A review is recorded with them, never limited. */
export const WORKSTREAM_ACTION_KINDS = [
  "push",
  "open",
  "edit",
  "comment",
  "rerun",
  "state",
  "merge",
  "review",
] as const;
export type WorkstreamActionKind = (typeof WORKSTREAM_ACTION_KINDS)[number];
/** `unknown`: no answer came back, or Code60 stopped first, so it may or may not have happened. */
export const WORKSTREAM_ACTION_STATUSES = [
  "waiting",
  "started",
  "done",
  "failed",
  "unknown",
  "declined",
  "replaced",
] as const;
export type WorkstreamActionStatus = (typeof WORKSTREAM_ACTION_STATUSES)[number];

/** One action past the limit, waiting for the person to confirm exactly it (REQ-9.2). */
export const workstreamConfirmationSchema = z.strictObject({
  id: z.uuid(),
  kind: z.enum(WORKSTREAM_ACTION_KINDS),
  /** What the button does, such as "Merge pull request 412". */
  title: z.string(),
  /** What it is about: a pull request's title, a comment's text. */
  about: z.string().optional(),
  branch: z.string().optional(),
  commit: z.string().optional(),
  url: z.string().optional(),
  askedAt: z.string(),
});
export type WorkstreamConfirmation = z.infer<typeof workstreamConfirmationSchema>;

const pullChecks = z.strictObject({
  state: z.enum(["success", "failure", "pending", "none"]),
  total: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
});
/** One of the workstream's pull requests, as last read, with what was done with it (REQ-3.5). */
export const workstreamPullSchema = z.strictObject({
  repository: z.string(),
  number: z.number().int().positive(),
  title: z.string(),
  branch: z.string(),
  base: z.string(),
  head: z.string(),
  state: z.enum(["open", "queued", "merged", "closed"]),
  checks: pullChecks.optional(),
  /** Opened or merged by something else than Code60's own tools. */
  openedOutside: z.boolean(),
  mergedOutside: z.boolean(),
  /**
   * The last independent review Code60 ran: of the head commit, of an earlier one, or none. A
   * merged pull request with `none` was merged without one.
   */
  review: z.enum(["approved", "changes", "earlier", "none"]),
  taskId: workstreamTaskId.optional(),
  /** When GitHub says it was merged. Absent for one not merged, or merged before this was kept. */
  mergedAt: z.string().optional(),
  /** When Code60 last saved a change to this record, which is never before its merge. */
  updatedAt: z.string(),
});
export type WorkstreamPull = z.infer<typeof workstreamPullSchema>;

export const WORKSTREAM_ANSWERS = ["approve", "disagree", "change"] as const;
export type WorkstreamAnswer = (typeof WORKSTREAM_ANSWERS)[number];

export const workstreamQuestionSchema = z.strictObject({
  id: z.uuid(),
  question: z.string(),
  /** The workspace file shown with the question; approving keeps this exact version. */
  path: z.string().optional(),
  digest: z.string().optional(),
  askedAt: z.string(),
});
export type WorkstreamQuestion = z.infer<typeof workstreamQuestionSchema>;

export const workstreamSummarySchema = z.strictObject({
  id: z.uuid(),
  projectId: z.uuid(),
  title: z.string(),
  archived: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  tasks: z.array(workstreamTaskSchema),
  /** Task folders whose file could not be read, with why. */
  unreadable: z.array(z.strictObject({ id: z.string(), problem: z.string() })),
  questions: z.array(workstreamQuestionSchema),
  limits: workstreamLimitsSchema,
  /** Agent time today, counted only while there is a limit. */
  minutesToday: z.number().int().nonnegative().optional(),
  confirmations: z.array(workstreamConfirmationSchema),
  pullRequests: z.array(workstreamPullSchema),
  /** The Work Owner's last re-orientation brief (REQ-6.1). */
  brief: z.strictObject({ text: z.string(), at: z.string() }).optional(),
  /** A new brief is asked for and not written yet. */
  briefing: z.enum(["waiting", "writing"]).nullable(),
  /** An independent review runs now. */
  reviewing: z.boolean(),
  /** The workspace folder is missing or could not be read. */
  problem: z.string().optional(),
});
export type WorkstreamSummary = z.infer<typeof workstreamSummarySchema>;

export const workstreamFileEntrySchema = z.strictObject({
  path: z.string(),
  directory: z.boolean(),
  modified: z.string(),
});
export type WorkstreamFileEntry = z.infer<typeof workstreamFileEntrySchema>;
export const workstreamFileSchema = z.strictObject({
  path: z.string(),
  text: z.string(),
  digest: z.string(),
  modified: z.string(),
});
export type WorkstreamFile = z.infer<typeof workstreamFileSchema>;

/** Whether the workstream has used up today's agent time, so no further turns start. */
export const timeReached = (
  summary: Pick<WorkstreamSummary, "minutesToday"> & { limits: WorkstreamLimits },
): boolean =>
  summary.limits.dailyMinutes !== null &&
  (summary.minutesToday ?? 0) >= summary.limits.dailyMinutes;

/** Steps done and in all, for a task's progress. */
export function taskProgress(task: Pick<WorkstreamTaskFile, "steps">) {
  const steps = task.steps ?? [];
  return { done: steps.filter((entry) => entry.done === true).length, total: steps.length };
}
