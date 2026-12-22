import { z } from "zod";
import { runIdSchema } from "../contracts/index.js";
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

<<<<<<< HEAD
export const savedChatSchema = z
  .strictObject({
    format: z.literal([1, 2]),
    directoryId: z.string().uuid(),
    runId: runIdSchema,
    provider: z.string().min(1).max(128),
    commandHash: z.string().regex(/^[a-f0-9]{64}$/),
    title: z.string().max(120).optional(),
    /** Who set `title`. Absent in chats saved before titles recorded their source. */
    titleSource: z.enum(["person", "agent", "fallback"]).optional(),
    archived: z.boolean(),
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
    /** A spec's Work Owner on the Specs page, with the spec it created once it has one. */
    spec: z.strictObject({ id: z.string().uuid().optional() }).optional(),
    /** A workflow's assistant chat, shown beside that workflow in the Ask drawer. */
    workflow: z.strictObject({ id: z.string().uuid() }).optional(),
    /** Messages still queued when the chat was saved; they come back held. Absent in older records. */
    queue: z.array(queuedMessageSchema).max(MAX_QUEUED_MESSAGES).optional(),
  })
  .refine(
    (chat) => chat.format === (chat.queue?.some((item) => item.images?.length) ? 2 : 1),
    "Unexpected saved chat format",
  );
||||||| c06978c2
export const savedChatSchema = z.strictObject({
  format: z.literal(1),
  directoryId: z.string().uuid(),
  runId: runIdSchema,
  provider: z.string().min(1).max(128),
  commandHash: z.string().regex(/^[a-f0-9]{64}$/),
  title: z.string().max(120).optional(),
  /** Who set `title`. Absent in chats saved before titles recorded their source. */
  titleSource: z.enum(["person", "agent", "fallback"]).optional(),
  archived: z.boolean(),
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
  /** A spec's Work Owner on the Specs page, with the spec it created once it has one. */
  spec: z.strictObject({ id: z.string().uuid().optional() }).optional(),
  /** A workflow's assistant chat, shown beside that workflow in the Ask drawer. */
  workflow: z.strictObject({ id: z.string().uuid() }).optional(),
  /** Messages still queued when the chat was saved; they come back held. Absent in older records. */
  queue: z.array(queuedMessageSchema).max(MAX_QUEUED_MESSAGES).optional(),
});
=======
export const savedChatSchema = z.strictObject({
  format: z.literal(1),
  directoryId: z.string().uuid(),
  runId: runIdSchema,
  provider: z.string().min(1).max(128),
  commandHash: z.string().regex(/^[a-f0-9]{64}$/),
  title: z.string().max(120).optional(),
  /** Who set `title`. Absent in chats saved before titles recorded their source. */
  titleSource: z.enum(["person", "agent", "fallback"]).optional(),
  archived: z.boolean(),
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
  /** The Work Owner of the workstream `id`. */
  workstream: z.strictObject({ id: z.string().uuid() }).optional(),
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
});
>>>>>>> 335d3d82f5a94866a53f8a4de366f9a1144a1a18
export type SavedChat = z.infer<typeof savedChatSchema>;
