import { createHash, randomUUID } from "node:crypto";
import {
  type Actor,
  AGENT_MESSAGE_VERSION,
  type AgentMessage,
  builtInPromptText,
  type InternalPromptId,
  type MessageHeader,
  type MessagePart,
  type MessagePartInput,
} from "../../contracts/index.js";

/** The content hash a delivered text is stored under. */
export function textDigest(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** The fingerprint eval records use for a prompt's text (`scripts/eval-records.mjs`). */
export function promptFingerprint(text: string): string {
  return `sha256:${textDigest(text)}`;
}

/**
 * A part built from a catalogued prompt. `used` is the template text this turn was built from;
 * when the person edited it, the part carries that text's fingerprint and is marked `edited`,
 * because no eval record covers it.
 */
export function catalogPart(
  promptId: InternalPromptId,
  part: Omit<MessagePartInput, "promptId" | "fingerprint" | "edited">,
  used?: string,
): MessagePartInput {
  const builtIn = builtInPromptText(promptId);
  const text = used ?? builtIn;
  return {
    ...part,
    promptId,
    fingerprint: promptFingerprint(text),
    ...(text === builtIn ? {} : { edited: true as const }),
  };
}

/** A part measured against the text it describes. */
export function measuredPart(part: MessagePartInput, text: string | number): MessagePart {
  return { ...part, chars: typeof text === "number" ? Math.max(0, text) : text.length };
}

/**
 * Collects the parts of one prompt while its text is assembled, outermost layer last. The text
 * itself is built by the caller exactly as before; the draft only describes it, so adding a
 * draft never changes a delivered byte.
 */
export class MessageDraft {
  private parts: MessagePart[] = [];

  /** Adds a piece that follows everything added so far. */
  append(part: MessagePartInput, text: string | number): this {
    this.parts.push(measuredPart(part, text));
    return this;
  }

  /** Adds a piece that goes before everything added so far. */
  prepend(part: MessagePartInput, text: string | number): this {
    this.parts.unshift(measuredPart(part, text));
    return this;
  }

  appendAll(parts: readonly MessagePart[]): this {
    this.parts.push(...parts);
    return this;
  }

  /** The envelope for the exact text sent. The caller stores that text under `sha256`. */
  seal(header: MessageHeader, delivered: string): AgentMessage {
    return {
      v: AGENT_MESSAGE_VERSION,
      id: randomUUID(),
      ...header,
      parts: this.parts.slice(0, 64),
      delivered: { sha256: textDigest(delivered), chars: delivered.length },
    };
  }
}

/** An author's own words: a part with no catalog entry. */
export function authoredPart(
  author: Actor,
  kind: MessagePartInput["kind"] = "instruction",
  authority: MessagePartInput["authority"] = "may-instruct",
): MessagePartInput {
  return { kind, author, authority };
}
