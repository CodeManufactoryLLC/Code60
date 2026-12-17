import type { AgentSpec, Agents } from "../agents/index.js";
import { CHAT_TITLE_GUARDRAIL, DEFAULT_PROMPT_TEMPLATES } from "../contracts/index.js";
import { oneShot } from "./kernel/index.js";

const TITLE_LIMIT = 19;

/**
 * Fits a title to the sidebar limit. A longer title is cut after its last whole word, so it never
 * ends mid-word; a single word longer than the limit is cut at the limit.
 */
function shortenChatTitle(title: string): string {
  const characters = [...title];
  if (characters.length <= TITLE_LIMIT) return title.trimEnd();
  const head = characters.slice(0, TITLE_LIMIT).join("");
  if (/\s/u.test(characters[TITLE_LIMIT] ?? "")) return head.trimEnd();
  const lastGap = head.search(/\s+\S*$/u);
  // Drop the cut word, then any joining punctuation left hanging before it.
  return lastGap > 0 ? head.slice(0, lastGap).replace(/[\s&,:;/+-]+$/u, "") || head : head;
}

/**
 * The title Code60 shows for a model's reply: wrapping quotes trimmed and fitted to the sidebar
 * limit. Undefined when the reply cannot be a title (empty, or holding control characters).
 */
export function chatTitleFromReply(text: string): string | undefined {
  const title = text
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim();
  const shortened = shortenChatTitle(title);
  if (
    !shortened ||
    [...title].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  )
    return undefined;
  return shortened;
}

/**
 * The title Code60 shows for a title an agent reports about its own session. It gets the same
 * checks as a title run's reply; undefined means the agent's title is ignored.
 */
export function chatTitleFromAgent(title: string): string | undefined {
  return chatTitleFromReply(title);
}

/** A presentation-only turn, isolated from the conversation and denied tool permissions. */
export async function generateChatTitle(
  agents: Agents,
  spec: AgentSpec,
  firstMessage: string,
  reply: string,
  signal: AbortSignal,
  instructions: string = DEFAULT_PROMPT_TEMPLATES["utility.chat-title"],
): Promise<string> {
  const failure = new AbortController();
  const timer = setTimeout(() => failure.abort(new Error("Chat title timed out")), 30_000);
  const combined = AbortSignal.any([signal, failure.signal]);
  try {
    const { stopReason, text } = await oneShot(
      agents,
      spec,
      `${instructions} ${CHAT_TITLE_GUARDRAIL}\n${JSON.stringify({
        user: firstMessage.slice(0, 8_000),
        assistant: reply.slice(0, 8_000),
      })}`,
      combined,
      {
        promptId: "utility.chat-title",
        helperKind: "chat-title",
        template: instructions,
        outputLimit: 2_000,
        onOverflow: () => failure.abort(new Error("Chat title response is too large")),
        exitError: () => new Error("Chat title agent exited"),
      },
    );
    const shown = chatTitleFromReply(text);
    if (stopReason !== "end_turn" || !shown) throw new Error("Invalid chat title");
    return shown;
  } catch (error) {
    if (signal.aborted) throw new Error("Chat title cancelled");
    if (failure.signal.aborted) throw failure.signal.reason;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
