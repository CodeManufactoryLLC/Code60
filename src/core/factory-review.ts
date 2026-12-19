import type { AgentSpec, Agents } from "../agents/index.js";
import {
  FACTORY_REVIEW_DIFF_LIMIT,
  type FactoryReview,
  type FactoryReviewInput,
  parseFactoryReview,
  renderFactoryReview,
} from "../contracts/index.js";
import { oneShot } from "./kernel/index.js";

/** A review reads a whole diff; it gets longer than other helpers. */
const REVIEW_TIMEOUT_MS = 600_000;
const REPLY_LIMIT = 60_000;

/**
 * One review of a Factory change: an isolated turn with no tools, no permissions
 * and no project directory, whose only output is a verdict. A reply Code60 cannot read is an
 * error, never an approval (SEC-2.4.4). `onText` sees the reply as it streams, for a person to
 * watch; it is display only and never decides the verdict.
 */
export async function reviewFactoryChange(
  agents: Agents,
  spec: AgentSpec,
  input: FactoryReviewInput,
  signal: AbortSignal,
  timeoutMs: number = REVIEW_TIMEOUT_MS,
  onText?: (chunk: string) => void,
): Promise<FactoryReview> {
  if (input.diff.length > FACTORY_REVIEW_DIFF_LIMIT)
    throw new Error("The change is too large to review");
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(new Error("The review timed out")), timeoutMs);
  try {
    const { stopReason, text } = await oneShot(
      agents,
      { ...spec, mcpServers: [] },
      renderFactoryReview(input),
      AbortSignal.any([signal, abort.signal]),
      {
        promptId: "utility.factory-review",
        helperKind: "factory-review",
        outputLimit: REPLY_LIMIT,
        onOverflow: () => abort.abort(new Error("The review is longer than its limit")),
        exitError: () => new Error("The reviewer's provider exited"),
        onText,
      },
    );
    if (stopReason !== "end_turn") throw new Error("The review did not finish");
    try {
      return parseFactoryReview(text);
    } catch {
      throw new Error("The reviewer's answer could not be read");
    }
  } finally {
    clearTimeout(timer);
  }
}
