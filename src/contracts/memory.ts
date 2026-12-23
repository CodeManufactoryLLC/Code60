import { z } from "zod";

z.config({ jitless: true });
export const MEMORY_TYPES = ["episodic", "semantic", "lesson", "history"] as const;
const memoryTypeSchema = z.enum(MEMORY_TYPES);
const text = z.string().min(1).max(2000);
/** Text a person or agent submits; whitespace-only text has nothing to recall or embed. */
const meaningfulText = text.regex(/\S/, "Memory text cannot be blank");
const id = z.string().uuid();
export const memorySettingsSchema = z.strictObject({
  version: z.literal(2),
  enabled: z.boolean(),
  retentionDays: z.union([z.literal(0), z.literal(30), z.literal(90), z.literal(365)]),
});
export type MemorySettings = z.infer<typeof memorySettingsSchema>;
export const DEFAULT_MEMORY_SETTINGS: MemorySettings = {
  version: 2,
  enabled: true,
  retentionDays: 0,
};
export const memorySourceSchema = z.strictObject({
  id,
  conversationId: id,
  role: z.enum(["human", "assistant"]),
  at: z.string().datetime(),
  text: z.string().min(1).max(32000),
  ordinal: z.number().int().nonnegative(),
  start: z.number().int().nonnegative(),
});
export type MemorySource = z.infer<typeof memorySourceSchema>;
const memoryCitationSchema = z.strictObject({
  sourceId: id,
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  quote: z.string().min(1).max(2000),
});
const memoryCandidateSchema = z.strictObject({
  type: memoryTypeSchema,
  text,
  subject: z.string().min(1).max(128),
  condition: z.string().max(1000),
  correction: z.boolean(),
  citations: z.array(memoryCitationSchema).min(1).max(8),
});
export const memoryGenerationSchema = z.strictObject({
  goal: z.string().max(2000),
  constraints: z.array(text).max(12),
  decisions: z.array(text).max(12),
  attempts: z.array(text).max(12),
  questions: z.array(text).max(12),
  next: z.string().max(2000),
  citations: z.array(memoryCitationSchema).max(32),
  memories: z.array(memoryCandidateSchema).max(32),
});
export type MemoryGeneration = z.infer<typeof memoryGenerationSchema>;
export type MemoryCandidate = z.infer<typeof memoryCandidateSchema>;
export const memoryRecordSchema = memoryCandidateSchema.extend({
  id,
  version: z.literal(1),
  revision: z.number().int().positive(),
  conversationId: id,
  projectId: id.nullable(),
  scope: z.enum(["conversation", "project", "global"]),
  evidence: z.enum(["user-stated", "agent-reported", "human-edited"]),
  state: z.enum(["active", "disputed", "stale", "superseded", "forgotten"]),
  pinned: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  eventAt: z.string().datetime(),
  provider: z.string().max(256),
  promptVersion: z.literal(1),
  supersedes: id.nullable(),
  lastUsedAt: z.string().datetime().nullable(),
});
export type MemoryRecord = z.infer<typeof memoryRecordSchema>;
export const memoryBrowseSchema = z.strictObject({
  projectId: id.optional(),
  conversationId: id.optional(),
  type: memoryTypeSchema.optional(),
  state: memoryRecordSchema.shape.state.optional(),
  cursor: id.optional(),
});
/**
 * Who asked for an edit or a forget. Absent means a person, so every page and gateway caller keeps
 * its current behaviour. `agent` carries the two rules explicit memory tools work under into
 * storage, the one place both tool handlers pass through: an agent edit is recorded as
 * agent-reported and cannot change `pinned`, and an agent cannot forget a pinned record at all.
 */
const actor = z.enum(["human", "agent"]).optional();
export const memoryActionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("configure"), settings: memorySettingsSchema }),
  z.strictObject({
    type: z.literal("edit"),
    id,
    revision: z.number().int().positive(),
    text: meaningfulText,
    pinned: z.boolean(),
    actor,
  }),
  z.strictObject({ type: z.literal("promote"), id, revision: z.number().int().positive() }),
  z.strictObject({ type: z.literal("forget"), id, revision: z.number().int().positive(), actor }),
  z.strictObject({ type: z.literal("resolve"), id, revision: z.number().int().positive() }),
  z.strictObject({ type: z.literal("reindex") }),
  z.strictObject({ type: z.literal("forget-scope"), projectId: id.nullable() }),
]);
export type MemoryAction = z.infer<typeof memoryActionSchema>;
export type MemoryBrowse = z.infer<typeof memoryBrowseSchema>;
/** Why the last learning attempts failed: a category and a redacted reason. */
export const MEMORY_FAILURE_CATEGORIES = [
  "provider",
  "validation",
  "storage",
  "sidecar",
  "timeout",
] as const;
export type MemoryFailureCategory = (typeof MEMORY_FAILURE_CATEGORIES)[number];
export interface MemoryLearningFailure {
  category: MemoryFailureCategory;
  /** Redacted: no paths, emails or long tokens. */
  reason: string;
  /** Consecutive failed learning jobs since the last successful publish. */
  count: number;
  at: string;
}
export interface MemorySnapshot {
  settings: MemorySettings;
  provider: string | null;
  warning: string | null;
  /** Lower-level note for failures that have not yet formed a pattern. */
  note?: string | null;
  learningFailure?: MemoryLearningFailure | null;
  busy: boolean;
  count: number;
  bytes: number;
  indexPending: number;
  indexFailed: boolean;
  projects: { id: string; label: string }[];
  conversations: { id: string; label: string }[];
}
export interface MemoryPage {
  records: MemoryRecord[];
  next: string | null;
}
export interface MemoryDetail {
  record: MemoryRecord;
  sources: MemorySource[];
  revisions: { revision: number; text: string; at: string }[];
  incomplete: boolean;
}
