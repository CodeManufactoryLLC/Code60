import { z } from "zod";

// Keep code generation disabled when this module is imported directly.
z.config({ jitless: true });

import { automationScheduleSchema, isoInstant } from "./schedule-times.js";
import {
  conversationScheduleSchema,
  SCHEDULE_LIMITS,
  scheduleDraftSchema,
  scheduleIdSchema,
  scheduleNoticeSchema,
  scheduleOwnerSchema,
} from "./schedules.js";
import { durationSchema, isAbsoluteLocalPath, TOOL_KINDS } from "./values.js";
import { workflowRoleSettingsShape } from "./workflow-roles.js";
import { workflowTemplateUseSchema } from "./workflow-templates.js";
import { workflowTaskSchema } from "./workflows.js";

export { type AutomationSchedule, automationScheduleSchema } from "./schedule-times.js";

/** Version of the local scheduler service protocol and its private state file. */
export const AUTOMATION_PROTOCOL_VERSION = 2;
const LEGACY_AUTOMATION_STATE_FORMAT = 1;
/** Format 3 adds conversation schedules, held conversations and the person's change notices. */
export const AUTOMATION_STATE_FORMAT = 3;
/** Largest single protocol frame, in UTF-16 code units, accepted by either side. */
export const AUTOMATION_FRAME_LIMIT = 512 * 1024;
/** Largest serialized workflow task definition inside a scheduled job. */
const AUTOMATION_WORKFLOW_DEFINITION_LIMIT = 256 * 1024;
export const AUTOMATION_LIMIT = 100;
export const DEFAULT_PROMPT_LANE_LIMIT = 1;
export const DEFAULT_WORKFLOW_LANE_LIMIT = 2;
const AUTOMATION_HISTORY_PAGE = 50;

const bounded = (label: string, min: number, max: number) =>
  z
    .string({ error: `Invalid ${label}` })
    .refine((value) => value.trim().length >= min && value.length <= max, `Invalid ${label}`);

/** Extensible trigger definition. Future non-time event triggers add new variants here. */
const automationTriggerSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("schedule"),
    schedule: automationScheduleSchema,
  }),
]);

const agentNameSchema = z
  .string({ error: "Invalid agent" })
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, "Invalid agent");
/** Local branch names only; remote refs, revisions and option-like names are rejected. */
export const branchNameSchema = z
  .string({ error: "Invalid branch" })
  .max(200)
  .refine(
    (name) =>
      /^[A-Za-z0-9._/-]+$/.test(name) &&
      !name.startsWith("-") &&
      !name.startsWith("/") &&
      !name.endsWith("/") &&
      !name.endsWith(".") &&
      !name.endsWith(".lock") &&
      !name.includes("..") &&
      !name.includes("//") &&
      !name.split("/").some((part) => part.startsWith(".")),
    "Invalid branch",
  );
const allowSchema = z
  .array(z.enum(TOOL_KINDS))
  .max(TOOL_KINDS.length)
  .refine((kinds) => new Set(kinds).size === kinds.length, "Permissions must be unique");
const timeoutSchema = z
  .string()
  .max(32)
  .refine((value) => durationSchema.safeParse(value).success, "Invalid timeout");
const absolutePath = z
  .string({ error: "Invalid repository" })
  .min(1)
  .max(4096)
  .refine(
    (path) => !path.includes("\0") && isAbsoluteLocalPath(path),
    "The repository must be an absolute path",
  );
const decimal = z.string().regex(/^\d{1,40}$/);
const repositoryPinSchema = z.strictObject({ path: absolutePath, dev: decimal, ino: decimal });
export type RepositoryPin = z.infer<typeof repositoryPinSchema>;
const providerHashSchema = z.string().regex(/^[a-f0-9]{64}$/);

const automationActionTypeSchema = z.enum(["prompt", "workflow"]);
export type AutomationActionType = z.infer<typeof automationActionTypeSchema>;

