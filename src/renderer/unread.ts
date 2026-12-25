import type { OrchestrationChat } from "../bridge/index.js";
import { conversationId } from "./chats.js";

/**
 * The unread dot on a chat history row (spec unread-agent-dot). A chat earns the dot when its
 * agent finishes a reply, starts waiting for the person (a permission request or an option card)
 * or fails, while that chat is not open in a focused, visible window. Opening the chat clears it.
 * Automatic updates alone (worker results, schedule check-ins, messages from other agents) are
 * prompts, not replies, so they earn nothing unless the agent answers them.
 *
 * What the person last saw of each chat is kept in this browser's local storage, beside the other
 * sidebar settings, so a dot stays until the chat is opened, across quit and restart.
 */

/** What in a chat can need the person: each part only grows until turn numbers start again. */
export interface Attention {
  /** Changes when turn numbers start again: a new Relay generation, or an Undo. */
  epoch: string;
  /** The last turn that ended with a reply. */
  reply: number;
  /** The last turn that failed or timed out. */
  failed: number;
  /** Requests waiting for the person now: permission requests and option cards. */
  waits: readonly string[];
}

/** What the person last saw of one chat, and whether it has something since. */
export interface SeenRecord {
  /** The attention epoch the marks below belong to. */
  e: string;
  /** Reply and failed turns, and waits, already seen or already counted. */
  r: number;
  f: number;
  w: string[];
  /** The chat has something the person has not seen: the dot shows. */
  u: boolean;
  /** When this record last changed, so the oldest go first when the store is full. */
  t: number;
}

/** Where the records are kept. One key holds them all; it stores ids and turn numbers only. */
export const unreadStorageKey = "code60.chatUnread";
/** Records kept at most, beyond those of listed chats; the least recently changed go first. */
export const unreadRecordLimit = 500;
/**
 * How long the record of a chat that is no longer listed is kept. Not at once: right after a
 * restart, or while another database is connected, a chat can be missing from the list and still
 * have a dot to show when it comes back.
 */
export const unreadUnlistedLimitMs = 30 * 24 * 60 * 60 * 1000;

/**
 * Only chat rows show the dot: Relay and project chats. Custom Assistants, campaign chats and
 * workers do not (REQ-001).
 */
export function showsUnread(chat: OrchestrationChat): boolean {
  return !chat.customAgentId && !chat.campaign && conversationId(chat) !== undefined;
}

/**
 * The key a chat's record is kept under. Relay's row id follows its current run, which changes
 * between generations, so Relay is kept under its conversation.
 */
export function unreadKey(chat: OrchestrationChat): string | undefined {
  if (chat.kind === "relay" && chat.conversationId) return `relay:${chat.conversationId}`;
  return conversationId(chat);
}

export function chatAttention(chat: OrchestrationChat): Attention {
  const waits = [
    ...(chat.run?.pending ?? []).map((request) => `permission:${request.id}`),
    ...(chat.optionCards ?? []).map((card) => `options:${card.id}`),
  ];
  return {
    epoch: `${chat.generation ?? 0}:${chat.rewindRevision ?? 0}`,
    reply: chat.replies?.finishedTurn ?? 0,
    failed: chat.replies?.failedTurn ?? 0,
    waits,
  };
}

const quiet = (attention: Attention) =>
  attention.reply === 0 && attention.failed === 0 && attention.waits.length === 0;

/** True when the chat has something the record has not counted yet. */
function hasNew(attention: Attention, record: SeenRecord): boolean {
  return (
    attention.reply > record.r ||
    attention.failed > record.f ||
    attention.waits.some((wait) => !record.w.includes(wait))
  );
}

/**
 * The record after the chat's latest attention. `seen` says the chat is open in a focused,
 * visible window. Returns the same record when nothing changed, and undefined when there is
 * nothing to keep yet.
 *
 * A chat with no record:
 * - on the first launch with this feature (`baseline`), starts as seen, so not every chat lights;
 * - restored after a restart, starts as seen: it may not have read its saved history yet, so it
 *   gets no record while it shows nothing, and what it then shows was there before;
 * - started while the backend ran, starts unread when it already has a finished reply, a wait or
 *   a failure: the person has not seen any of it.
 */
export function nextRecord(
  record: SeenRecord | undefined,
  attention: Attention,
  options: { seen: boolean; restored: boolean; now: number; baseline?: boolean },
): SeenRecord | undefined {
  // A chat whose saved history is still loading reports less than it had, so within one epoch
  // the marks never go down.
  const kept = record?.e === attention.epoch ? record : undefined;
  const marks = (unread: boolean): SeenRecord => ({
    e: attention.epoch,
    r: Math.max(kept?.r ?? 0, attention.reply),
    f: Math.max(kept?.f ?? 0, attention.failed),
    w: [...attention.waits],
    u: unread,
    t: options.now,
  });
  if (options.seen) {
    if (kept && !kept.u && !hasNew(attention, kept) && sameWaits(kept, attention)) return kept;
    return marks(false);
  }
  if (!record) {
    if (options.baseline) return marks(false);
    if (options.restored) return quiet(attention) ? undefined : marks(false);
    return marks(!quiet(attention));
  }
  // Turn numbers started again: count from what the chat has now, keeping a dot it had.
  if (!kept) return marks(record.u);
  if (!hasNew(attention, kept)) return kept;
  return marks(true);
}

function sameWaits(record: SeenRecord, attention: Attention) {
  return (
    record.w.length === attention.waits.length &&
    record.w.every((wait, index) => wait === attention.waits[index])
  );
}

