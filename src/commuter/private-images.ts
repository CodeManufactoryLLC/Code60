import { randomUUID } from "node:crypto";
import type {
  AssistantMessage,
  ImageContent,
  TextContent,
  ThinkingContent,
  ToolCall,
} from "@earendil-works/pi-ai";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

const OMITTED = "[image omitted]";
// A refusal can cut off an echo mid-payload. Match a substantial prefix so
// ordinary short words at the end of a response aren't mistaken for bytes.
const MIN_ECHO_PREFIX = 24;

/** Replaces every submitted image a provider repeated in its reply, before pi saves the reply. */
export function scrubEchoes(message: AssistantMessage, images: readonly ImageContent[]) {
  function scrub(value: string) {
    for (const { data, mimeType } of images) {
      if (!data) continue;
      const header = `data:${mimeType};base64,`;
      if (value.includes(data))
        value = value.replaceAll(header + data, OMITTED).replaceAll(data, OMITTED);
      if (message.stopReason === "stop") continue;
      const start = value.lastIndexOf(data.slice(0, MIN_ECHO_PREFIX));
      if (start >= 0 && data.startsWith(value.slice(start))) {
        const before = value.slice(0, start);
        value = (before.endsWith(header) ? before.slice(0, -header.length) : before) + OMITTED;
      }
    }
    return value;
  }
  // Check keys too. Malformed calls can include the original JSON in argumentsError.
  function containsEcho(value: unknown): boolean {
    if (typeof value === "string") return scrub(value) !== value;
    if (!value || typeof value !== "object") return false;
    return Object.entries(value).some(([key, item]) => scrub(key) !== key || containsEcho(item));
  }

  function protectTool(call: ToolCall): ToolCall {
    if (!containsEcho(call)) return call;
    // Pi both saves and executes this object. Its validator rejects argumentsError
    // before permission or execution, even for tools that accept empty arguments.
    return {
      type: "toolCall",
      id: containsEcho(call.id) ? randomUUID() : call.id,
      name: containsEcho(call.name) ? "blocked" : call.name,
      arguments: {},
      argumentsError: "Blocked tool call containing the submitted image.",
    };
  }

  const content: AssistantMessage["content"] = [];
  type Prose = TextContent | ThinkingContent;
  const prose = (block: Prose) => (block.type === "text" ? block.text : block.thinking);
  const run: Prose[] = [];
  function flush() {
    const first = run[0];
    if (!first) return;
    // Detect echoes across adjacent blocks, but never reuse a signature on edited text.
    // Keep whole, unchanged blocks on either side of the replacement.
    const safe = scrub(run.map(prose).join(""));
    let start = 0;
    let end = safe.length;
    let kept = 0;
    for (const block of run) {
      const value = prose(block);
      if (!safe.startsWith(value, start)) break;
      content.push(block);
      start += value.length;
      kept++;
    }
    const suffix: Prose[] = [];
    for (const block of run.slice(kept).reverse()) {
      const value = prose(block);
      if (end - value.length < start || !safe.endsWith(value, end)) break;
      suffix.push(block);
      end -= value.length;
    }
    if (end > start) {
      const value = safe.slice(start, end);
      content.push(
        first.type === "text"
          ? { type: "text", text: value }
          : { type: "thinking", thinking: value },
      );
    }
    for (const block of suffix.reverse()) content.push(block);
    run.length = 0;
  }

  for (const block of message.content) {
    if (block.type !== run[0]?.type) flush();
    if (block.type === "toolCall") content.push(protectTool(block));
    else if (block.type === "text" && containsEcho(block.textSignature))
      run.push({ type: "text", text: block.text });
    else if (block.type === "thinking" && containsEcho(block.thinkingSignature))
      run.push({ type: "thinking", thinking: block.thinking });
    else run.push(block);
  }
  flush();
  // A provider can also attach diagnostic details to a reply.
  const safe = { ...message, content };
  if (containsEcho(safe.diagnostics)) delete safe.diagnostics;
  if (containsEcho(safe.errorMessage)) delete safe.errorMessage;
  if (containsEcho(safe.responseId)) delete safe.responseId;
  return safe;
}

/**
 * Keeps images a person sent out of the replies pi saves. Pi holds every submitted image in the
 * session's context, so any later reply can repeat one: the images are remembered for the
 * session's life, including those already in a resumed session's history.
 */
export class PrivateImages {
  private readonly images = new Map<string, ImageContent>();

  /** Remembers the images in user messages. Pi resizes an image before it reaches message_end. */
  remember(message: { role?: unknown; content?: unknown }): void {
    if (message.role !== "user" || !Array.isArray(message.content)) return;
    for (const block of message.content as { type?: unknown }[])
      if (block.type === "image") {
        const image = block as ImageContent;
        if (image.data) this.images.set(image.data, image);
      }
  }

  readonly extension: ExtensionFactory = (pi) => {
    pi.on("message_end", ({ message }) => {
      if (message.role === "user") this.remember(message);
      if (message.role !== "assistant" || this.images.size === 0) return;
      return { message: scrubEchoes(message, [...this.images.values()]) };
    });
  };
}
