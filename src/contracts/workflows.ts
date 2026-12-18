import { z } from "zod";
import { runIdSchema } from "./values.js";
import { workflowRoleSettingsShape } from "./workflow-roles.js";
import {
  WORKFLOW_STAGE_LIMITS,
  workflowStageIssues,
  workflowTaskPlacementShape,
} from "./workflow-stages.js";
import { workflowTemplateFieldsSchema, workflowTemplateUseSchema } from "./workflow-templates.js";

z.config({ jitless: true });

const text = z.string().trim().min(1).max(65_536);
const id = z.uuid();
const providerIdSchema = z.string().trim().min(1).max(128);
export const workflowTaskSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  instructions: text,
  verify: text,
  checks: z.array(z.string().trim().min(1).max(2_000)).max(30),
  ...workflowTaskPlacementShape,
});
const workflowFieldsSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  tasks: z.array(workflowTaskSchema).min(1).max(100).superRefine(workflowStageIssues),
});
export const workflowOriginSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("scheduled"),
    automationId: id,
    automationName: z.string().max(80),
    executionId: id,
    scheduledFor: z.iso.datetime().nullable(),
  }),
  /** Started by a project's Factory for a task whose spec a person approved. */
  z.strictObject({
    kind: z.literal("factory"),
    taskId: id,
    specId: id,
    specRevision: z.number().int().min(1),
  }),
  /** Started from a draft by the assistant in a project chat; `chatId` is the chat's run ID. */
  z.strictObject({
    kind: z.literal("chat"),
    chatId: runIdSchema,
    projectId: id,
  }),
]);
export type WorkflowOrigin = z.infer<typeof workflowOriginSchema>;
/**
 * Who asked for a change to a Workflow, when it was not the person on the Workflows page: the
 * assistant of a project chat, named by the chat's run ID (REQ-6.3).
 */
export const workflowActorSchema = z.strictObject({
  kind: z.literal("chat"),
  chatId: runIdSchema,
});
export type WorkflowActor = z.infer<typeof workflowActorSchema>;
export const workflowDraftSchema = workflowFieldsSchema.extend({
  repositoryToken: id,
  provider: providerIdSchema.optional(),
  repairs: z.number().int().min(0).max(30),
  retries: z.number().int().min(0).max(30),
  autoApprove: z.boolean(),
  /**
   * When true, a reached limit (a task's retries, the running time) always asks the person.
   * Absent, the run decides by its own judgement. Only the person sets this, in the wizard.
   */
  askAtLimits: z.boolean().optional(),
  /** Minutes one agent turn may run before a fresh-session retry; 0 or absent means no limit. */
  turnTimeoutMinutes: z.number().int().min(0).max(1_440).optional(),
  /** Minutes of active running time for the whole workflow; 0 or absent means no limit. */
  workflowTimeoutMinutes: z.number().int().min(0).max(10_080).optional(),
  /** Who verifies and coordinates, and how many tasks run at once. */
  ...workflowRoleSettingsShape(providerIdSchema),
  /** The template and values the tasks came from; the backend decides `modified` at review. */
  template: workflowTemplateUseSchema.optional(),
});
/**
 * A Workflow definition saved as a draft in a project: the project gives the repository, and a
 * draft is not tied to a template.
 */
