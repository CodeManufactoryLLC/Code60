import { z } from "zod";

export const TOOL_DETAIL_LIMITS = {
  diffs: 8,
  locations: 16,
  path: 4096,
  side: 64 * 1024,
  total: 256 * 1024,
  output: 16 * 1024,
} as const;

const encoder = new TextEncoder();
const bytes = (value: string) => encoder.encode(value).length;
const bounded = (limit: number) =>
  z
    .string()
    .max(limit)
    .refine((value) => bytes(value) <= limit);
const path = z.string().min(1).max(TOOL_DETAIL_LIMITS.path);
const truncated = z.literal(true).optional();
const side = bounded(TOOL_DETAIL_LIMITS.side);

/** Untrusted, display-only ACP details. Older event readers discard these fields. */
export const toolDetailsSchema = z.object({
  diffs: z
    .array(z.object({ path, oldText: side.optional(), newText: side, truncated }))
    .max(TOOL_DETAIL_LIMITS.diffs)
    .refine(
      (entries) =>
        entries.reduce(
          (sum, entry) => sum + bytes(entry.oldText ?? "") + bytes(entry.newText),
          0,
        ) <= TOOL_DETAIL_LIMITS.total,
    )
    .optional(),
  locations: z
    .array(z.object({ path, line: z.number().int().positive().optional() }))
    .max(TOOL_DETAIL_LIMITS.locations)
    .optional(),
  output: z.object({ text: bounded(TOOL_DETAIL_LIMITS.output), truncated }).optional(),
});
export type ToolDetails = z.infer<typeof toolDetailsSchema>;
