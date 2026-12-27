import { z } from "zod";
import { commandNameSchema, decisionRefSchema } from "../contracts/index.js";
import {
  chatFileSchema,
  chatPageSchema,
  chatReferenceSchema,
  MAX_CHAT_ATTACHMENTS,
} from "./chat-context.js";
import { chatImagesSchema, withinAttachmentLimit } from "./chat-images.js";

// Kept apart from chat-context.ts, which must not import the contracts index: the bridge index
// loads chat-context first so Zod is jitless before any contracts schema is built.

export const MAX_QUEUED_MESSAGES = 20;

/**
 * A message waiting in a chat's queue, sent automatically one per turn. `held` items wait for the
 * user (after Stop or an app restart); a `failed` item stays at the head with its error.
 * `decision` marks an answer the person gave on a card: Code60 sets it, never a page.
 */
export const queuedMessageSchema = z
  .strictObject({
    id: z.string().uuid(),
    text: z.string().max(1_000_000),
    command: commandNameSchema.optional(),
    references: z.array(chatReferenceSchema).max(MAX_CHAT_ATTACHMENTS).optional(),
    images: chatImagesSchema.optional(),
    files: z.array(chatFileSchema).max(MAX_CHAT_ATTACHMENTS).optional(),
    page: chatPageSchema.optional(),
    decision: decisionRefSchema.optional(),
    queuedAt: z.number().int().nonnegative(),
    state: z.enum(["waiting", "held", "failed"]),
    error: z.string().max(2000).optional(),
  })
  .refine(withinAttachmentLimit, "Too many attachments");
export type QueuedMessage = z.infer<typeof queuedMessageSchema>;

/** Edit takes a queued message out of the queue and returns it so the composer can show it. */
export interface ChatQueueEditResult {
  type: "queue-edited";
  item: QueuedMessage;
}
