import { z } from "zod";

// Keep code generation disabled when this module is imported directly.
z.config({ jitless: true });

/** Bounds of one review, so a reviewer's reply can always be saved and shown. */
export const CHANGE_REVIEW_LIMITS = { summary: 1_000, finding: 1_000, findings: 20 } as const;

/**
 * How much a finding matters. Only `blocking` stops delivery; `medium` and `low` are concerns
 * the Work Owner sees beside an approval.
 */
export const CHANGE_REVIEW_SEVERITIES = ["blocking", "medium", "low"] as const;
export type ChangeReviewSeverity = (typeof CHANGE_REVIEW_SEVERITIES)[number];

/**
 * Text cut to `limit` characters, the last one an ellipsis. A reviewer that writes more than asked
 * still gave its decision, so the text is shortened, never the reply refused for it.
 */
const clipped = (limit: number) => (text: string) =>
  text.length > limit ? `${text.slice(0, limit - 1)}…` : text;

const changeReviewSchema = z.object({
  decision: z.enum(["approve", "changes", "blocked"]),
  summary: z.string().transform(clipped(CHANGE_REVIEW_LIMITS.summary)),
  findings: z
    .array(
      z.object({
        file: z.string().max(300).default(""),
        problem: z.string().trim().min(1).transform(clipped(CHANGE_REVIEW_LIMITS.finding)),
        // A reply from before severities, or one that leaves it out, means blocking.
        severity: z.enum(CHANGE_REVIEW_SEVERITIES).default("blocking"),
      }),
    )
    .max(CHANGE_REVIEW_LIMITS.findings)
    .default([]),
});
export type ChangeReview = z.infer<typeof changeReviewSchema>;
export type ChangeReviewFinding = ChangeReview["findings"][number];

/** The reply without one code fence around the whole of it, if it has one. */
function unfenced(reply: string): string {
  const fenced = /^```[A-Za-z]*\s*([\s\S]*?)\s*```$/.exec(reply.trim());
  return (fenced?.[1] ?? reply).trim();
}

/**
 * Reads a reviewer's reply: one JSON object, alone or in one code fence, and nothing else. Broken
 * JSON is never repaired and prose around the object is never searched, so a reply that is not
 * exactly one answer is not a usable one.
 *
 * Every finding has a severity; one without counts as blocking. Only blocking findings stop
 * delivery, so an approval may list medium and low findings, an approval with a blocking one
 * counts as a request for changes, and a request for changes with no blocking finding is not a
 * usable answer. A blocked review may list findings of any severity, or none.
 */
export function parseChangeReview(reply: string): ChangeReview {
  const review = changeReviewSchema.parse(JSON.parse(unfenced(reply)));
  if (review.decision === "blocked") return review;
  const blocking = review.findings.some(({ severity }) => severity === "blocking");
  if (review.decision === "changes" && !blocking)
    throw new Error("The reviewer asked for changes without naming a blocking finding");
  return blocking ? { ...review, decision: "changes" } : review;
}
