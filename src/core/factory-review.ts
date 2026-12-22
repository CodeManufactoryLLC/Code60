import type { AgentMcpServer, AgentSpec, Agents } from "../agents/index.js";
import {
  FACTORY_REVIEW_TOOLS,
  type FactoryReview,
  type FactoryReviewInput,
  parseFactoryReview,
  renderFactoryReview,
} from "../contracts/index.js";
import { oneShot } from "./kernel/index.js";

/** A review reads the change and the files it needs; it gets longer than other helpers. */
const REVIEW_TIMEOUT_MS = 900_000;
const REPLY_LIMIT = 60_000;

interface ReviewMessage {
  id: string;
  text: string;
}

/** Only a complete final message can decide the review. Without IDs the entire
 * stream is one message. Never search within prose for a usable JSON fragment. */
function readVerdict(messages: ReviewMessage[]): FactoryReview {
  const ids = new Set(messages.map((message) => message.id));
  if (ids.size !== messages.length || (ids.size > 1 && ids.has("")))
    throw new Error("Ambiguous review message boundaries");
  for (const { text } of messages.slice(0, -1)) {
    try {
      parseFactoryReview(text);
    } catch {
      // A progress message, which can itself be structured (for example a status).
      continue;
    }
    throw new Error("Multiple review answers");
  }
  return parseFactoryReview(messages.at(-1)?.text ?? "");
}

/**
 * One review of a Factory change: an isolated turn with no connectors, in `spec.cwd`, the
 * private folder the caller filled with the reviewed commit's files and the diff. The reviewer
 * may use only its dedicated snapshot tools, so it can change no file, run no command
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
  files?: AgentMcpServer,
): Promise<FactoryReview> {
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
      renderFactoryReview(input),
      AbortSignal.any([signal, abort.signal]),
      {
        promptId: "utility.factory-review",
        helperKind: "factory-review",
        outputLimit: REPLY_LIMIT,
        allow: ({ mcp, script }) =>
          !!files &&
          script === undefined &&
          mcp?.server?.replaceAll("_", "-") === files.name &&
          FACTORY_REVIEW_TOOLS.some(({ name }) => name === mcp?.tool),
        onOverflow: () => abort.abort(new Error("The review is longer than its limit")),
        exitError: () => new Error("The reviewer's provider exited"),
        onText(chunk, messageId) {
          const id = messageId ?? "";
          const current = messages.at(-1);
          if (current?.id === id) current.text += chunk;
          else messages.push({ id, text: chunk });
          onText?.(chunk);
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