const workflowTasksSchema = z
  .array(workflowTaskSchema)
  .min(1, "Add at least one workflow task")
  .max(100)
  .refine(
    (tasks) => JSON.stringify(tasks).length <= AUTOMATION_WORKFLOW_DEFINITION_LIMIT,
    "Workflow tasks exceed the scheduled job size limit",
  );

/** Automatic continues after turns that stop at a limit; overrides the config. 0 is off. */
const autoContinueSchema = z
  .number({ error: "autoContinue must be a whole number from 0 to 20" })
  .int("autoContinue must be a whole number from 0 to 20")
  .min(0, "autoContinue must be a whole number from 0 to 20")
  .max(20, "autoContinue must be a whole number from 0 to 20")
  .optional();

const promptActionCommon = {
  type: z.literal("prompt"),
  prompt: bounded("prompt", 1, 32_000),
  agent: agentNameSchema,
  baseBranch: branchNameSchema,
  /** Tool-call kinds allowed without asking. Every other kind is denied. */
  allow: allowSchema,
  turnTimeout: timeoutSchema,
  autoContinue: autoContinueSchema,
};

const workflowActionCommon = {
  type: z.literal("workflow"),
  provider: agentNameSchema,
  baseBranch: branchNameSchema,
  tasks: workflowTasksSchema,
  repairs: z.number().int().min(0).max(30),
  retries: z.number().int().min(0).max(30),
  autoApprove: z.boolean(),
  /** Who verifies and coordinates, and how many tasks run at once. */
  ...workflowRoleSettingsShape(agentNameSchema),
  /** The template and values the tasks were filled in from. Evidence only. */
  template: workflowTemplateUseSchema.optional(),
};

const automationActionDraftSchema = z.discriminatedUnion("type", [
  z.strictObject({ ...promptActionCommon, repository: absolutePath }),
  z.strictObject({ ...workflowActionCommon, repository: absolutePath }),
]);
export type AutomationActionDraft = z.infer<typeof automationActionDraftSchema>;

const rendererAutomationActionDraftSchema = z.discriminatedUnion("type", [
  z.strictObject({ ...promptActionCommon, repositoryToken: z.uuid().optional() }),
  z.strictObject({ ...workflowActionCommon, repositoryToken: z.uuid().optional() }),
]);
export type RendererAutomationActionDraft = z.infer<typeof rendererAutomationActionDraftSchema>;

const automationActionSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("prompt"),
    prompt: z.string().max(32_000),
    agent: agentNameSchema,
    /** SHA-256 of the provider command approved when the automation was saved. */
    providerHash: providerHashSchema,
    repository: repositoryPinSchema,
    baseBranch: branchNameSchema,
    allow: allowSchema,
    turnTimeout: z.string().max(32),
    autoContinue: autoContinueSchema,
  }),
  z.strictObject({
    type: z.literal("workflow"),
    provider: agentNameSchema,
    /** SHA-256 of the provider command approved when the automation was saved. */
    providerHash: providerHashSchema,
    repository: repositoryPinSchema,
    baseBranch: branchNameSchema,
    tasks: workflowTasksSchema,
    repairs: z.number().int().min(0).max(30),
    retries: z.number().int().min(0).max(30),
    autoApprove: z.boolean(),
    ...workflowRoleSettingsShape(agentNameSchema),
    /** SHA-256 of each role's provider command approved when the automation was saved. */
    agentHashes: z
      .strictObject({
        verifier: providerHashSchema.optional(),
        coordinator: providerHashSchema.optional(),
      })
      .optional(),
    template: workflowTemplateUseSchema.optional(),
  }),
]);
export type AutomationAction = z.infer<typeof automationActionSchema>;

/** Fields a person chooses. Repository paths are supplied only by trusted local callers. */
export const automationDraftSchema = z.strictObject({
  name: bounded("name", 1, 80),
  trigger: automationTriggerSchema,
  action: automationActionDraftSchema,
  enabled: z.boolean(),
});
export type AutomationDraft = z.input<typeof automationDraftSchema>;

