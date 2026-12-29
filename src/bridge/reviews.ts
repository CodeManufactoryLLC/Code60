import { z } from "zod";
import { isConflictRequest, runStatusSchema } from "../contracts/index.js";
import {
  type ProjectRequestIdentity,
  pairedProjectIdentity,
  projectRequestFields,
} from "./project-identity.js";

const uuid = z.string().uuid();
const run = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
const text = z.string().max(8_000);
const key = z.string().min(1).max(2_048);
const project = z.string().min(1).max(4_096);
export const reviewAnchorSchema = z
  .strictObject({
    revisionId: uuid,
    fileKey: key,
    side: z.enum(["original", "modified"]),
    start: z.number().int().min(1).max(1_000_000),
    end: z.number().int().min(1).max(1_000_000),
  })
  .refine((value) => value.end >= value.start && value.end - value.start <= 200);
const reviewFileSchema = z.strictObject({
  key,
  runId: run,
  path: key,
  oldPath: key,
  status: z.enum(["added", "modified", "deleted", "renamed"]),
  fingerprint: z.string().max(160),
  additions: z.number().int().min(0).optional(),
  deletions: z.number().int().min(0).optional(),
  lineCountsUnavailable: z.literal(true).optional(),
  limitation: z.string().max(200).optional(),
});
const captureSchema = z.strictObject({
  sources: z
    .array(
      z.strictObject({
        runId: run,
        base: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
        commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
      }),
    )
    .max(100),
  outcomes: z.array(z.strictObject({ runId: run, status: runStatusSchema })).max(100),
});
const reviewRevisionSchema = z.strictObject({
  id: uuid,
  at: z.string(),
  files: z.array(reviewFileSchema).max(2_000),
  sources: captureSchema.shape.sources.optional(),
  errors: z.array(z.strictObject({ runId: run, message: z.string().max(2_000) })).max(100),
  outcomes: captureSchema.shape.outcomes.optional(),
});
const reviewCommentSchema = z.strictObject({
  id: uuid,
  text,
  anchor: reviewAnchorSchema.optional(),
  revisionId: uuid,
  state: z.enum(["draft", "sent", "resolved"]),
  addressed: z.string().max(2_000).optional(),
});
const reviewSubmissionSchema = z.strictObject({
  deliveredTurn: z.number().int().min(1).optional(),
  deliveredChatId: run.optional(),
  id: uuid,
  revisionId: uuid,
  commentIds: z.array(uuid).min(1).max(100),
  state: z.enum(["pending", "delivering", "delivered", "failed", "withdrawn"]),
  error: z.string().max(2_000).optional(),
});
const nativeIdentity = z.string().regex(/^(?:0|[1-9][0-9]{0,39})$/);
const relayProvenanceSchema = z.strictObject({
  conversationId: uuid,
  generation: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  taskId: uuid,
  targetId: uuid,
  cwd: z.string().min(1).max(32_768),
  device: nativeIdentity,
  inode: nativeIdentity,
  workspaceMode: z.enum(["direct", "worktree"]),
  /** Captured for reading only: Code60 never integrates an exploratory review automatically. */
  exploratory: z.literal(true).optional(),
  baseline: z
    .string()
    .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
    .optional(),
});
export const REVIEW_FORMAT = 2;
export const reviewIdSchema = uuid;
const legacyReviewSchema = z.strictObject({
  version: z.number().int().min(0).default(0),
  format: z.literal(1),
  id: uuid,
  project,
  title: z.string().max(160),
  originChatId: run.nullable(),
  chatId: run.nullable(),
  turn: z.number().int().min(0),
  workers: z
    .array(
      z.strictObject({
        runId: run,
        label: z.string().max(160),
        turn: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
        checkout: z
          .strictObject({
            cwd: z.string().min(1).max(32_768),
            device: nativeIdentity,
            inode: nativeIdentity,
            base: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
            branch: z.string().min(1).max(4_096),
          })
          .optional(),
      }),
    )
    .max(100),
  revisions: z.array(reviewRevisionSchema).max(100),
  comments: z.array(reviewCommentSchema).max(1_000),
  submissions: z.array(reviewSubmissionSchema).max(100),
  reviewed: z.record(key, z.string().max(160)),
  error: z.string().max(2_000).optional(),
  relay: relayProvenanceSchema.optional(),
  /** A project chat's exploratory workers: captured for reading, never merged into the project. */
  exploratory: z.literal(true).optional(),
  /** Written by earlier builds that merged workers into a separate chat working tree. Ignored. */
  integration: z.strictObject({ id: uuid, path: z.string().min(1).max(32_768) }).optional(),
});
const currentReviewSchema = legacyReviewSchema.extend({
  format: z.literal(REVIEW_FORMAT),
  revisions: z.array(reviewRevisionSchema),
  latestCapture: captureSchema.optional(),
});
export const reviewSchema = z.discriminatedUnion("format", [
  legacyReviewSchema,
  currentReviewSchema,
]);
export type Review = ProjectRequestIdentity &
  (
    | (z.infer<typeof legacyReviewSchema> & { latestCapture?: never })
    | z.infer<typeof currentReviewSchema>
  );
export type ReviewSummary = Pick<
  Review,
  | "id"
  | "version"
  | "project"
  | "title"
  | "chatId"
  | "originChatId"
  | "turn"
  | "workers"
  | "submissions"
> &
  ProjectRequestIdentity & {
    error?: string;
    /** The submissions that are conflict requests Code60 wrote, not the person's feedback. */
    conflictRequests?: string[];
    revisions: (Pick<ReviewRevision, "id" | "at" | "outcomes"> & {
      fileCount?: number;
      incomplete?: boolean;
      request?: { chatId: string; turn: number } | undefined;
    })[];
  };

