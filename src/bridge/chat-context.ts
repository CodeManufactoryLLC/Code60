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
