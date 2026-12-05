import type { AgentSpec, Agents } from "../agents/index.js";
import {
  renderSearchSummaryPrompt,
  SEARCH_EXCERPT_LIMIT,
  SEARCH_QUERY_LIMIT,
  SEARCH_SOURCE_LIMIT,
  SEARCH_SUMMARY_LIMIT,
  type SearchSummarySource,
} from "../contracts/index.js";
import { oneShot } from "./kernel/index.js";

/** One background ACP turn; no run records, worktrees, gateway, or conversation state. */
export async function summarizeSearch(
  agents: Agents,
  spec: AgentSpec,
  query: string,
  sources: readonly SearchSummarySource[],
  signal: AbortSignal,
  timeoutMs = 300_000,
  instructions?: string,
): Promise<string> {
  if (!query.trim() || query.length > SEARCH_QUERY_LIMIT) throw new Error("Invalid search query");
  if (
    sources.length > SEARCH_SOURCE_LIMIT ||
    sources.some((source) => source.text.length > SEARCH_EXCERPT_LIMIT)
  )
    throw new Error("Invalid search evidence");
  const failure = new AbortController();
  const timer = setTimeout(
    () => failure.abort(new Error("Overview timed out after five minutes")),
    timeoutMs,
  );
  const combined = AbortSignal.any([signal, failure.signal]);
  try {
    const { stopReason, text } = await oneShot(
      agents,
      spec,
      renderSearchSummaryPrompt(query, sources, instructions),
      combined,
      {
        promptId: "utility.search-overview",
        helperKind: "search-summary",
        outputLimit: SEARCH_SUMMARY_LIMIT,
        onOverflow: () => failure.abort(new Error("Overview response is too large")),
        exitError: () => new Error("Overview worker exited unexpectedly"),
      },
    );
    if (stopReason !== "end_turn")
      throw new Error(`Overview ended without a complete result (${stopReason})`);
    if (!text.trim()) throw new Error("The provider returned an empty overview");
    return text.trim();
  } catch (error) {
    if (signal.aborted) throw new Error("Overview cancelled");
    if (failure.signal.aborted) throw failure.signal.reason;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