function isRecord(value: unknown): value is SeenRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  const turn = (entry: unknown) => Number.isSafeInteger(entry) && (entry as number) >= 0;
  return (
    typeof record.e === "string" &&
    turn(record.r) &&
    turn(record.f) &&
    Array.isArray(record.w) &&
    record.w.every((wait) => typeof wait === "string") &&
    typeof record.u === "boolean" &&
    typeof record.t === "number"
  );
}

/** Saved records, skipping any that are not well formed. */
export function parseUnreadRecords(raw: string | null): Map<string, SeenRecord> {
  const records = new Map<string, SeenRecord>();
  try {
    const value: unknown = JSON.parse(raw ?? "null");
    if (!value || typeof value !== "object" || Array.isArray(value)) return records;
    for (const [key, record] of Object.entries(value))
      if (isRecord(record)) records.set(key, record);
  } catch {
    // Unreadable records are dropped; every chat then starts as seen.
  }
  return records;
}

type UnreadStorage = Pick<Storage, "getItem" | "setItem">;

/** One chat as the store tracks it. */
export interface TrackedChat {
  key: string;
  attention: Attention;
  restored: boolean;
  /** Archived: out of the history, so whatever it has counts as seen. */
  archived: boolean;
}

/** The chats to track, from a snapshot's chat list. */
export function trackedChats(chats: readonly OrchestrationChat[]): TrackedChat[] {
  const result: TrackedChat[] = [];
  for (const chat of chats) {
    const key = unreadKey(chat);
    if (!key || !showsUnread(chat)) continue;
    result.push({
      key,
      attention: chatAttention(chat),
      restored: chat.restored === true,
      archived: chat.archived === true,
    });
  }
  return result;
}

/**
 * Holds every chat's record and tells the history when a dot changes. The history reads `version`
 * through `useSyncExternalStore`, so it renders again only when a dot appears or clears.
 */
export class UnreadStore {
  private records: Map<string, SeenRecord> | undefined;
  /** Nothing was saved yet: the first chats this store sees start as seen. */
  private baseline = false;
  private readonly listeners = new Set<() => void>();
  private revision = 0;

  constructor(
    private readonly storage: () => UnreadStorage | undefined,
    private readonly now: () => number = Date.now,
  ) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** Changes whenever a dot appears or clears. */
  readonly version = () => this.revision;

  /** Whether a chat shows the dot. */
  unread(key: string): boolean {
    return this.load().get(key)?.u === true;
  }

  /**
   * Brings every record up to date with the chats' attention. `open` is the key of the chat open
   * in this window, and `attentive` whether the window is focused and visible; together they say
   * which chat is being seen. Saves, and tells the history, only when a record changed.
   */
  track(chats: readonly TrackedChat[], open: string | undefined, attentive: boolean): void {
    const records = this.load();
    const now = this.now();
    let changed = false;
    let dots = false;
    const baseline = this.baseline;
    if (chats.length > 0) this.baseline = false;
    for (const chat of chats) {
      const record = records.get(chat.key);
      // An archived chat is out of the history: archiving it dismisses its dot, and what it gets
      // while archived counts as seen, so no old dot comes back when it is restored.
      const next = nextRecord(record, chat.attention, {
        seen: chat.archived || (attentive && chat.key === open),
        restored: chat.restored,
        now,
        baseline,
      });
      if (!next || next === record) continue;
      if (next.u !== (record?.u ?? false)) dots = true;
      records.set(chat.key, next);
      changed = true;
    }
    // Records of chats no longer listed go once they are old.
    const listed = new Set(chats.map((chat) => chat.key));
    for (const [key, record] of records)
      if (!listed.has(key) && now - record.t > unreadUnlistedLimitMs) {
        records.delete(key);
        changed = true;
        if (record.u) dots = true;
      }
    if (!changed) return;
    this.save(records, listed);
    if (dots) {
      this.revision++;
      for (const listener of this.listeners) listener();
    }
  }

  private load(): Map<string, SeenRecord> {
    if (!this.records) {
      let raw: string | null = null;
      try {
        raw = this.storage()?.getItem(unreadStorageKey) ?? null;
      } catch {
        // Without storage the dots last only as long as this page.
      }
      this.records = parseUnreadRecords(raw);
      this.baseline = raw === null;
    }
    return this.records;
  }

  /** Saves the records, dropping the oldest of chats no longer listed while over the limit. */
  private save(records: Map<string, SeenRecord>, listed: ReadonlySet<string>) {
    if (records.size > unreadRecordLimit) {
      const gone = [...records]
        .filter(([key]) => !listed.has(key))
        .sort(([, a], [, b]) => a.t - b.t);
      for (const [key] of gone.slice(0, records.size - unreadRecordLimit)) records.delete(key);
    }
    try {
      this.storage()?.setItem(unreadStorageKey, JSON.stringify(Object.fromEntries(records)));
    } catch {
      // The dots still apply for this page when browser storage is unavailable or full.
    }
  }
}

/** The window's store, kept in this browser's local storage. */
export const unreadStore = new UnreadStore(() =>
  typeof localStorage === "undefined" ? undefined : localStorage,
);

/** Whether the window is focused and visible: a chat open in it is being seen (REQ-007). */
export function windowAttentive(page: Pick<Document, "visibilityState" | "hasFocus">): boolean {
  return page.visibilityState === "visible" && page.hasFocus();
}

/** Calls `listener` whenever the window gains or loses focus or is hidden or shown. */
export function watchWindowAttention(
  view: Pick<Window, "addEventListener" | "removeEventListener">,
  page: Pick<Document, "addEventListener" | "removeEventListener">,
  listener: () => void,
): () => void {
  view.addEventListener("focus", listener);
  view.addEventListener("blur", listener);
  page.addEventListener("visibilitychange", listener);
  return () => {
    view.removeEventListener("focus", listener);
    view.removeEventListener("blur", listener);
    page.removeEventListener("visibilitychange", listener);
  };
}