/** Renderer drafts name a main-process repository choice, never a path. */
export const rendererAutomationDraftSchema = z.strictObject({
  name: bounded("name", 1, 80),
  trigger: automationTriggerSchema,
  action: rendererAutomationActionDraftSchema,
  enabled: z.boolean(),
});
export type RendererAutomationDraft = z.input<typeof rendererAutomationDraftSchema>;

const automationSchema = z.strictObject({
  id: z.uuid(),
  revision: z.number().int().positive(),
  createdAt: isoInstant,
  updatedAt: isoInstant,
  name: z.string().max(80),
  trigger: automationTriggerSchema,
  action: automationActionSchema,
  enabled: z.boolean(),
  nextRunAt: isoInstant.nullable(),
});
export type Automation = z.infer<typeof automationSchema>;

const EXECUTION_STATUSES = [
  "claimed",
  "running",
  "finished",
  "failed",
  "cancelled",
  "timed_out",
  "interrupted",
  "skipped",
] as const;
/** Fixed reasons, so history never needs to echo prompts, paths or provider output. */
const EXECUTION_REASONS = [
  "missed",
  "busy",
  "paused",
  "blocked",
  "handler_unavailable",
  "provider_missing",
  "provider_changed",
  "repository_missing",
  "repository_replaced",
  "base_missing",
  "low_disk",
  "persistence_failed",
  "preparation_failed",
  "service_restarted",
  "cancelled_by_user",
  "service_stopped",
  "agent_failed",
  "workflow_failed",
  "timed_out",
] as const;
export type ExecutionReason = (typeof EXECUTION_REASONS)[number];

const evidenceSchema = z.strictObject({
  worktree: repositoryPinSchema,
  base: z.string().regex(/^[a-f0-9]{40,64}$/),
  branch: z.string().max(200),
});
export type AutomationEvidence = z.infer<typeof evidenceSchema>;

const workflowExecutionStatusSchema = z.enum([
  "preparing",
  "running",
  "pausing",
  "paused",
  "needs_input",
  "completed",
  "failed",
  "cancelled",
  "uncertain",
]);
export type ScheduledWorkflowStatus = z.infer<typeof workflowExecutionStatusSchema>;

const promptArtifactSchema = z.strictObject({
  type: z.literal("prompt"),
  repository: repositoryPinSchema,
  evidence: evidenceSchema.nullable(),
  runId: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
    .nullable(),
  /** Permission requests denied because they were outside the saved policy. */
  denials: z.number().int().min(0),
  changedFiles: z.number().int().min(0).nullable(),
});

const workflowArtifactSchema = z.strictObject({
  type: z.literal("workflow"),
  repository: repositoryPinSchema,
  evidence: evidenceSchema.nullable(),
  workflowId: z.uuid().nullable(),
  workflowRunId: z.uuid().nullable(),
  workflowStatus: workflowExecutionStatusSchema.nullable(),
  tasksCompleted: z.number().int().min(0),
  tasksTotal: z.number().int().min(1).max(100),
});

const executionArtifactSchema = z.discriminatedUnion("type", [
  promptArtifactSchema,
  workflowArtifactSchema,
]);
export type ExecutionArtifact = z.infer<typeof executionArtifactSchema>;

const executionSchema = z.strictObject({
  id: z.uuid(),
  sequence: z.number().int().positive(),
  automationId: z.uuid(),
  automationName: z.string().max(80),
  actionType: automationActionTypeSchema,
  revision: z.number().int().positive(),
  trigger: z.enum(["schedule", "manual"]),
  scheduledFor: isoInstant.nullable(),
  claimedAt: isoInstant,
  startedAt: isoInstant.nullable(),
  endedAt: isoInstant.nullable(),
  status: z.enum(EXECUTION_STATUSES),
  reason: z.enum(EXECUTION_REASONS).nullable(),
  artifact: executionArtifactSchema,
});
export type Execution = z.infer<typeof executionSchema>;

