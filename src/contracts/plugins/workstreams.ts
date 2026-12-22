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

/** Steps done and in all, for a task's progress. */
export function taskProgress(task: Pick<WorkstreamTaskFile, "steps">) {
  const steps = task.steps ?? [];
  return { done: steps.filter((entry) => entry.done === true).length, total: steps.length };
}
