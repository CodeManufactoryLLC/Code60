import { z } from "zod";
import {
  type AutomationActionType,
  automationScheduleSchema,
  parseValue,
  rendererAutomationDraftSchema,
  SCHEDULE_ID_PATTERN,
  type ScheduledWorkflowStatus,
} from "../contracts/index.js";

export type {
  RendererAutomationActionDraft,
  SchedulerStatus,
  ServiceStatus,
} from "../contracts/index.js";

const id = z.uuid();
const revision = z.number().int().positive();
const schema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status") }),
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("pickRepository") }),
  z.strictObject({ action: z.literal("preview"), schedule: automationScheduleSchema }),
  z.strictObject({ action: z.literal("get"), id }),
  z.strictObject({
    action: z.literal("history"),
    id: id.optional(),
    before: z.number().int().positive().optional(),
  }),
  z.strictObject({ action: z.literal("create"), draft: rendererAutomationDraftSchema }),
  z.strictObject({
    action: z.literal("update"),
    id,
    revision,
    draft: rendererAutomationDraftSchema,
  }),
  z.strictObject({ action: z.literal("setEnabled"), id, revision, enabled: z.boolean() }),
  z.strictObject({ action: z.literal("delete"), id, revision }),
  z.strictObject({ action: z.literal("runNow"), id }),
  z.strictObject({ action: z.literal("cancel"), id }),
  z.strictObject({ action: z.literal("pauseAll"), cancelActive: z.boolean() }),
  z.strictObject({ action: z.literal("resumeAll") }),
  z.strictObject({ action: z.literal("resolveBlock") }),
  z.strictObject({ action: z.literal("transcript"), executionId: id }),
  z.strictObject({ action: z.literal("diff"), executionId: id }),
  z.strictObject({
    action: z.literal("scheduler"),
    control: z.literal("status"),
  }),
  /** Every conversation's schedules, for the Schedules page. */
  z.strictObject({ action: z.literal("schedules") }),
  /** The person ends or pauses a conversation's schedule; its owner is told once. */
  z.strictObject({ action: z.literal("scheduleEnd"), id: z.string().regex(SCHEDULE_ID_PATTERN) }),
  z.strictObject({
    action: z.literal("scheduleSetEnabled"),
    id: z.string().regex(SCHEDULE_ID_PATTERN),
    enabled: z.boolean(),
  }),
]);
export type AutomationUiRequest = z.infer<typeof schema>;
export const parseAutomationUiRequest = (value: unknown): AutomationUiRequest =>
  parseValue(schema, value);
interface AutomationSummary {
  id: string;
  revision: number;
  name: string;
  actionType?: AutomationActionType;
  agent: string;
  enabled: boolean;
  nextRunAt: string | null;
  /** Live ownership, independent of the selected history page. Older services omit it. */
  running?: boolean;
  taskCount?: number;
}
interface AutomationHistoryEntry {
  id: string;
  sequence: number;
  automationId: string;
  automationName: string;
  actionType?: AutomationActionType;
  status: string;
  scheduledFor: string | null;
  startedAt: string | null;
  endedAt: string | null;
  reason: string | null;
  denials: number;
  runId: string | null;
  workflowId?: string | null;
  workflowStatus?: ScheduledWorkflowStatus | null;
  tasksCompleted?: number;
  tasksTotal?: number;
}
export interface AutomationEditor {
  id: string;
  revision: number;
  repositoryLabel: string;
  draft: z.infer<typeof rendererAutomationDraftSchema>;
}
