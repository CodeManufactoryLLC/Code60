import type { SessionUpdate } from "@agentclientprotocol/sdk";
import type { PromptImage } from "./types.js";

const OMITTED = "[image omitted]";
const DATA_URL = /data:image\/[\w.+-]+;base64,[A-Za-z0-9+/]*={0,2}/gi;
const URL_START = "data:image/";
const URL_ENCODING = ";base64,";
const MAX_SUBTYPE = 127;

type Chunk = Extract<SessionUpdate, { sessionUpdate: `${string}_chunk` }>;

/** Only retain a suffix that could still become an image data URL header. */
function headerTail(text: string): string {
  const tail = text.slice(-(URL_START.length + MAX_SUBTYPE + URL_ENCODING.length));
  const lower = tail.replace(/[A-Z]/g, (char) => char.toLowerCase());
  for (let i = lower.indexOf("d"); i >= 0; i = lower.indexOf("d", i + 1)) {
    const part = lower.slice(i);
    if (URL_START.startsWith(part)) return tail.slice(i);
    if (!part.startsWith(URL_START)) continue;
    const separator = part.indexOf(";");
    const subtype = part.slice(URL_START.length, separator < 0 ? undefined : separator);
    if (
      subtype &&
      subtype.length <= MAX_SUBTYPE &&
      /^[\w.+-]+$/.test(subtype) &&
      (separator < 0 || URL_ENCODING.startsWith(part.slice(separator)))
    )
      return tail.slice(i);
  }
  return "";
}

/** A matched prefix is already in the submitted image. Store its length, never the reply.
 * KMP fallback keeps overlapping false starts linear even for repetitive base64. */
class Payload {
  private fallback?: Uint32Array;
  readonly data: string;

  constructor(data: string) {
    this.data = data;
  }

  private borders() {
    if (this.fallback) return this.fallback;
    const table = new Uint32Array(this.data.length);
    for (let i = 1, length = 0; i < this.data.length; i++) {
      while (length && this.data[i] !== this.data[length]) length = table[length - 1] ?? 0;
      if (this.data[i] === this.data[length]) length++;
      table[i] = length;
    }
    this.fallback = table;
    return table;
  }

  replace(text: string, matched: number, final: boolean) {
    let safe = "";
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      while (matched && char !== this.data[matched]) {
        const rest = matched === 1 ? 0 : (this.borders()[matched - 1] ?? 0);
        safe += this.data.slice(0, matched - rest);
        matched = rest;
      }
      if (char !== this.data[matched]) continue;
      safe += text.slice(start, i);
      start = i + 1;
      if (++matched === this.data.length) {
        safe += OMITTED;
        matched = 0;
      }
    }
    safe += text.slice(start);
    if (final) safe += this.data.slice(0, matched);
    return { safe, matched };
  }
}

class TextStream {
  private header = "";
  private body: "base64" | "padding" | undefined;
  private readonly matched = new Map<Payload, number>();

  // Keep just the routing fields for a final chunk, never the notification or its metadata.
  route?: {
    sessionUpdate: Chunk["sessionUpdate"];
    messageId?: string | null;
    compactionId?: string;
  };

  private urls(text: string, final: boolean) {
    if (this.body && text) {
      const pattern = this.body === "base64" ? /^[A-Za-z0-9+/]*={0,2}/ : /^=?/;
      const consumed = pattern.exec(text)?.[0] ?? "";
      text = text.slice(consumed.length);
      if (text || this.body === "padding" || consumed.endsWith("==")) this.body = undefined;
      else if (consumed.endsWith("=")) this.body = "padding";
    }
    const value = this.header + text;
    const safe = value.replace(DATA_URL, (url: string, offset: number) => {
      if (offset + url.length === value.length && !url.endsWith("=="))
        this.body = url.endsWith("=") ? "padding" : "base64";
      return OMITTED;
    });
    this.header = final ? "" : headerTail(safe);
    return safe.slice(0, safe.length - this.header.length);
  }

  push(text: string, payloads: Payload[], final = false) {
    let value = this.urls(text, final);
    for (const payload of payloads) {
      const { safe, matched } = payload.replace(value, this.matched.get(payload) ?? 0, final);
      this.matched.set(payload, matched);
      value = safe;
    }
    return value;
  }
}

/** Scoped to one prompt, with independent state for each ACP text channel. */
export class ImageRedactor {
  private readonly payloads: Payload[];
  private readonly streams = new Map<Chunk["sessionUpdate"], TextStream>();

  constructor(images: readonly PromptImage[]) {
    this.payloads = images
      .filter(({ data }) => data)
      .map(({ data }) => new Payload(data))
      .sort((a, b) => b.data.length - a.data.length);
  }

  /** An error can quote a data URL, bare bytes, or a clipped part of the request. */
  text(text: string): string {
    let safe = text.replace(DATA_URL, OMITTED);
    for (const { data } of this.payloads) safe = safe.replaceAll(data, OMITTED);
    // Recognize substantial fragments even across different diagnostic fields.
    return safe.replace(/[A-Za-z0-9+/]{12,}={0,2}/g, (part) =>
      this.payloads.some(({ data }) => data.includes(part)) ? OMITTED : part,
    );
  }

  update(update: SessionUpdate): SessionUpdate {
    if (
      (update.sessionUpdate === "agent_message_chunk" ||
        update.sessionUpdate === "agent_thought_chunk" ||
        update.sessionUpdate === "user_message_chunk" ||
        update.sessionUpdate === "session_message_chunk" ||
        update.sessionUpdate === "compaction_summary_chunk") &&
      update.content.type === "text"
    ) {
      const stream = this.streams.get(update.sessionUpdate) ?? new TextStream();
      stream.route = {
        sessionUpdate: update.sessionUpdate,
        ...(update.sessionUpdate === "compaction_summary_chunk"
          ? { compactionId: update.compactionId }
          : { messageId: update.messageId ?? null }),
      };
      this.streams.set(update.sessionUpdate, stream);
      const text = stream.push(update.content.text, this.payloads);
      update = { ...update, content: { ...update.content, text } };
    }
    return this.scrub(update) as SessionUpdate;
  }

  /** Resolve incomplete matches synchronously, before publishing the end of the turn. */
  finish(): SessionUpdate[] {
    const tails: SessionUpdate[] = [];
    for (const stream of this.streams.values()) {
      const text = stream.push("", this.payloads, true);
      if (text)
        tails.push(
          this.scrub({ ...stream.route, content: { type: "text", text } }) as SessionUpdate,
        );
    }
    this.streams.clear();
    return tails;
  }

  /** Include keys in untrusted tool payloads. Never mutate the request used for permission matching. */
  private scrub(value: unknown): unknown {
    if (typeof value === "string") return this.text(value);
    if (Array.isArray(value)) return value.map((entry) => this.scrub(entry));
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [this.text(key), this.scrub(entry)]),
    );
  }
}