const serviceBlockSchema = z.strictObject({
  reason: z.enum(["leftover_agent", "persistence_failed"]),
  executionId: z.uuid().nullable(),
  runId: z.string().max(64).nullable(),
});
export const automationStateSchema = z.strictObject({
  format: z.literal(AUTOMATION_STATE_FORMAT),
  revision: z.number().int().min(0),
  sequence: z.number().int().min(0),
  pausedAll: z.boolean(),
  block: serviceBlockSchema.nullable(),
  automations: z.array(automationSchema).max(AUTOMATION_LIMIT),
  executions: z.array(executionSchema).max(5000),
  /** Schedules conversations own; their runs start no agent and write no execution rows. */
  schedules: z.array(conversationScheduleSchema).max(SCHEDULE_LIMITS.total),
  /** Conversations the person stopped and has not written to since; their runs wait. */
  held: z.array(scheduleOwnerSchema).max(SCHEDULE_LIMITS.total),
  /** Changes the person made to conversations' schedules, until each conversation is told. */
  notices: z.array(scheduleNoticeSchema).max(SCHEDULE_LIMITS.total),
});
export type AutomationState = z.infer<typeof automationStateSchema>;

/** Format 2 state, retained for lossless read-time upgrade to format 3. */
const format2StateSchema = z.strictObject({
  format: z.literal(2),
  revision: z.number().int().min(0),
  sequence: z.number().int().min(0),
  pausedAll: z.boolean(),
  block: serviceBlockSchema.nullable(),
  automations: z.array(automationSchema).max(AUTOMATION_LIMIT),
  executions: z.array(executionSchema).max(5000),
});

/** Legacy format 1 schemas retained for lossless read-time upgrade to format 2. */
const legacyAutomationSchema = z.strictObject({
  id: z.uuid(),
  revision: z.number().int().positive(),
  createdAt: isoInstant,
  updatedAt: isoInstant,
  name: z.string().max(80),
  prompt: z.string().max(32_000),
  agent: agentNameSchema,
  providerHash: providerHashSchema,
  repository: repositoryPinSchema,
  baseBranch: branchNameSchema,
  allow: allowSchema,
  turnTimeout: z.string().max(32),
  schedule: automationScheduleSchema,
  enabled: z.boolean(),
  nextRunAt: isoInstant.nullable(),
});

const legacyExecutionSchema = z.strictObject({
  id: z.uuid(),
  sequence: z.number().int().positive(),
  automationId: z.uuid(),
  automationName: z.string().max(80),
  repository: repositoryPinSchema,
  evidence: evidenceSchema.nullable(),
  revision: z.number().int().positive(),
  trigger: z.enum(["schedule", "manual"]),
  scheduledFor: isoInstant.nullable(),
  claimedAt: isoInstant,
  startedAt: isoInstant.nullable(),
  endedAt: isoInstant.nullable(),
  status: z.enum(EXECUTION_STATUSES),
  reason: z.enum(EXECUTION_REASONS).nullable(),
  runId: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
    .nullable(),
  denials: z.number().int().min(0),
  changedFiles: z.number().int().min(0).nullable(),
});

const legacyAutomationStateSchema = z.strictObject({
  format: z.literal(LEGACY_AUTOMATION_STATE_FORMAT),
  revision: z.number().int().min(0),
  sequence: z.number().int().min(0),
  pausedAll: z.boolean(),
  block: serviceBlockSchema.nullable(),
  automations: z.array(legacyAutomationSchema).max(AUTOMATION_LIMIT),
  executions: z.array(legacyExecutionSchema).max(5000),
});

