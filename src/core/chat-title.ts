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
        helperKind: "chat-title",
        outputLimit: 2_000,
        onOverflow: () => failure.abort(new Error("Chat title response is too large")),
        exitError: () => new Error("Chat title agent exited"),
      },
    );
    const title = text
      .trim()
      .replace(/^["']|["']$/g, "")
      .trim();
    const shortened = shortenChatTitle(title);
    if (
      stopReason !== "end_turn" ||
      !shortened ||
      [...title].some(
        (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      )
    )
      throw new Error("Invalid chat title");
    return shortened;
  } catch (error) {
    if (signal.aborted) throw new Error("Chat title cancelled");
    if (failure.signal.aborted) throw failure.signal.reason;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