export const workflowDraftDefinitionSchema = workflowDraftSchema.omit({
  repositoryToken: true,
  template: true,
});
export const workflowDraftReplySchema = z.strictObject({
  message: z.string().trim().min(1).max(16_000),
  // A model that asks a question sometimes writes "draft": null for the draft it omits.
  draft: workflowFieldsSchema
    .nullish()
    .transform((draft) => draft ?? undefined)
    .optional(),
});
export const workflowVerdictSchema = z.object({
  decision: z.enum(["accept", "reject"]),
  reason: z.string().max(65_536),
  checks: z
    .array(z.object({ command: text, passed: z.boolean(), evidence: text }))
    .max(30)
    .optional(),
  /**
   * The check commands the engine ran itself after the verifier accepted, in order, each with its
   * exit code (null when it was stopped or did not start) and how long it took. Absent in older
   * records and for a task without check commands.
   */
  ran: z
    .array(
      z.object({
        command: text,
        exitCode: z.number().int().nullable(),
        durationMs: z.number().int().nonnegative(),
        timedOut: z.boolean().optional(),
      }),
    )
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
      /** The choices a stop question offers; a choice is never a permission. */
      choices: z
        .array(z.object({ id: text, label: text, detail: text.optional() }))
        .max(32)
        .optional(),
      /** What the stopped step found, listed under the question. */
      findings: text.optional(),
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
        choices: z
          .array(z.object({ id: text, label: text, detail: text.optional() }))
          .max(32)
          .optional(),
        findings: text.optional(),
        taskIndex: z.number().int().nonnegative(),
        /**
         * Whether the task asks for permission, asks a question, or offers choices (a stop
         * question); absent in older records.
         */
        kind: z.enum(["permission", "question", "choice"]).optional(),
      }),
    )
    .max(100)
    .optional(),
  /** How the Workflow pauses or paused: when it was asked to, and whether a turn was cut short. */
  pause: z
    .object({
      /** While pausing: now, or once the running turn ends. */
      requested: z.enum(["now", "turnEnd"]).optional(),
      /** When the Workflow paused. */
      since: z.string().max(100).optional(),
      turnCutShort: z.boolean().optional(),
    })
    .optional(),
  attempts: z.array(z.string().max(65_536)).max(2_000),
  /**
   * The run's limits in one list: what each allows now, how much of it is used, and how much of
   * what it allows was added (by the person, the coordinator or the engine's own rule) after the plan's own limit was reached. `time` counts minutes of
   * running time; `retries` counts one task's fresh-session retries. Absent in older records.
   */
  limits: z
    .array(
      z.object({
        kind: z.enum(["time", "retries"]),
        taskIndex: z.number().int().nonnegative().optional(),
        used: z.number().int().nonnegative(),
        allowed: z.number().int().nonnegative(),
        added: z.number().int().nonnegative(),
      }),
    )
    .max(101)
    .optional(),
  /**
   * What was done with the run's finished work after its tasks (push, pull request, review,
   * merge), oldest first, one line per step. Absent for a run nothing was delivered from.
   */
  delivery: z
    .array(z.object({ stage: text, note: text, at: text }))
    .max(50)
    .optional(),
  /**
   * The step chosen in answer to the run's last delivery question, while the run is completed
   * and the caller (the Factory) has the step to take: the choice's id, its label and the note.
   */
  handedBack: z
    .object({ choice: text.max(256), label: text.max(256), note: text.optional() })
    .optional(),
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
  z.strictObject({
    action: z.literal("start"),
    ...form,
    approvalId: id,
    /** The saved draft the wizard was opened from; it is deleted once the Workflow exists. */
    draftId: id.optional(),
  }),
  z.strictObject({ action: z.literal("read"), id }),
  z.strictObject({ action: z.literal("events"), id, after: z.number().int().nonnegative() }),
  z.strictObject({ action: z.literal("diff"), id, offset: z.number().int().nonnegative() }),
  z.strictObject({
    action: z.literal("answer"),
    id,
    questionId: z.uuid(),
    /** The answer; with `choice`, the note that goes with it (the choice's label when none). */
    answer: text,
    /** One of the choices a stop question offers, by id. */
    choice: text.max(256).optional(),
  }),
  z.strictObject({
    action: z.literal("message"),
    id,
    message: text,
    /** The index of the task the message is for; absent for every task being worked on. */
    task: z.number().int().nonnegative().max(99).optional(),
  }),
  z.strictObject({
    action: z.literal("pause"),
    id,
    /** Pause now, or after the current agent turn ends; absent means now. */
    at: z.enum(["now", "turnEnd"]).optional(),
  }),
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
  /**
   * Use a project's repository and keep it for the life of the form (a spec's plan runs in the
   * spec's project). The project is named as plugin requests name it, by its stored ID with the
   * database epoch; the backend resolves and checks it.
   */
  z.strictObject({
    action: z.literal("projectRepository"),
    formId: id,
    projectId: id,
    databaseEpoch: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  }),
  /** Use the repository a saved draft belongs to, fixed for the life of the form. */
  z.strictObject({ action: z.literal("draftRepository"), formId: id, draftId: id }),
  /** The person deletes a saved draft on the Workflows page, after confirming. */
  z.strictObject({
    action: z.literal("deleteDraft"),
    draftId: id,
    revision: z.number().int().min(1),
  }),
]);
export type WorkflowRequest = z.infer<typeof workflowRequestSchema>;
export type WorkflowDraft = z.infer<typeof workflowDraftSchema>;
export type WorkflowDraftDefinition = z.infer<typeof workflowDraftDefinitionSchema>;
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
/** One change to a draft, kept with it until it starts (REQ-6.3). */
export interface WorkflowDraftHistoryEntry {
  at: string;
  action: "create" | "save" | "start" | "delete";
  /** The chat that made the change; absent when the person made it on the Workflows page. */
  chatId?: string;
}
/**
 * An unstarted Workflow definition saved in a project, replaced whole at each revision. The
 * project's repository is fixed when the draft is created.
 */
export interface WorkflowDraftRecord {
  id: string;
  repository: string;
  repositoryIdentity: string;
  definition: WorkflowDraftDefinition;
  /** The branch the Workflow starts from: the project folder's branch when the draft was made. */
  baseBranch?: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  createdBy: WorkflowActor;
  /** Changes, oldest first, at most 50. */
  history: WorkflowDraftHistoryEntry[];
}
export interface WorkflowList {
  entries: WorkflowRecord[];
  /** Unstarted drafts of the listed projects, newest first; absent from older backends. */
  drafts?: WorkflowDraftRecord[];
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
  /** Said on the workflow while its record is held at its last saved copy. */
  note?: string;
}
