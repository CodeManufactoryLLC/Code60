import { z } from "zod";
import { workflowRoleSettingsShape } from "./workflow-roles.js";
import { workflowTemplateFieldsSchema, workflowTemplateUseSchema } from "./workflow-templates.js";

z.config({ jitless: true });

const text = z.string().trim().min(1).max(65_536);
const id = z.uuid();
const providerIdSchema = z.string().trim().min(1).max(128);
/** Limits of a staged plan (KB-ARCH-017 section 2.1). */
export const WORKFLOW_STAGE_LIMITS = { stages: 12, lane: 40, id: 32, needs: 20 } as const;
/** The lanes a person can choose: Lane A to Lane L, as in a spec's plan. */
export const WORKFLOW_LANES: readonly string[] = Array.from(
  { length: 12 },
  (_, index) => `Lane ${String.fromCharCode(65 + index)}`,
);
const taskId = z
  .string()
  .max(WORKFLOW_STAGE_LIMITS.id)
  .regex(/^[A-Za-z][A-Za-z0-9]*(?:[-.][A-Za-z0-9]+)*$/, "Use an id such as T3");
/**
 * Where a task sits in a staged plan. Tasks in one stage run at the same time, each in its own
 * lane; a task may need only tasks from earlier stages. A plan without stages runs its tasks
 * one after another.
 */
export const workflowTaskPlacementShape = {
  id: taskId.optional(),
  stage: z.number().int().min(1).max(WORKFLOW_STAGE_LIMITS.stages).optional(),
  lane: z.string().trim().min(1).max(WORKFLOW_STAGE_LIMITS.lane).optional(),
  needs: z.array(taskId).max(WORKFLOW_STAGE_LIMITS.needs).optional(),
};
export interface WorkflowTaskPlacement {
  id?: string | undefined;
  stage?: number | undefined;
  lane?: string | undefined;
  needs?: readonly string[] | undefined;
}
/** True when the plan places its tasks in stages. */
export const isStagedWorkflow = (tasks: readonly WorkflowTaskPlacement[]): boolean =>
  tasks.some((task) => task.stage !== undefined);
