import { z } from "zod";

z.config({ jitless: true });

/** References identify saved evidence, never filesystem paths or execution authority. */
export const chatReferenceSchema = z
  .strictObject({
    reviewId: z.string().uuid(),
    revisionId: z.string().uuid(),
    fileKey: z.string().min(1).max(8192).optional(),
    side: z.enum(["original", "modified"]).optional(),
    start: z.number().int().positive().max(1_000_000).optional(),
    end: z.number().int().positive().max(1_000_000).optional(),
  })
  .refine((value) =>
    value.start === undefined
      ? value.end === undefined && value.side === undefined
      : !!value.fileKey && !!value.side && value.end !== undefined && value.end >= value.start,
  );
export type ChatReference = z.infer<typeof chatReferenceSchema>;
export interface ChatUndoResult {
  type: "rewound";
  checkpointId: string;
  text: string;
  references?: ChatReference[];
  files?: ChatFile[];
}

export const MAX_CHAT_ATTACHMENTS = 8;
export const MAX_CHAT_FILE_CHARACTERS = 8000;

/** Attached file text read in the renderer. Only the base name travels; never a local path. */
export const chatFileSchema = z.strictObject({
  name: z
    .string()
    .min(1)
    .max(255)
    .refine(
      // biome-ignore lint/suspicious/noControlCharactersInRegex: Names must be single-line labels.
      (name) => !/[/\\\u0000-\u001f\u007f]/.test(name),
      "File names cannot contain path separators or control characters",
    ),
  text: z
    .string()
    .min(1)
    .max(MAX_CHAT_FILE_CHARACTERS)
    .refine((text) => !text.includes("\0"), "Attached files must be text"),
});
export type ChatFile = z.infer<typeof chatFileSchema>;

const pageFolder = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    // biome-ignore lint/suspicious/noControlCharactersInRegex: A folder is one line of text.
    (folder) => !/[\u0000-\u001f\u007f]/.test(folder),
    "A project folder is one line of text",
  );

/**
 * The page the person was looking at when they sent a message from the Ask drawer, so the one
 * assistant knows what "this" means. Code60 renders it with a catalogued template
 * (`context.page`); it names a project folder and an id, never text a person or agent wrote.
 */
export const chatPageSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("project"), project: pageFolder }),
  z.strictObject({
    kind: z.literal("spec"),
    project: pageFolder,
    specId: z.string().uuid().optional(),
  }),
  z.strictObject({
    kind: z.literal("workflow"),
    project: pageFolder,
    workflowId: z.string().uuid(),
  }),
]);
export type ChatPage = z.infer<typeof chatPageSchema>;

/**
 * How a message sent while a turn runs is delivered: `queue` waits for the turn to end, and
 * `interrupt` cancels the turn first. Ignored while the chat is idle; a busy chat defaults to
 * `queue`.
 */
export const chatDeliverySchema = z.enum(["queue", "interrupt"]);
export type ChatDelivery = z.infer<typeof chatDeliverySchema>;

/** Actions on a chat's queued messages, shared by project chats, Relay and worker replies. */
export const CHAT_QUEUE_ITEM_ACTIONS = ["remove-queued", "edit-queued", "send-queued-now"] as const;
const CHAT_QUEUE_ACTIONS = [...CHAT_QUEUE_ITEM_ACTIONS, "clear-queue", "resume-queue"] as const;
export type ChatQueueActionType = (typeof CHAT_QUEUE_ACTIONS)[number];

export function isChatQueueAction<T extends { type: string }>(
  request: T,
): request is Extract<T, { type: ChatQueueActionType }> {
  return (CHAT_QUEUE_ACTIONS as readonly string[]).includes(request.type);
}
