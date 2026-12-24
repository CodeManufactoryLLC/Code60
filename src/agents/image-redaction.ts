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

// Clipped fragments are found through windows of WINDOW characters taken every STRIDE
// characters of each payload. Any fragment of at least WINDOW + STRIDE - 1 characters holds one
// whole window, so it is found; shorter runs are found only when they happen to hold one.
const WINDOW = 32;
const STRIDE = 16;
// Payloads indexed for fragments; later ones are still matched whole and while streaming.
const SOURCES = 4096;
const FRAGMENT = new RegExp(`[A-Za-z0-9+/=]{${WINDOW},}`, "g");
// A polynomial hash over 32-bit wrapping arithmetic: no division on the hot path. Hits are
// confirmed by an exact comparison, so a hash collision never redacts ordinary text.
const BASE = 0x01000193;
let POW = 1;
for (let i = 1; i < WINDOW; i++) POW = Math.imul(POW, BASE);

/** Hash of `text.slice(start, start + WINDOW)`. */
function hashAt(text: string, start: number): number {
  let hash = 0;
  for (let i = start; i < start + WINDOW; i++)
    hash = (Math.imul(hash, BASE) + text.charCodeAt(i)) | 0;
  return hash;
}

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
  // Every payload ever added, in a stable order the index refers to.
  private readonly sources: string[] = [];
  // Window hash to where it was taken, encoded as `offset * SOURCES + source`. The rare windows
  // sharing a hash go to `collisions`, so every window stays findable.
  private readonly index = new Map<number, number>();
  private readonly collisions = new Map<number, number[]>();
  private readonly streams = new Map<TextChunk, TextStream>();

  constructor(images: readonly PromptImage[] = []) {
    this.add(images);
  }

  /**
   * Whether `data` is exactly an image sent in this session. An image block the agent shows is
   * checked whole with this, never by fragment: unrelated images share fragments, so scrubbing
   * them would corrupt the agent's own pictures.
   */
  sent(data: string): boolean {
    return this.sources.includes(data);
  }

  /** Remembers images sent in this session. Longer payloads match first. */
  add(images: readonly PromptImage[]): void {
    const known = new Set(this.payloads.map(({ data }) => data));
    for (const { data } of images) {
      if (!data || known.has(data)) continue;
      known.add(data);
      this.payloads.push(new Payload(data));
      const source = this.sources.push(data) - 1;
      if (source >= SOURCES) continue; // matched whole and streamed, not as fragments
      for (let start = 0; start + WINDOW <= data.length; start += STRIDE) {
        const key = hashAt(data, start);
        const place = start * SOURCES + source;
        const first = this.index.get(key);
        if (first === undefined) this.index.set(key, place);
        else {
          // Repetitive images repeat windows. Keep one place per distinct window.
          const others = this.collisions.get(key) ?? [];
          const window = data.slice(start, start + WINDOW);
          if ([first, ...others].some((known) => this.windowAt(known) === window)) continue;
          others.push(place);
          this.collisions.set(key, others);
        }
      }
    }
    this.payloads.sort((a, b) => b.data.length - a.data.length);
  }

  /** Whole text that is not streamed: a data URL, bare bytes, or a clipped part of an image. */
  text(text: string): string {
    let safe = text.replace(DATA_URL, OMITTED);
    for (const { data } of this.payloads)
      if (safe.length >= data.length) safe = safe.replaceAll(data, OMITTED);
    // Recognize substantial fragments even across different diagnostic fields. Linear in the
    // text: one rolling pass per base64 run, and an exact check only on a hash hit.
    return safe.replace(FRAGMENT, (part) => (this.holdsFragment(part) ? OMITTED : part));
  }

  /** Whether `part` holds one of the payload windows, in one rolling pass. */
  private holdsFragment(part: string): boolean {
    if (this.index.size === 0) return false;
    let hash = hashAt(part, 0);
    for (let start = 0; ; start++) {
      if (this.index.has(hash) && this.confirm(part, start, hash)) return true;
      const next = start + WINDOW;
      if (next >= part.length) return false;
      hash =
        (Math.imul(hash - Math.imul(part.charCodeAt(start), POW), BASE) + part.charCodeAt(next)) |
        0;
    }
  }

  private windowAt(place: number): string {
    const offset = Math.floor(place / SOURCES);
    return (this.sources[place % SOURCES] as string).slice(offset, offset + WINDOW);
  }

  private confirm(part: string, start: number, hash: number): boolean {
    const window = part.slice(start, start + WINDOW);
    const places = [this.index.get(hash) as number, ...(this.collisions.get(hash) ?? [])];
    return places.some((place) => {
      const data = this.sources[place % SOURCES] as string;
      return data.startsWith(window, Math.floor(place / SOURCES));
    });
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
