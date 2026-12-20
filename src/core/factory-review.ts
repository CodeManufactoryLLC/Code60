import type { AgentSpec, Agents } from "../agents/index.js";
import {
  type FactoryReview,
  type FactoryReviewInput,
  parseFactoryReview,
  renderFactoryReview,
} from "../contracts/index.js";
import { oneShot } from "./kernel/index.js";

/** A review reads the change and the files it needs; it gets longer than other helpers. */
const REVIEW_TIMEOUT_MS = 900_000;
const REPLY_LIMIT = 60_000;

/**
 * One review of a Factory change: an isolated turn with no connectors, in `spec.cwd`, the
 * private folder the caller filled with the reviewed commit's files and the diff. The reviewer
 * may only read: every permission request is denied, so it can change no file, run no command
 * and reach no network, and its only output is a verdict. A reply Code60 cannot read is an
 * error, never an approval (SEC-2.4.4). `onText` sees the reply as it streams, for a person to
 * watch; it is display only and never decides the verdict.
 */
export async function reviewFactoryChange(
  agents: Agents,
  spec: AgentSpec,
  input: FactoryReviewInput,
  signal: AbortSignal,
  timeoutMs: number | null = REVIEW_TIMEOUT_MS,
  onText?: (chunk: string) => void,
): Promise<FactoryReview> {
  const abort = new AbortController();
  const timer =
    timeoutMs === null
      ? undefined
      : setTimeout(() => abort.abort(new Error("The review timed out")), timeoutMs);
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
