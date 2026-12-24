import type { AgentMcpServer, AgentSpec, Agents } from "../agents/index.js";
import {
  CHANGE_REVIEW_TOOLS,
  type ChangeReview,
  type ChangeReviewInput,
  parseChangeReview,
  renderChangeReview,
} from "../contracts/index.js";
import { oneShot, startDeadlineAgents, startWithFallback, systemClock } from "./kernel/index.js";

/** A review reads the change and the files it needs; it gets longer than other helpers. */
const REVIEW_TIMEOUT_MS = 900_000;
const REPLY_LIMIT = 60_000;

interface ReviewMessage {
  id: string;
  text: string;
}

/** Only a complete final message can decide the review. Without IDs the entire
 * stream is one message. Never search within prose for a usable JSON fragment. */
function readVerdict(messages: ReviewMessage[]): ChangeReview {
  const ids = new Set(messages.map((message) => message.id));
  if (ids.size !== messages.length || (ids.size > 1 && ids.has("")))
    throw new Error("Ambiguous review message boundaries");
  for (const { text } of messages.slice(0, -1)) {
    try {
      parseChangeReview(text);
    } catch {
      // A progress message, which can itself be structured (for example a status).
      continue;
    }
    throw new Error("Multiple review answers");
  }
  return parseChangeReview(messages.at(-1)?.text ?? "");
}

/**
 * One independent review of a change: an isolated turn with no connectors, in `spec.cwd`, the
 * private folder the caller filled with the reviewed commit's files and the diff. The reviewer
 * may use only its dedicated snapshot tools, so it can change no file, run no command
 * and reach no network, and its only output is a verdict. A reply Code60 cannot read is an
 * error, never an approval.
 */
export async function reviewChange(
  agents: Agents,
  spec: AgentSpec,
  input: ChangeReviewInput,
  signal: AbortSignal,
  timeoutMs: number | null = REVIEW_TIMEOUT_MS,
  files?: AgentMcpServer,
): Promise<ChangeReview> {
  const abort = new AbortController();
  const timer =
    timeoutMs === null
      ? undefined
      : setTimeout(() => abort.abort(new Error("The review timed out")), timeoutMs);
  try {
    const messages: ReviewMessage[] = [];
    const { stopReason } = await oneShot(
      agents,
      { ...spec, mcpServers: files ? [files] : [] },
      renderChangeReview(input),
      AbortSignal.any([signal, abort.signal]),
      {
        promptId: "utility.factory-review",
        helperKind: "factory-review",
        outputLimit: REPLY_LIMIT,
        allow: ({ mcp, script }) =>
          !!files &&
          script === undefined &&
          mcp?.server?.replaceAll("_", "-") === files.name &&
          CHANGE_REVIEW_TOOLS.some(({ name }) => name === mcp?.tool),
        onOverflow: () => abort.abort(new Error("The review is longer than its limit")),
        exitError: () => new Error("The reviewer's provider exited"),
        onText(chunk, messageId) {
          const id = messageId ?? "";
          const current = messages.at(-1);
          if (current?.id === id) current.text += chunk;
          else messages.push({ id, text: chunk });
        },
      },
    );
    if (stopReason !== "end_turn") throw new Error("The review did not finish");
    try {
      return readVerdict(messages);
    } catch {
      throw new Error("The reviewer's answer could not be read");
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A review on the first provider of `providers`, the saved order. When that provider cannot start
 * (see `startWithFallback`), the review starts on the next one, with the fallback start deadline.
 * A review that started and then failed is never run again elsewhere.
 */
export async function reviewChangeInOrder(
  agents: Agents,
  providers: readonly string[],
  spec: (provider: string) => AgentSpec,
  input: ChangeReviewInput,
  signal: AbortSignal,
  files?: AgentMcpServer,
  displayName?: (provider: string) => string,
): Promise<ChangeReview> {
  const [first] = providers;
  if (!first) throw new Error("Connect a verified provider first.");
  const started = await startWithFallback({
    first,
    order: () => providers,
    aborted: () => signal.aborted,
    ...(displayName ? { displayName } : {}),
    attempt: ({ provider, deadlineMs }) =>
      reviewChange(
        deadlineMs === undefined ? agents : startDeadlineAgents(agents, systemClock, deadlineMs),
        spec(provider),
        input,
        signal,
        undefined,
        files,
      ),
  });
  return started.value;
}
