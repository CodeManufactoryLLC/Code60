import { randomUUID } from "node:crypto";
import type {
  AssistantMessage,
  ImageContent,
  TextContent,
  ThinkingContent,
  ToolCall,
  UserMessage,
} from "@earendil-works/pi-ai";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

const OMITTED = "[image omitted]";
// A refusal can cut off an echo mid-payload. Match a substantial prefix so
// ordinary short words at the end of a response aren't mistaken for bytes.
const MIN_ECHO_PREFIX = 24;

/** An image-only turn still needs a nonempty user message on later requests. */
function historyText(blocks: (TextContent | ImageContent)[]): TextContent[] {
  const text = blocks.filter((block) => block.type === "text");
  return text.some((block) => block.text.trim()) ? text : [{ type: "text", text: OMITTED }];
}

function scrubEchoes(message: AssistantMessage, images: ImageContent[]): AssistantMessage {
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
    // Detect echoes across signatures, but never reuse a signature on edited text.
    // Retain whole, unchanged blocks on either side of the replacement.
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
  // A provider can also attach diagnostic details to a successful tool response.
  const safe = { ...message, content };
  if (containsEcho(safe.diagnostics)) delete safe.diagnostics;
  if (containsEcho(safe.errorMessage)) delete safe.errorMessage;
  if (containsEcho(safe.responseId)) delete safe.responseId;
  return safe;
}

/**
 * Pi normalizes both immediate and queued images before message_end, then saves
 * the finalized message. Its request hook sees a clone of that history. Match
 * by an opaque id so identical captions and timestamps cannot mix deliveries.
 */
export class PrivateImages {
  private readonly pending = new Map<string, (TextContent | ImageContent)[]>();
  // A later response in the same tool loop can still echo an earlier image.
  // Only pending can put bytes on the wire. Forget the matchers at agent_end.
  private readonly delivered: ImageContent[] = [];
  private imageRequest = false;

  constructor(private readonly safeError: (error: string | undefined) => string) {}

  get holdDeltas() {
    return this.imageRequest;
  }

  private project(message: UserMessage): UserMessage {
    if (!Array.isArray(message.content)) return message;
    if (!("code60ImageDelivery" in message)) {
      // Never replay inline images from older session files.
      return message.content.some((block) => block.type === "image")
        ? { ...message, content: historyText(message.content) }
        : message;
    }
    const { code60ImageDelivery: id, ...user } = message;
    if (typeof id !== "string") return { ...user, content: historyText(message.content) };
    const original = this.pending.get(id);
    if (!original) return { ...user, content: historyText(message.content) };
    this.pending.delete(id);
    this.delivered.push(...original.filter((block) => block.type === "image"));
    return { ...user, content: original };
  }

  readonly extension: ExtensionFactory = (pi) => {
    pi.on("message_end", ({ message }) => {
      if (message.role === "assistant" && this.delivered.length) {
        // Even an error can have streamed partial text and reasoning before refusal.
        const safe = scrubEchoes(message, this.delivered);
        if (message.stopReason === "error") {
          safe.errorMessage = this.safeError(message.errorMessage);
          safe.diagnostics = [];
        }
        return { message: safe };
      }
      if (message.role !== "user" || !Array.isArray(message.content)) return;
      if (!message.content.some((block) => block.type === "image")) return;
      const code60ImageDelivery = randomUUID();
      this.pending.set(code60ImageDelivery, message.content);
      return {
        message: { ...message, content: historyText(message.content), code60ImageDelivery },
      };
    });

    pi.on("context_with_system", ({ messages }) => {
      const request = messages.map((message) =>
        message.role === "user" ? this.project(message) : message,
      );
      this.pending.clear();
      this.imageRequest = this.delivered.length > 0;
      return { messages: request };
    });

    // Cache warming would resend the last model request in the background.
    pi.on("cache_warming_decision", () => (this.imageRequest ? { action: "stop" } : undefined));
    pi.on("agent_end", () => {
      this.pending.clear();
      this.delivered.length = 0;
    });
  };
}
