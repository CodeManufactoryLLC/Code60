import { z } from "zod";
import { parseValue, SCHEDULE_ID_PATTERN } from "../contracts/index.js";

export type { SchedulerStatus, ServiceStatus } from "../contracts/index.js";

const id = z.uuid();
const revision = z.number().int().positive();
/** What the Schedules page and the System Manager ask of the scheduler. */
const schema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("setEnabled"), id, revision, enabled: z.boolean() }),
  z.strictObject({ action: z.literal("delete"), id, revision }),
  z.strictObject({ action: z.literal("runNow"), id }),
  z.strictObject({ action: z.literal("resumeAll") }),
  z.strictObject({ action: z.literal("resolveBlock") }),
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
  /** The person runs a conversation's schedule now, beside its usual runs. */
  z.strictObject({
    action: z.literal("scheduleRunNow"),
    id: z.string().regex(SCHEDULE_ID_PATTERN),
  }),
]);
export type AutomationUiRequest = z.infer<typeof schema>;
export const parseAutomationUiRequest = (value: unknown): AutomationUiRequest =>
  parseValue(schema, value);