/** Whether a submission is a conflict request Code60 wrote, by the mark on its one comment. */
export function conflictBatch(
  review: Pick<Review, "comments">,
  batch: Pick<Review["submissions"][number], "commentIds">,
): boolean {
  return (
    batch.commentIds.length === 1 &&
    review.comments.some(
      (comment) => comment.id === batch.commentIds[0] && isConflictRequest(comment.text),
    )
  );
}

export function summarizeReview(review: Review): ReviewSummary {
  const { id, version, project, title, chatId, originChatId, turn, workers, submissions, error } =
    review;
  const conflictRequests = submissions
    .filter((batch) => conflictBatch(review, batch))
    .map((batch) => batch.id);
  return {
    id,
    version,
    project,
    title,
    chatId,
    originChatId,
    turn,
    workers: workers.map(({ runId, label, turn }) => ({
      runId,
      label,
      ...(turn === undefined ? {} : { turn }),
    })),
    submissions,
    ...(conflictRequests.length ? { conflictRequests } : {}),
    ...(error ? { error } : {}),
    revisions: review.revisions.map(({ id, at, files, errors, outcomes }) => ({
      id,
      at,
      fileCount: new Set(files.map((file) => file.path)).size,
      incomplete: errors.length > 0,
      ...(outcomes ? { outcomes } : {}),
    })),
  };
}
/** A full saved revision or the summary row lists already load; neither needs another read. */
type ShownRevisionInput =
  | Pick<ReviewRevision, "id" | "files" | "errors">
  | Pick<ReviewSummary["revisions"][number], "id" | "fileCount" | "incomplete">;
export interface ShownRevision {
  id: string;
  /** Counts shown revisions only, from 1. */
  number: number;
  latest: boolean;
  /** Empty, but the revision before it had files or capture errors. */
  reverted: boolean;
}
const hasContent = (revision: ShownRevisionInput) =>
  "files" in revision
    ? revision.files.length > 0 || revision.errors.length > 0
    : (revision.fileCount ?? 0) > 0 || !!revision.incomplete;

/**
 * The revisions a person sees, in saved order. Empty revisions are hidden unless they follow one
 * with content, which makes them "Changes reverted". Saved revisions and their IDs never change.
 */
export function presentRevisions(revisions: readonly ShownRevisionInput[]): ShownRevision[] {
  const shown: Omit<ShownRevision, "latest">[] = [];
  revisions.forEach((revision, index) => {
    const content = hasContent(revision);
    const before = revisions[index - 1];
    if (!content && !(before && hasContent(before))) return;
    shown.push({ id: revision.id, number: shown.length + 1, reverted: !content });
  });
  return shown.map((revision, index) => ({ ...revision, latest: index === shown.length - 1 }));
}
/** One label for sight and screen readers, such as "Snapshot 2, Latest, Changes reverted". */
export function revisionLabel(noun: string, revision: ShownRevision): string {
  return [
    `${noun} ${revision.number}`,
    ...(revision.latest ? ["Latest"] : []),
    ...(revision.reverted ? ["Changes reverted"] : []),
  ].join(", ");
}
export type ReviewRevision = z.infer<typeof reviewRevisionSchema>;
export type ReviewFile = z.infer<typeof reviewFileSchema>;
export interface ReviewContent {
  file: ReviewFile;
  original: string;
  modified: string;
}

const identity = { project, reviewId: uuid, ...projectRequestFields };
const reviewActionSchema = z
  .discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("open-run"),
      project,
      runId: run,
      /** The conversation the review reports to; by default, the chat that dispatched the worker. */
      chatId: run.optional(),
      ...projectRequestFields,
    }),
    z.strictObject({ type: z.literal("reconnect"), ...identity, chatId: run }),
    z.strictObject({
      type: z.literal("comment"),
      ...identity,
      id: uuid,
      revisionId: uuid,
      text,
      anchor: reviewAnchorSchema.optional(),
    }),
    z.strictObject({ type: z.literal("delete-comment"), ...identity, id: uuid }),
    z.strictObject({ type: z.literal("resolve"), ...identity, id: uuid, resolved: z.boolean() }),
    z.strictObject({
      type: z.literal("reviewed"),
      ...identity,
      revisionId: uuid,
      fileKey: key,
      reviewed: z.boolean(),
    }),
    z.strictObject({ type: z.literal("submit"), ...identity, id: uuid, revisionId: uuid }),
    z.strictObject({ type: z.literal("withdraw"), ...identity, id: uuid }),
    z.strictObject({ type: z.literal("retry"), ...identity, id: uuid }),
  ])
  .refine(pairedProjectIdentity);
const reviewReadSchema = z
  .strictObject({
    ...identity,
    requestId: uuid,
    revisionId: uuid.optional(),
  })
  .refine(pairedProjectIdentity);
const reviewFileReadSchema = z
  .strictObject({
    ...identity,
    requestId: uuid,
    revisionId: uuid,
    fileKey: key,
  })
  .refine(pairedProjectIdentity);
export type ReviewAction = z.infer<typeof reviewActionSchema>;
export type ReviewRead = z.infer<typeof reviewReadSchema>;
export type ReviewFileRead = z.infer<typeof reviewFileReadSchema>;
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value, { jitless: true });
  if (!result.success) throw new Error("Invalid review request");
  return result.data;
}
export const parseReviewAction = (value: unknown) => parse(reviewActionSchema, value);
export const parseReviewRead = (value: unknown) => parse(reviewReadSchema, value);
export const parseReviewFileRead = (value: unknown) => parse(reviewFileReadSchema, value);
