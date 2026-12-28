import { z } from "zod";
import {
  agentHandleSchema,
  assistantHandleSchema,
  parseValue,
  SCHEDULE_LIMITS,
  scheduleIdSchema,
  sessionValueSchema,
} from "../contracts/index.js";

z.config({ jitless: true });
const fields = {
  name: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((s) => !/[\r\n\0]/.test(s)),
  instructions: z
    .string()
    .min(1)
    .max(32_000)
    .refine((s) => s.trim().length > 0 && !s.includes("\0")),
};
export const customAgentSchema = z.strictObject({
  id: z.string().uuid(),
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  ...fields,
  archived: z.boolean(),
  /** When it was archived; absent while it is not archived, and on older archived ones. */
  archivedAt: z.string().datetime().optional(),
  /** The campaign it belongs to; absent for one that works across projects. */
  campaign: z.string().uuid().optional(),
  /** Randomly generated origami handle using non-animal shapes; absent in older records. */
  handle: assistantHandleSchema.optional(),
  /**
   * Paused: it takes no messages and its schedules do not run until resumed. `schedules` are the
   * ones the pause turned off, which resuming turns on again. Absent when it is not paused.
   */
  paused: z.strictObject({ schedules: z.array(scheduleIdSchema).max(64) }).optional(),
  /**
   * The model it starts with, as its provider names the value; absent for the provider's own
   * default. Its provider is kept with its conversation, where the chat's provider switch saves it.
   */
  model: sessionValueSchema.optional(),
  /**
   * `side` for a side chat: a chat in a campaign for ad hoc work, with no special instructions
   * and no schedule. Absent for an assistant. Nothing changes it once the record is made.
   */
  kind: z.literal("side").optional(),
  /** A side chat's handle, as a project chat has one; it has no assistant handle (`handle`). */
  agentHandle: agentHandleSchema.optional(),
  /**
   * Who set a side chat's title, which `name` holds; absent while it has none and `name` is its
   * handle's name. A title the person set is never replaced.
   */
  titleSource: z.enum(["person", "agent", "fallback"]).optional(),
});
/** What a new assistant looks after, and how often it checks (REQ-8.1). */
const goalSchema = z.strictObject({
  statement: z.string().trim().min(1).max(SCHEDULE_LIMITS.statement),
  everyMinutes: z
    .number()
    .int()
    .min(SCHEDULE_LIMITS.minGoalEveryMinutes)
    .max(SCHEDULE_LIMITS.maxEveryMinutes),
  /** Skip a check-in when nothing in the campaign or its project changed (REQ-8.2). */
  onlyIfChanged: z.boolean(),
  /** Check once as soon as it is made, before the first interval has passed. */
  runNow: z.boolean().optional(),
});
const identity = { id: z.string().uuid(), revision: customAgentSchema.shape.revision };
const runsOn = {
  /** The provider it runs on; absent for the person's primary provider. */
  provider: z
    .string()
    .regex(/^[\w-]+$/)
    .max(100)
    .optional(),
  model: customAgentSchema.shape.model,
};
const requestSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("read"), id: identity.id }),
  z.strictObject({
    type: z.literal("create"),
    ...fields,
    ...runsOn,
    campaign: customAgentSchema.shape.campaign,
    goal: goalSchema.optional(),
  }),
  /**
   * The whole of what the person sees in the form: a provider or model left out is the default.
   * `schedule` changes its check-ins: left out they stay, null takes them away.
   */
  z.strictObject({
    type: z.literal("edit"),
    ...identity,
    ...fields,
    ...runsOn,
    schedule: goalSchema.nullable().optional(),
  }),
  z.strictObject({
    type: z.enum(["archive", "restore", "pause", "resume", "delete"]),
    ...identity,
  }),
  z.strictObject({ type: z.literal("open"), id: identity.id }),
  /**
   * A new side chat in a campaign. It takes no name, instructions or schedule, so none can ride
   * along. A provider and model are only what Code60 fills in for one an agent asked for.
   */
  z.strictObject({
    type: z.literal("create-side"),
    campaign: z.string().uuid(),
    ...runsOn,
  }),
  /** The person's title for a side chat; an assistant is renamed in its form. */
  z.strictObject({ type: z.literal("rename"), ...identity, name: fields.name }),
]);
export type CustomAgent = z.infer<typeof customAgentSchema>;
export type CustomAgentSummary = Omit<CustomAgent, "instructions">;
export type CustomAgentRequest = z.infer<typeof requestSchema>;
export type AssistantGoal = z.infer<typeof goalSchema>;
export interface CustomAgentResponse {
  agent?: CustomAgent;
  /** With read: the assistant's check-ins, when it has them. */
  schedule?: AssistantGoal;
  /** With read: the provider it runs on, when it has its own. */
  provider?: string;
  /** With delete: it is gone for good. */
  deleted?: true;
  /** The assistant was made, but not everything asked for with it. */
  problem?: string;
  conversationId?: string;
}
/**
 * What the page asks before the person pauses, resumes or deletes an assistant from its menu,
 * and before archiving it; nothing for an edit, which is its own form. A side chat has no
 * schedules to lose and cannot be paused.
 */
export function assistantChangeText(
  type: CustomAgentRequest["type"],
  name: string,
  busy: boolean,
  side = false,
):
  | {
      presentation:
        | "archive-assistant"
        | "pause-assistant"
        | "resume-assistant"
        | "delete-assistant"
        | "archive-side-chat"
        | "delete-side-chat";
      detail: string;
    }
  | undefined {
  const working = (what: string) =>
    busy ? ` It is working now: ${what} stops its current turn first.` : "";
  if (side) {
    if (type === "archive")
      return {
        presentation: "archive-side-chat",
        detail: `Archive ${name}? It and its subagents stop and it leaves the campaign's list. Its history and files are kept, and Settings, Archive restores it.`,
      };
    if (type === "delete")
      return {
        presentation: "delete-side-chat",
        detail: `Delete ${name} for good? Its chat history and its subagents' worktrees are lost.${working("deleting")}`,
      };
    return undefined;
  }
  switch (type) {
    case "archive":
      return {
        presentation: "archive-assistant",
        detail:
          "Stop this assistant and its workers and hide it from navigation? History and files will be preserved.",
      };
    case "pause":
      return {
        presentation: "pause-assistant",
        detail: `Pause ${name}? It takes no messages and its schedules do not run until you resume it.${working("pausing")}`,
      };
    case "resume":
      return {
        presentation: "resume-assistant",
        detail: `Resume ${name}? It takes messages again and its schedules run again.`,
      };
    case "delete":
      return {
        presentation: "delete-assistant",
        detail: `Delete ${name} for good? Its chat history and schedules are lost.${working("deleting")}`,
      };
    default:
      return undefined;
  }
}

export const parseCustomAgentRequest = (value: unknown): CustomAgentRequest =>
  parseValue(requestSchema, value);
