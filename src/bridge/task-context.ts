import { z } from "zod";
import { runIdSchema } from "../contracts/index.js";
import { MAX_QUEUED_MESSAGES, queuedMessageSchema } from "./chat-queue.js";

// Chats saved while Code60 had tactics carry a tactic on the chat and on each task. Both are read
// and ignored, so those chats still open; nothing writes them any more.
const legacy = z.unknown().optional();

export const taskContextSchema = z.strictObject({
  id: z.string().uuid(),
  title: z.string().max(100_000),
  turn: z.number().int().nonnegative(),
  project: z.string().max(32_768).nullable(),
  tactic: legacy,
  cleared: legacy,
  deliveries: z.array(z.number().int().positive()).max(10_000).optional(),
  reviewId: z.string().uuid().optional(),
  planIds: z.array(z.string().uuid()).max(100),
  workers: z
    .array(
      z.strictObject({
        runId: runIdSchema,
        turn: z.number().int().nonnegative(),
        label: z.string().max(128).optional(),
        planTaskId: z.string().uuid().optional(),
      }),
    )
    .max(10_000),
});
export type TaskContext = z.infer<typeof taskContextSchema>;

/** The private checkout one conversation integrates its workers into. */
const chatIntegrationSchema = z.strictObject({
  /** Also the task identity of this conversation's applications to the project folder. */
  id: z.string().uuid(),
  path: z.string().min(1).max(32_768),
  branch: z.string().min(1).max(256),
  base: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
});
export type ChatIntegration = z.infer<typeof chatIntegrationSchema>;

export const savedChatSchema = z.strictObject({
  format: z.literal(1),
  directoryId: z.string().uuid(),
  runId: runIdSchema,
  provider: z.string().min(1).max(128),
  commandHash: z.string().regex(/^[a-f0-9]{64}$/),
  title: z.string().max(120).optional(),
  archived: z.boolean(),
  selectedAt: z.number().nonnegative(),
  /** Where the user placed the chat in its project's Chat History. Absent in older records. */
  position: z.number().int().nonnegative().max(10_000).optional(),
  tactic: legacy,
  tasks: z.array(taskContextSchema).max(1_000),
  taskId: z.string().uuid().optional(),
  /** Workers this chat dispatched and later gave up. Presentation only; absent in older records. */
  retiredWorkers: z.array(runIdSchema).max(10_000).optional(),
  /** Absent in chats saved before conversations had their own working tree. */
  integration: chatIntegrationSchema.optional(),
  /** A spec chat on the Specs page, with the spec it created once it has one. */
  spec: z.strictObject({ id: z.string().uuid().optional() }).optional(),
  /** Messages still queued when the chat was saved; they come back held. Absent in older records. */
  queue: z.array(queuedMessageSchema).max(MAX_QUEUED_MESSAGES).optional(),
});
export type SavedChat = z.infer<typeof savedChatSchema>;
