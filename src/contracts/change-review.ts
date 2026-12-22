import { z } from "zod";

// Keep code generation disabled when this module is imported directly.
z.config({ jitless: true });

/** Bounds of one review, so a reviewer's reply can always be saved and shown. */
export const CHANGE_REVIEW_LIMITS = { summary: 1_000, finding: 1_000, findings: 20 } as const;

const changeReviewSchema = z.object({
  decision: z.enum(["approve", "changes", "blocked"]),
  summary: z.string().max(CHANGE_REVIEW_LIMITS.summary),
  findings: z
    .array(
      z.object({
        file: z.string().max(300).default(""),
        problem: z.string().trim().min(1).max(CHANGE_REVIEW_LIMITS.finding),
      }),
    )
    .max(CHANGE_REVIEW_LIMITS.findings)
    .default([]),
});
export type ChangeReview = z.infer<typeof changeReviewSchema>;

/**
 * Reads a reviewer's reply. An approval that still lists findings counts as a request for changes,
 * and a request for changes with no finding is not a usable answer.
 */
export function parseChangeReview(reply: string): ChangeReview {
  const review = changeReviewSchema.parse(
    JSON.parse(reply.trim().replace(/^```(?:json)?\s*|\s*```$/g, "")),
  );
  if (review.decision === "blocked") return review;
  if (review.decision === "changes" && review.findings.length === 0)
    throw new Error("The reviewer asked for changes without naming one");
  return review.findings.length ? { ...review, decision: "changes" } : review;
}