/** Parse format 3 state directly, or upgrade format 1 or 2 state losslessly. */
export function parseAutomationState(raw: unknown): AutomationState {
  const format = raw && typeof raw === "object" ? (raw as { format?: unknown }).format : undefined;
  if (typeof format === "number" && format > AUTOMATION_STATE_FORMAT)
    throw new Error(
      "A newer version of Code60 wrote the scheduler state. Update Code60 to read it; the file was left unchanged.",
    );
  if (format === 2)
    return automationStateSchema.parse({
      ...format2StateSchema.parse(raw),
      format: AUTOMATION_STATE_FORMAT,
      schedules: [],
      held: [],
      notices: [],
    });
  if (format === 1) {
    const legacy = legacyAutomationStateSchema.parse(raw);
    return automationStateSchema.parse({
      format: AUTOMATION_STATE_FORMAT,
      revision: legacy.revision,
      sequence: legacy.sequence,
      pausedAll: legacy.pausedAll,
      block: legacy.block,
      automations: legacy.automations.map((item) => ({
        id: item.id,
        revision: item.revision,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        name: item.name,
        trigger: { type: "schedule" as const, schedule: item.schedule },
        action: {
          type: "prompt" as const,
          prompt: item.prompt,
          agent: item.agent,
          providerHash: item.providerHash,
          repository: item.repository,
          baseBranch: item.baseBranch,
          allow: item.allow,
          turnTimeout: item.turnTimeout,
        },
        enabled: item.enabled,
        nextRunAt: item.nextRunAt,
      })),
      executions: legacy.executions.map((exec) => ({
        id: exec.id,
        sequence: exec.sequence,
        automationId: exec.automationId,
        automationName: exec.automationName,
        actionType: "prompt" as const,
        revision: exec.revision,
        trigger: exec.trigger,
        scheduledFor: exec.scheduledFor,
        claimedAt: exec.claimedAt,
        startedAt: exec.startedAt,
        endedAt: exec.endedAt,
        status: exec.status,
        reason: exec.reason,
        artifact: {
          type: "prompt" as const,
          repository: exec.repository,
          evidence: exec.evidence,
          runId: exec.runId,
          denials: exec.denials,
          changedFiles: exec.changedFiles,
        },
      })),
      schedules: [],
      held: [],
      notices: [],
    });
  }
  return automationStateSchema.parse(raw);
}

export interface ServiceStatus {
  version: number;
  appVersion: string;
  pid: number;
  startedAt: string;
  revision: number;
  pausedAll: boolean;
  /**
   * Set while jobs are paused because the scheduler itself ran out of disk space, so Maintenance
   * may resume them once space is back. Absent for a person's pause. Not saved: after a restart
   * the pause stays until a person resumes.
   */
  pausedFor?: "low_disk";
  block: z.infer<typeof serviceBlockSchema> | null;
  activeExecutionId: string | null;
  activeExecutionIds?: string[];
}

/** Read-only live scheduler health; not persisted state. */
export interface SchedulerStatus {
  nativeState: "running" | "stopped" | "unavailable";
  service: ServiceStatus | null;
}