/** Problems with the stages, lanes and needs of a plan; none for a plan without stages. */
export function workflowStageProblems(tasks: readonly WorkflowTaskPlacement[]): string[] {
  if (!isStagedWorkflow(tasks)) {
    return tasks.some((task) => task.lane !== undefined || task.needs?.length)
      ? ["Give every task a stage before you use lanes or needs."]
      : [];
  }
  const problems: string[] = [];
  if (tasks.some((task) => task.stage === undefined || !task.id || !task.lane))
    problems.push("In a plan with stages, give every task an id, a stage and a lane.");
  const ids = tasks.flatMap((task) => (task.id ? [task.id] : []));
  if (new Set(ids).size !== ids.length) problems.push("Each task id must be unique.");
  const earlier = new Set<string>();
  let stage = 0;
  let current: WorkflowTaskPlacement[] = [];
  const close = () => {
    const lanes = current.flatMap((task) => (task.lane ? [task.lane] : []));
    if (new Set(lanes).size !== lanes.length)
      problems.push(
        `Stage ${stage} has two tasks in one lane. Tasks in one stage run at the same time.`,
      );
    for (const task of current) if (task.id) earlier.add(task.id);
    current = [];
  };
  for (const task of tasks) {
    if (task.stage === undefined) continue;
    if (task.stage < stage) {
      problems.push("List the tasks in stage order.");
      break;
    }
    if (task.stage > stage) {
      close();
      stage = task.stage;
    }
    for (const need of task.needs ?? [])
      if (!earlier.has(need))
        problems.push(
          `${task.id ?? "A task"} needs ${need}, which must be a task in an earlier stage.`,
        );
    current.push(task);
  }
  close();
  return [...new Set(problems)];
}
const stageIssues = (
  tasks: readonly WorkflowTaskPlacement[],
  context: { addIssue(issue: { code: "custom"; message: string }): void },
): void => {
  for (const message of workflowStageProblems(tasks)) context.addIssue({ code: "custom", message });
};
export const workflowTaskSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  instructions: text,
  verify: text,
  checks: z.array(z.string().trim().min(1).max(2_000)).max(30),
  ...workflowTaskPlacementShape,
});
const workflowFieldsSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  tasks: z.array(workflowTaskSchema).min(1).max(100).superRefine(stageIssues),
});
export const workflowOriginSchema = z.strictObject({
  kind: z.literal("scheduled"),
  automationId: id,
  automationName: z.string().max(80),
  executionId: id,
  scheduledFor: z.iso.datetime().nullable(),
});
export type WorkflowOrigin = z.infer<typeof workflowOriginSchema>;
export const workflowDraftSchema = workflowFieldsSchema.extend({
  repositoryToken: id,
  provider: providerIdSchema.optional(),
  repairs: z.number().int().min(0).max(30),
  retries: z.number().int().min(0).max(30),
  autoApprove: z.boolean(),
  /** Minutes one agent turn may run before a fresh-session retry; 0 or absent means no limit. */
  turnTimeoutMinutes: z.number().int().min(0).max(1_440).optional(),
  /** Minutes of active running time for the whole workflow; 0 or absent means no limit. */
  workflowTimeoutMinutes: z.number().int().min(0).max(10_080).optional(),
  /** Who verifies and coordinates, and how many tasks run at once (KB-ARCH-017). */
  ...workflowRoleSettingsShape(providerIdSchema),
  /** The template and values the tasks came from; the backend decides `modified` at review. */
  template: workflowTemplateUseSchema.optional(),
});
export const workflowDraftReplySchema = z.strictObject({
  message: z.string().trim().min(1).max(16_000),
  draft: workflowFieldsSchema.optional(),
});
export const workflowVerdictSchema = z.object({
  decision: z.enum(["accept", "reject"]),
  reason: z.string().max(65_536),
  checks: z
    .array(z.object({ command: text, passed: z.boolean(), evidence: text }))
    .max(30)
    .optional(),
});
export const workflowSnapshotSchema = z.object({
  runId: id,
  provider: providerIdSchema.optional(),
  planRevision: z.number().int().nonnegative().optional(),
  status: z.enum([
    "running",
    "pausing",
    "paused",
    "needs_input",
    "completed",
    "failed",
    "cancelled",
  ]),
  tasks: z
    .array(
      z.object({
        index: z.number().int().nonnegative(),
        name: text,
        id: z.string().max(WORKFLOW_STAGE_LIMITS.id).optional(),
        stage: z.number().int().positive().optional(),
        lane: z.string().max(WORKFLOW_STAGE_LIMITS.lane).optional(),
        needs: z.array(z.string().max(WORKFLOW_STAGE_LIMITS.id)).optional(),
        state: z.enum([
          "pending",
          "pausing",
          "paused",
          "implementing",
          "verifying",
          "repairing",
          "needs_input",
          "accepted",
          "failed",
          "cancelled",
        ]),
      }),
    )
    .min(1)
    .max(100),
  activeTaskIndex: z.number().int().nonnegative().nullable(),
  eventCursor: z.number().int().nonnegative(),
  phase: z.enum(["worker", "verifier"]).optional(),
  task: text.optional(),
  reason: z.string().max(65_536).optional(),
  decision: z
    .object({
      id,
      text,
      options: z
        .array(z.object({ id: text, name: text }))
        .max(32)
        .optional(),
    })
    .optional(),
  /** Every question that waits for an answer, with the task that asked it. */
  decisions: z
    .array(
      z.object({
        id,
        text,
        options: z
          .array(z.object({ id: text, name: text }))
          .max(32)
          .optional(),
        taskIndex: z.number().int().nonnegative(),
      }),
    )
    .max(100)
    .optional(),
  attempts: z.array(z.string().max(65_536)).max(2_000),
  accepted: z
    .array(
      z.object({
        name: text,
        result: text,
        revision: text,
        worker: text,
        verifier: text,
        verdict: workflowVerdictSchema,
      }),
    )
    .max(100),
  result: text.optional(),
  verdict: z
    .object({ decision: z.enum(["accept", "reject"]), reason: z.string().max(65_536) })
    .optional(),
});
export const workflowEventsSchema = z.object({
  events: z
    .array(
      z.object({
        sequence: z.number().int().positive(),
        time: z.string().max(100),
        kind: z.string().max(100),
        detail: z.record(z.string().max(100), z.unknown()),
      }),
    )
    .max(100),
});
export const workflowDiffSchema = z.object({
  content: z
    .string()
    .max(100_000)
    .regex(/^[A-Za-z0-9+/=]*$/),
  nextOffset: z.number().int().nonnegative().nullable(),
  revision: text.optional(),
});
const form = { formId: id, revision: z.number().int().nonnegative() };
export const workflowRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("pickRepository"), formId: id }),
  z.strictObject({ action: z.literal("review"), ...form, draft: workflowDraftSchema }),
  z.strictObject({ action: z.literal("start"), ...form, approvalId: id }),
  z.strictObject({ action: z.literal("read"), id }),
  z.strictObject({ action: z.literal("events"), id, after: z.number().int().nonnegative() }),
  z.strictObject({ action: z.literal("diff"), id, offset: z.number().int().nonnegative() }),
  z.strictObject({ action: z.literal("answer"), id, questionId: z.uuid(), answer: text }),
  z.strictObject({
    action: z.literal("message"),
    id,
    message: text,
    /** The index of the task the message is for; absent for every task being worked on. */
    task: z.number().int().nonnegative().max(99).optional(),
  }),
  z.strictObject({ action: z.literal("pause"), id }),
  z.strictObject({ action: z.literal("resume"), id }),
  z.strictObject({ action: z.literal("cancel"), id }),
  z.strictObject({ action: z.literal("recover"), id }),
  z.strictObject({ action: z.literal("invalidate"), ...form }),
  z.strictObject({ action: z.literal("disposeForm"), formId: id }),
  z.strictObject({
    action: z.literal("draft"),
    ...form,
    requestId: id,
    repositoryToken: id.optional(),
    fields: z.strictObject({
      name: z.string().max(160),
      tasks: z
        .array(
          z.strictObject({
            name: z.string().max(65_536),
            instructions: z.string().max(65_536),
            verify: z.string().max(65_536),
            checks: z.array(z.string().max(65_536)).max(30).optional(),
            // Where the task sits, so the assistant sees the stages and can keep them. A draft
            // may be unfinished, so the stage rules are checked on the reply and at review.
            id: z.string().max(WORKFLOW_STAGE_LIMITS.id).optional(),
            stage: z.number().int().min(1).max(WORKFLOW_STAGE_LIMITS.stages).optional(),
            lane: z.string().max(WORKFLOW_STAGE_LIMITS.lane).optional(),
            needs: z
              .array(z.string().max(WORKFLOW_STAGE_LIMITS.id))
              .max(WORKFLOW_STAGE_LIMITS.needs)
              .optional(),
          }),
        )
        .max(100),
    }),
    messages: z
      .array(
        z.strictObject({
          role: z.enum(["user", "assistant"]),
          text: z.string().min(1).max(16_000),
        }),
      )
      .min(1)
      .max(20),
  }),
  z.strictObject({ action: z.literal("cancelDraft"), formId: id, requestId: id.optional() }),
  z.strictObject({ action: z.literal("templates") }),
  z.strictObject({
    action: z.literal("saveTemplate"),
    /** Absent for a new template. */
    id: id.optional(),
    /** The revision being replaced; 0 for a new template. */
    revision: z.number().int().nonnegative(),
    template: workflowTemplateFieldsSchema,
  }),
  z.strictObject({
    action: z.literal("deleteTemplate"),
    id,
    revision: z.number().int().nonnegative(),
  }),
  /** Reuse the repository a template last started in; the backend holds and rechecks it. */
  z.strictObject({ action: z.literal("templateRepository"), formId: id, templateId: id }),
]);
export type WorkflowRequest = z.infer<typeof workflowRequestSchema>;
export type WorkflowDraft = z.infer<typeof workflowDraftSchema>;
export type WorkflowDraftReply = z.infer<typeof workflowDraftReplySchema>;
export type WorkflowSnapshot = z.infer<typeof workflowSnapshotSchema>;
export type WorkflowEvent = z.infer<typeof workflowEventsSchema>["events"][number];
export interface WorkflowRepository {
  token: string;
  label: string;
  /** True when another workflow is active or uncertain in this repository right now. */
  busy?: boolean;
}
export interface WorkflowProviderOption {
  id: string;
  name: string;
  ready: boolean;
}
export interface WorkflowRecord {
  stopPending?: boolean;
  id: string;
  name: string;
  repository: string;
  worktree: string;
  branch: string;
  baseBranch?: string;
  baseline: string;
  repositoryIdentity: string;
  repositoryGitIdentity: string;
  worktreeIdentity: string;
  definition: Omit<WorkflowDraft, "repositoryToken">;
  origin?: WorkflowOrigin;
  key: string;
  createdAt: string;
  snapshot?: WorkflowSnapshot;
  updatedAt?: string;
  state: "preparing" | "preparation_failed" | "starting" | "submitted" | "uncertain";
}
export interface WorkflowList {
  entries: WorkflowRecord[];
  providers: WorkflowProviderOption[];
  defaultProvider: string | null;
}
export interface WorkflowReview {
  approvalId: string;
  repository: string;
  draft: WorkflowDraft;
}
export interface WorkflowRead {
  record: WorkflowRecord;
  error?: string;
}
