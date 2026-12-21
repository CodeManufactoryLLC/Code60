import { z } from "zod";

z.config({ jitless: true });
const id = z.uuid();
const path = z.string().max(1024);
const text = z.string().max(524288);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const file = { specId: id, path: path.min(1) };
const searchCursor = z.strictObject(file).optional();
export const capabilityFileActionSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list"), specId: id, path }),
  z.strictObject({
    action: z.literal("search"),
    query: path.trim().min(1),
    cursor: searchCursor,
  }),
  z.strictObject({ action: z.literal("read"), ...file }),
  z.strictObject({ action: z.literal("history"), ...file }),
  z.strictObject({ action: z.literal("folder"), ...file }),
  z.strictObject({ action: z.literal("write"), ...file, text, expected: digest.nullable() }),
  z.strictObject({
    action: z.literal("move"),
    ...file,
    to: path.min(1),
    destination: id,
    expected: digest,
  }),
]);
export type CapabilityFileAction = z.infer<typeof capabilityFileActionSchema>;
export const capabilityFilesResultSchema = z.strictObject({
  label: z.string(),
  incomplete: z.boolean().optional(),
  nextCursor: searchCursor,
  entries: z.array(
    z.strictObject({
      ...file,
      capability: z.string(),
      duplicateTitle: z.literal(true).optional(),
      modified: z.string(),
      directory: z.boolean(),
      excerpt: z.string().optional(),
    }),
  ),
  file: z.strictObject({ text, digest, modified: z.string() }).optional(),
  history: z.array(z.strictObject({ author: z.string(), at: z.string(), text })).optional(),
});
export type CapabilityFilesResult = z.infer<typeof capabilityFilesResultSchema>;
