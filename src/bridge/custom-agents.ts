import { z } from "zod";
import { assistantHandleSchema, parseValue, SCHEDULE_LIMITS } from "../contracts/index.js";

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
const requestSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("read"), id: identity.id }),
  z.strictObject({
    type: z.literal("create"),
    ...fields,
    campaign: customAgentSchema.shape.campaign,
    goal: goalSchema.optional(),
  }),
  z.strictObject({ type: z.literal("edit"), ...identity, ...fields }),
  z.strictObject({ type: z.enum(["archive", "restore"]), ...identity }),
  z.strictObject({ type: z.literal("open"), id: identity.id }),
]);
export type CustomAgent = z.infer<typeof customAgentSchema>;
export type CustomAgentSummary = Omit<CustomAgent, "instructions">;
export type CustomAgentRequest = z.infer<typeof requestSchema>;
export type AssistantGoal = z.infer<typeof goalSchema>;
export interface CustomAgentResponse {
  agent?: CustomAgent;
  /** The assistant was made, but not everything asked for with it. */
  problem?: string;
  conversationId?: string;
}
export const parseCustomAgentRequest = (value: unknown): CustomAgentRequest =>
  parseValue(requestSchema, value);
