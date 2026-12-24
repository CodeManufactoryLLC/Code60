import type { AgentMcpServer, AgentSpec, Agents } from "../agents/index.js";
import {
  CHANGE_REVIEW_TOOLS,
  type ChangeReview,
  type ChangeReviewInput,
  parseChangeReview,
  renderChangeReview,
} from "../contracts/index.js";
<<<<<<< HEAD
import { diagnosticText } from "../platform/index.js";
import { oneShot } from "./kernel/index.js";
||||||| 2fbdb80a
import { oneShot } from "./kernel/index.js";
=======
import { oneShot, startDeadlineAgents, startWithFallback, systemClock } from "./kernel/index.js";
>>>>>>> 137a065469b9dd3162e3142dbf173f7a1c6a8b8a

/** A review reads the change and the files it needs; it gets longer than other helpers. */
const REVIEW_TIMEOUT_MS = 900_000;
const REPLY_LIMIT = 60_000;

interface ReviewMessage {
  id: string;
  /** Tool calls and thoughts before it: text on either side of one is never one message. */
  step: number;
  text: string;
}

/** Characters of a reply kept from each end when it cannot be read. */
const EXCERPT_CHARS = 500;

/** Only a complete final message can decide the review. Without IDs, text between two tool
 * calls or thoughts is one message. Never search within prose for a usable JSON fragment. */
function readVerdict(all: ReviewMessage[]): ChangeReview {
  // A message of only whitespace says nothing, so it can neither decide nor hide the answer.
  const messages = all.filter(({ text }) => text.trim() !== "");
  const keys = new Set(messages.map(({ id, step }) => `${id}\u0000${step}`));
  const named = messages.filter(({ id }) => id !== "").length;
  if (keys.size !== messages.length || (named > 0 && named < messages.length))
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

/** Why a reply was refused, on one short line: a schema error names each field. */
function refusal(error: unknown): string {
  const issues = (error as { issues?: { path: PropertyKey[]; message: string }[] }).issues;
  const text = Array.isArray(issues)
    ? issues
        .map(({ path, message }) => `${path.map(String).join(".") || "reply"}: ${message}`)
        .join("; ")
    : error instanceof Error
      ? error.message
      : String(error);
  const line = diagnosticText(text, Number.POSITIVE_INFINITY).replace(/\s+/g, " ").trim();
  return line.length > 300 ? `${line.slice(0, 299)}…` : line;
}

/**
 * A bounded, redacted view of a reply Code60 could not read, for whoever diagnoses it: its size,
 * its message boundaries and its two ends, quoted as untrusted text, never as instructions.
 */
function unreadable(messages: ReviewMessage[], error: unknown): Error {
  const reply = messages.map(({ text }) => text).join("");
  const clean = (text: string) => JSON.stringify(diagnosticText(text, Number.POSITIVE_INFINITY));
  const shape = `${reply.length} characters in ${messages.length} message${messages.length === 1 ? "" : "s"}${messages.some(({ id }) => id !== "") ? "" : " without IDs"}`;
  const quoted =
    reply.length <= EXCERPT_CHARS * 2
      ? `It was (untrusted text): ${clean(reply)}`
      : `It began (untrusted text): ${clean(reply.slice(0, EXCERPT_CHARS))} and ended: ${clean(reply.slice(-EXCERPT_CHARS))}`;
  return new Error(
    `The reviewer's answer could not be read: ${refusal(error)}. The reply had ${shape}. ${quoted}`,
    { cause: error },
  );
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
        onText(chunk, messageId, step) {
          const id = messageId ?? "";
          const current = messages.at(-1);
          if (current?.id === id && current.step === step) current.text += chunk;
          else messages.push({ id, step, text: chunk });
        },
      },
    );
    if (stopReason !== "end_turn") throw new Error("The review did not finish");
    try {
      return readVerdict(messages);
    } catch (error) {
      throw unreadable(messages, error);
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
