import { z } from "zod";
import { agentHandleSchema, runIdSchema } from "../contracts/index.js";
import { MAX_QUEUED_MESSAGES, queuedMessageSchema } from "./chat-queue.js";

// Chats saved while Code60 had tactics, plans, specs or workflows carry their fields. They are read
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
  /** Always empty now that plans are gone; earlier versions cannot open a chat without it. */
  planIds: z.array(z.string().uuid()).max(100),
  workers: z
    .array(
      z.strictObject({
        runId: runIdSchema,
        turn: z.number().int().nonnegative(),
        label: z.string().max(128).optional(),
        planTaskId: legacy,
      }),
    )
    .max(10_000),
});
export type TaskContext = z.infer<typeof taskContextSchema>;

/** A separate checkout earlier builds merged one conversation's workers into. */
const chatIntegrationSchema = z.strictObject({
  /** Also the task identity of the journals that land its changes in the project folder. */
  id: z.string().uuid(),
  path: z.string().min(1).max(32_768),
  branch: z.string().min(1).max(256),
  base: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
});
export type ChatIntegration = z.infer<typeof chatIntegrationSchema>;

/**
 * The lowest format that holds a saved chat (`VER-4.1.4`): 4 with a queued answer to a card, 3
 * with an archive time, 2 with queued images.
 */
export const savedChatFormat = (chat: {
  archivedAt?: unknown;
  queue?: readonly { images?: readonly unknown[] | undefined; decision?: unknown }[] | undefined;
}): 1 | 2 | 3 | 4 =>
  chat.queue?.some((item) => item.decision)
    ? 4
    : chat.archivedAt !== undefined
      ? 3
      : chat.queue?.some((item) => item.images?.length)
        ? 2
        : 1;

export const savedChatSchema = z
  .strictObject({
    format: z.literal([1, 2, 3, 4]),
    directoryId: z.string().uuid(),
    runId: runIdSchema,
    provider: z.string().min(1).max(128),
    commandHash: z.string().regex(/^[a-f0-9]{64}$/),
    title: z.string().max(120).optional(),
    /** Who set `title`. Absent in chats saved before titles recorded their source. */
    titleSource: z.enum(["person", "agent", "fallback"]).optional(),
    archived: z.boolean(),
    /** Format 3: when the chat was archived, in milliseconds since the epoch. */
    archivedAt: z.number().nonnegative().optional(),
    selectedAt: z.number().nonnegative(),
    tactic: legacy,
    tasks: z.array(taskContextSchema).max(1_000),
    taskId: z.string().uuid().optional(),
    /** Workers this chat dispatched and later gave up. Presentation only; absent in older records. */
    retiredWorkers: z.array(runIdSchema).max(10_000).optional(),
    /**
     * A separate working tree that earlier builds merged the chat's workers into. Read only to land
     * its changes in the project once; never written for new chats.
     */
    integration: chatIntegrationSchema.optional(),
    spec: legacy,
    workflow: legacy,
    /** The Work Owner of the campaign `id`. */
    campaign: z.strictObject({ id: z.string().uuid() }).optional(),
    /** Randomly generated origami handle for project chats; absent in older records or campaigns. */
    handle: agentHandleSchema.optional(),
    /** Direct messages to subagents that the Work Owner has not heard of yet. */
    directNotes: z
      .array(
        z.strictObject({
          runId: runIdSchema,
          text: z.string().max(4_000),
          turn: z.number().int().nonnegative().optional(),
        }),
      )
      .max(20)
      .optional(),
    /** Messages still queued when the chat was saved; they come back held. Absent in older records. */
    queue: z.array(queuedMessageSchema).max(MAX_QUEUED_MESSAGES).optional(),
  })
  .refine(
    // The lowest format that holds the chat.
    (chat) => chat.format === savedChatFormat(chat),
    "Unexpected saved chat format",
  );
export type SavedChat = z.infer<typeof savedChatSchema>;

/**
 * A saved record with its campaign under today's key. Before their first release campaigns were
 * called workstreams. Their ids stay the same, so the chat or assistant belongs to the campaign its
 * workstream became.
 */
export function withCampaignKey(saved: unknown): unknown {
  if (typeof saved !== "object" || saved === null || !("workstream" in saved)) return saved;
  const { workstream, ...rest } = saved;
  return { campaign: workstream, ...rest };
}
