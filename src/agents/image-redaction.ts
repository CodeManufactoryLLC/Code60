import type { SessionUpdate } from "@agentclientprotocol/sdk";
import type { PromptImage } from "./types.js";

const OMITTED = "[image omitted]";
const DATA_URL = /data:image\/[\w.+-]+;base64,[A-Za-z0-9+/]*={0,2}/gi;
const URL_START = "data:image/";
const URL_ENCODING = ";base64,";
const MAX_SUBTYPE = 127;
// A flush can cut an echo off mid-payload. Treat a substantial prefix as image data, but let a
// short false start (ordinary words that happen to begin like the payload) through as prose.
const MIN_ECHO_PREFIX = 24;

type Chunk = Extract<SessionUpdate, { sessionUpdate: `${string}_chunk` }>;
type TextChunk = Chunk["sessionUpdate"];

const TEXT_CHANNELS: ReadonlySet<string> = new Set<TextChunk>([
  "agent_message_chunk",
  "agent_thought_chunk",
  "user_message_chunk",
  "session_message_chunk",
  "compaction_summary_chunk",
]);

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

/**
 * One submitted image's base64 text. A stream keeps only how much of it has matched so far,
 * never the reply itself. The KMP fallback keeps overlapping false starts linear even for
 * repetitive base64.
 */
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
    if (final && matched)
      safe += matched >= MIN_ECHO_PREFIX ? OMITTED : this.data.slice(0, matched);
    return { safe, matched: final ? 0 : matched };
  }
}

/** One ACP text channel. Holds back only text that could still turn out to be image data. */
class TextStream {
  private header = "";
  private body: "base64" | "padding" | undefined;
  private readonly matched = new Map<Payload, number>();

  // Keep just the routing fields for a flushed tail, never the notification or its metadata.
  route?: {
    sessionUpdate: TextChunk;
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
    if (final) this.body = undefined;
    const value = this.header + text;
    const safe = value.replace(DATA_URL, (url: string, offset: number) => {
      if (!final && offset + url.length === value.length && !url.endsWith("=="))
        this.body = url.endsWith("=") ? "padding" : "base64";
      return OMITTED;
    });
    this.header = final ? "" : headerTail(safe);
    return safe.slice(0, safe.length - this.header.length);
  }

  push(text: string, payloads: readonly Payload[], final = false) {
    let value = this.urls(text, final);
    for (const payload of payloads) {
      const { safe, matched } = payload.replace(value, this.matched.get(payload) ?? 0, final);
      this.matched.set(payload, matched);
      value = safe;
    }
    return value;
  }
}

/**
 * Removes submitted images from what an ACP session reports back. Scoped to the session, not a
 * turn: once an image is sent, the provider holds it in context and can echo it in any later
 * output, including output that arrives after a turn was cancelled or in a later text-only turn.
 * Each ACP text channel keeps its own state, so image data split across chunks is still caught.
 */
export class ImageRedactor {
  private payloads: Payload[] = [];
  private readonly streams = new Map<TextChunk, TextStream>();

  constructor(images: readonly PromptImage[] = []) {
    this.add(images);
  }

  /** Remembers images sent in this session. Longer payloads match first. */
  add(images: readonly PromptImage[]): void {
    const known = new Set(this.payloads.map(({ data }) => data));
    for (const { data } of images) {
      if (!data || known.has(data)) continue;
      known.add(data);
      this.payloads.push(new Payload(data));
    }
    this.payloads.sort((a, b) => b.data.length - a.data.length);
  }

  /** Whole text that is not streamed: a data URL, bare bytes, or a clipped part of an image. */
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
      TEXT_CHANNELS.has(update.sessionUpdate) &&
      "content" in update &&
      !Array.isArray(update.content) &&
      update.content?.type === "text"
    ) {
      const chunk = update as Chunk & { content: { type: "text"; text: string } };
      const stream = this.streams.get(chunk.sessionUpdate) ?? new TextStream();
      stream.route = {
        sessionUpdate: chunk.sessionUpdate,
        ...(chunk.sessionUpdate === "compaction_summary_chunk"
          ? { compactionId: chunk.compactionId }
          : { messageId: chunk.messageId ?? null }),
      };
      this.streams.set(chunk.sessionUpdate, stream);
      const text = stream.push(chunk.content.text, this.payloads);
      return this.scrub({ ...chunk, content: { ...chunk.content, text } }) as SessionUpdate;
    }
    return this.scrub(update) as SessionUpdate;
  }

  /** Releases text held back at a chunk boundary, as updates to publish in order. */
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

  /** Keys too, in untrusted tool payloads. Never mutates the update used for permission matching. */
  private scrub(value: unknown): unknown {
    if (typeof value === "string") return this.text(value);
    if (Array.isArray(value)) return value.map((entry) => this.scrub(entry));
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [this.text(key), this.scrub(entry)]),
    );
  }
}