const id = z.uuid({ error: "Invalid automation ID" });
const revision = z.number().int().positive();
const automationRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status") }),
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("get"), id }),
  z.strictObject({
    action: z.literal("history"),
    id: id.optional(),
    before: z.number().int().positive().optional(),
    limit: z.number().int().min(1).max(AUTOMATION_HISTORY_PAGE).optional(),
  }),
  z.strictObject({ action: z.literal("create"), draft: automationDraftSchema }),
  z.strictObject({ action: z.literal("update"), id, revision, draft: automationDraftSchema }),
  z.strictObject({ action: z.literal("setEnabled"), id, revision, enabled: z.boolean() }),
  z.strictObject({ action: z.literal("delete"), id, revision }),
  z.strictObject({ action: z.literal("runNow"), id }),
  z.strictObject({ action: z.literal("cancel"), id }),
  z.strictObject({ action: z.literal("pauseAll"), cancelActive: z.boolean() }),
  z.strictObject({ action: z.literal("resumeAll") }),
  z.strictObject({ action: z.literal("resolveBlock") }),
  z.strictObject({ action: z.literal("transcript"), executionId: z.uuid() }),
  z.strictObject({ action: z.literal("diff"), executionId: z.uuid() }),
  z.strictObject({ action: z.literal("subscribe") }),
  /** Conversation schedules: every request names the owner it acts for, except the person's. */
  z.strictObject({ action: z.literal("schedules"), owner: scheduleOwnerSchema.optional() }),
  z.strictObject({
    action: z.literal("scheduleCreate"),
    owner: scheduleOwnerSchema,
    draft: scheduleDraftSchema,
    setBy: z.enum(["agent", "person"]),
    setByTask: z.string().min(1).max(100).optional(),
  }),
  z.strictObject({
    action: z.literal("scheduleEnd"),
    id: scheduleIdSchema,
    /** The owner ending its own schedule; absent when the person ends it. */
    owner: scheduleOwnerSchema.optional(),
  }),
  z.strictObject({
    action: z.literal("scheduleSetEnabled"),
    id: scheduleIdSchema,
    enabled: z.boolean(),
  }),
  z.strictObject({ action: z.literal("scheduleInbox"), owner: scheduleOwnerSchema }),
  z.strictObject({
    action: z.literal("scheduleDelivered"),
    owner: scheduleOwnerSchema,
    runs: z
      .array(
        z.strictObject({
          id: scheduleIdSchema,
          dueAt: z.iso.datetime(),
          merged: z.number().int().min(0),
        }),
      )
      .max(SCHEDULE_LIMITS.perOwner),
    notices: z.array(scheduleNoticeSchema).max(SCHEDULE_LIMITS.total),
  }),
  z.strictObject({
    action: z.literal("scheduleReport"),
    owner: scheduleOwnerSchema,
    id: scheduleIdSchema,
    outcome: z.enum(["done", "not_done"]),
    note: z.string().trim().min(1).max(SCHEDULE_LIMITS.note),
  }),
  z.strictObject({ action: z.literal("scheduleWorkerTurn"), owner: scheduleOwnerSchema }),
  z.strictObject({
    action: z.literal("scheduleHold"),
    owner: scheduleOwnerSchema,
    held: z.boolean(),
  }),
  z.strictObject({
    action: z.literal("scheduleRetain"),
    owner: scheduleOwnerSchema,
    /** Requests that still exist: schedules set by any other request end. Absent ends them all. */
    tasks: z.array(z.string().min(1).max(100)).max(10_000).optional(),
  }),
]);
export type AutomationRequest = z.input<typeof automationRequestSchema>;

export const automationEnvelopeSchema = z.strictObject({
  v: z.literal(AUTOMATION_PROTOCOL_VERSION),
  token: z.string().regex(/^[a-f0-9]{64}$/),
  id: z.uuid(),
  request: automationRequestSchema,
});

const AUTOMATION_ERROR_CODES = [
  "unauthorized",
  "invalid",
  "version",
  "not_found",
  "conflict",
  "refused",
  "unavailable",
  "internal",
] as const;
export type AutomationErrorCode = (typeof AUTOMATION_ERROR_CODES)[number];
export const automationResponseSchema = z.union([
  z.strictObject({ v: z.number().int(), id: z.uuid(), ok: z.literal(true), result: z.unknown() }),
  z.strictObject({
    v: z.number().int(),
    id: z.uuid().nullable(),
    ok: z.literal(false),
    error: z.strictObject({
      code: z.enum(AUTOMATION_ERROR_CODES),
      message: z.string().max(500),
    }),
  }),
  z.strictObject({
    v: z.number().int(),
    notice: z.literal("changed"),
    revision: z.number().int().min(0),
  }),
]);
export type AutomationResponse = z.infer<typeof automationResponseSchema>;

interface AutomationTranscriptEntry {
  key: string;
  at: string;
  type: "prompt" | "message" | "thought" | "tool" | "permission" | "status" | "note";
  text: string;
}
export interface AutomationTranscript {
  status: Execution["status"];
  reason: Execution["reason"];
  executionId: string;
  runId: string;
  entries: AutomationTranscriptEntry[];
  truncated: boolean;
}
export interface AutomationDiff {
  executionId: string;
  runId: string;
  text: string;
  truncated: boolean;
}
