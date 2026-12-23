import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ChatFile, ChatImage, ChatReference, OrchestrationChat } from "../bridge/index.js";
import {
  chatFileSchema,
  chatImageSchema,
  chatReferenceSchema,
  imagesFit,
  MAX_CHAT_ATTACHMENTS,
} from "../bridge/index.js";
import { ScopeLifetime } from "./scope-lifetime.js";

export { MAX_CHAT_ATTACHMENTS };

/**
 * Longest saved attachment list that save and reload both accept. JSON escaping can grow text
 * up to six times (a control character becomes `\u001b`), so each entry gets room for its
 * largest fields escaped: a reference's 8,192-character label and file key, or a file's 8,000
 * characters of text and 255-character name.
 */
export const MAX_SAVED_ATTACHMENTS_LENGTH = MAX_CHAT_ATTACHMENTS * 128 * 1024;

/** Saved code references and attached files share one draft list and one limit. */
export type ChatAttachment =
  | { kind?: "reference"; reference: ChatReference; label: string }
  | ({ kind: "file" } & ChatFile)
  | ({ kind: "image" } & ChatImage);

export function attachmentLabel(attachment: ChatAttachment): string {
  return "name" in attachment ? attachment.name : attachment.label;
}
export function attachmentKey(attachment: ChatAttachment): string {
  if (attachment.kind === "image") return attachment.data;
  return attachment.kind === "file"
    ? JSON.stringify(["file", attachment.name, attachment.text])
    : JSON.stringify(attachment.reference);
}
export function imageOf({ kind: _, ...image }: ChatAttachment & { kind: "image" }): ChatImage {
  return image;
}
function savedAttachment(value: unknown): ChatAttachment {
  if (!value || typeof value !== "object") throw new Error("Invalid saved attachment");
  if ("kind" in value && value.kind === "image") {
    const { kind: _, ...image } = value;
    return { kind: "image", ...chatImageSchema.parse(image) };
  }
  if ("kind" in value && value.kind === "file") {
    const { kind: _, ...file } = value as Record<string, unknown>;
    return { kind: "file", ...chatFileSchema.parse(file) };
  }
  if (
    ("kind" in value && value.kind !== "reference") ||
    !("reference" in value) ||
    !("label" in value) ||
    typeof value.label !== "string" ||
    value.label.length > 8192
  )
    throw new Error("Invalid saved reference");
  return { reference: chatReferenceSchema.parse(value.reference), label: value.label };
}
export type AttachResult =
  | { ok: true; duplicate?: boolean }
  | { ok: false; reason: "not-open" | "limit-reached" | "too-large"; limit?: number };
const drafts = new Map<string, ChatDraft>();
export function chatDraftKey(chat: OrchestrationChat | undefined): string {
  if (chat?.kind === "relay")
    return chat.customAgentId
      ? `code60.orchestrationDraft:custom:${chat.customAgentId}`
      : "code60.orchestrationDraft:relay";
  const id = chat?.conversationId ?? chat?.run?.id;
  return id ? `code60.orchestrationDraft:${id}` : "";
}
export function attachToChat(key: string, attachment: ChatAttachment): AttachResult {
  return drafts.get(key)?.attach(attachment) ?? { ok: false, reason: "not-open" };
}
export function prefillChatDraft(key: string, text: string): boolean {
  if (!key) return false;
  const existing = drafts.get(key);
  if (existing) {
    existing.edit(text);
    return true;
  }
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.setItem(key, text);
      return true;
    }
  } catch {
    return false;
  }
  return false;
}
type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
function readAttachments(values: unknown): ChatAttachment[] {
  if (!Array.isArray(values) || values.length > MAX_CHAT_ATTACHMENTS)
    throw new Error("Invalid saved references");
  const attachments = values.map(savedAttachment);
  if (!imagesFit(attachments.filter((item) => item.kind === "image")))
    throw new Error("Saved images exceed their limit");
  return attachments;
}

interface DraftSnapshot {
  unsent?: readonly ImageDraft[];
  /** Files are still being read for this draft, in whichever view they were added. */
  reading?: boolean;
  /** Read files that were not attached because their message was sent first. */
  notices?: readonly string[];
  text: string;
  storageError: string;
  attachments: readonly ChatAttachment[];
}
interface ImageDraft {
  text: string;
  attachments: readonly ChatAttachment[];
  revision: number;
}
interface SentDraft extends ImageDraft {
  current: () => boolean;
  /** Reads begun at or before this sequence number were not part of this message. */
  reads: number;
}
interface PendingRead {
  sequence: number;
  /** The message these files were meant for was sent before they were read. */
  orphaned: boolean;
}
/** One read of picked or pasted files, from whichever view started it. */
export interface DraftRead {
  /** False once the draft closed, or once the message it was for was sent without it. */
  current(): boolean;
  /** The message was sent without these files, so they must not join the next one. */
  orphaned(): boolean;
  finish(): void;
}

/** Only draft mechanics are shared. Sending/recovery stays in each chat controller. */
export class ChatDraft extends ScopeLifetime {
  private state: DraftSnapshot = { text: "", storageError: "", attachments: [] };
  private revision = 0;
  private pending = new Set<ImageDraft>();
  private reads = new Set<PendingRead>();
  private readSequence = 0;
  private listeners = new Set<() => void>();
  constructor(
    private key: string,
    private storage?: DraftStorage,
  ) {
    super(key);
    try {
      this.state = { ...this.state, text: key ? (storage?.getItem(key) ?? "") : "" };
      const saved = key ? storage?.getItem(`${key}:references`) : null;
      if (saved) {
        if (saved.length > MAX_SAVED_ATTACHMENTS_LENGTH)
          throw new Error("Saved references exceed their limit");
        this.state = { ...this.state, attachments: readAttachments(JSON.parse(saved)) };
      }
      // The outcome of a send interrupted by reload is unknown. Only offer manual recovery.
      const backup = key ? storage?.getItem(`${key}:imageSends`) : null;
      if (backup) {
        const items: unknown = JSON.parse(backup);
        if (!Array.isArray(items)) throw new Error("Invalid saved drafts");
        const unsent = items.map(({ text, attachments }) => {
          if (
            typeof text !== "string" ||
            JSON.stringify(attachments).length > MAX_SAVED_ATTACHMENTS_LENGTH
          )
            throw new Error("Invalid saved draft");
          return { revision: ++this.revision, text, attachments: readAttachments(attachments) };
        });
        this.state = { ...this.state, unsent };
      }
    } catch {
      this.warn();
    }
  }
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish(state: DraftSnapshot) {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
  private warn() {
    this.publish({
      ...this.state,
      storageError: "Draft could not be saved for reload. Keep this chat open or copy your draft.",
    });
  }
  private persist() {
    try {
      if (!this.key) return;
      this.storage?.setItem(this.key, this.state.text);
      const saved = this.state.attachments.length ? JSON.stringify(this.state.attachments) : "";
      // A list that reload would refuse is not saved, so the warning shows now, not after reload.
      if (saved.length > MAX_SAVED_ATTACHMENTS_LENGTH) {
        this.storage?.removeItem(`${this.key}:references`);
        this.warn();
      } else if (saved) this.storage?.setItem(`${this.key}:references`, saved);
      else this.storage?.removeItem(`${this.key}:references`);
    } catch {
      this.warn();
    }
  }
  edit = (text: string) => {
    if (!this.capture()()) return;
    this.revision++;
    this.publish({ ...this.state, text, storageError: "" });
    this.persist();
  };
  sent = (): SentDraft => ({
    text: this.state.text,
    attachments: this.state.attachments,
    revision: this.revision,
    current: this.capture(),
    reads: this.readSequence,
  });
  /**
   * The draft is shared by every view of a chat, so a read begun in one view (a screenshot
   * pasted in Ask) is tracked here: other views wait for it before sending, and if its message
   * is sent anyway, the files never join the next draft.
   */
  beginRead = (): DraftRead => {
    const read: PendingRead = { sequence: ++this.readSequence, orphaned: false };
    const current = this.capture();
    this.reads.add(read);
    this.publish({ ...this.state, reading: true });
    return {
      current: () => current() && !read.orphaned,
      orphaned: () => current() && read.orphaned,
      finish: () => {
        if (!this.reads.delete(read)) return;
        this.publish({ ...this.state, reading: this.reads.size > 0 });
      },
    };
  };
  /** A message left the draft: reads that began before it can no longer join it. */
  private consumed(sent: SentDraft) {
    for (const read of this.reads) if (read.sequence <= sent.reads) read.orphaned = true;
  }
  notify = (notices: readonly string[]) => {
    if (!this.capture()() || !notices.length) return;
    this.publish({
      ...this.state,
      notices: [...new Set([...(this.state.notices ?? []), ...notices])],
    });
  };
  dismissNotices = () => {
    if (this.state.notices?.length) this.publish({ ...this.state, notices: [] });
  };
  clear = (sent: SentDraft) => {
    if (!sent.current() || this.revision !== sent.revision || this.state.text !== sent.text) return;
    this.consumed(sent);
    this.publish({ ...this.state, text: "", storageError: "", attachments: [] });
    try {
      if (this.key && this.storage?.getItem(this.key) === sent.text)
        this.storage.removeItem(this.key);
      if (
        this.key &&
        this.storage?.getItem(`${this.key}:references`) === JSON.stringify(sent.attachments)
      )
        this.storage.removeItem(`${this.key}:references`);
    } catch {
      this.warn();
    }
  };
  private saveImageDrafts() {
    if (!this.key || !this.storage) return;
    try {
      const drafts = [...this.pending, ...(this.state.unsent ?? [])];
      const key = `${this.key}:imageSends`;
      if (drafts.length)
        this.storage.setItem(
          key,
          JSON.stringify(drafts.map(({ text, attachments }) => ({ text, attachments }))),
        );
      else this.storage.removeItem(key);
    } catch {
      this.warn();
    }
  }
  /** Give the next message its own draft before awaiting an image receipt. */
  submitImages = (sent: SentDraft) => {
    this.pending.add(sent);
    this.consumed(sent);
    this.clear(sent);
    const revision = ++this.revision;
    this.saveImageDrafts();
    /** `unknown`: the reply was lost, so it may have been delivered. Only offer manual recovery. */
    return (accepted: boolean | "unknown") => {
      if (!sent.current() || !this.pending.delete(sent)) return;
      if (accepted === "unknown") {
        this.publish({ ...this.state, unsent: [...(this.state.unsent ?? []), sent] });
      } else if (!accepted) {
        if (this.revision === revision) {
          this.replaceDraft(sent);
        } else {
          // Never silently attach a refused screenshot to a newer message.
          this.publish({ ...this.state, unsent: [...(this.state.unsent ?? []), sent] });
        }
      }
      this.saveImageDrafts();
    };
  };
  private replaceDraft({ text, attachments }: ImageDraft) {
    this.revision++;
    this.publish({ ...this.state, text, attachments });
    this.persist();
  }
  recoverImages = (sent: ImageDraft, discard = false) => {
    if (!this.capture()() || !this.state.unsent?.includes(sent)) return;
    if (!discard && (this.state.text || this.state.attachments.length)) return;
    this.publish({ ...this.state, unsent: this.state.unsent.filter((item) => item !== sent) });
    if (!discard) this.replaceDraft(sent);
    this.saveImageDrafts();
  };
  attach = (attachment: ChatAttachment): AttachResult => {
    if (!this.capture()()) return { ok: false, reason: "not-open" };
    const key = attachmentKey(attachment);
    if (this.state.attachments.some((item) => attachmentKey(item) === key))
      return { ok: true, duplicate: true };
    if (this.state.attachments.length >= MAX_CHAT_ATTACHMENTS)
      return { ok: false, reason: "limit-reached", limit: MAX_CHAT_ATTACHMENTS };
    const attachments = [...this.state.attachments, attachment];
    const images = attachments.filter((item) => item.kind === "image");
    if (
      images.length &&
      (!imagesFit(images) || JSON.stringify(attachments).length > MAX_SAVED_ATTACHMENTS_LENGTH)
    )
      return { ok: false, reason: "too-large" };
    this.revision++;
    this.publish({ ...this.state, attachments });
    this.persist();
    return { ok: true };
  };
  remove = (index: number) => {
    if (!this.capture()()) return;
    this.revision++;
    this.publish({
      ...this.state,
      attachments: this.state.attachments.filter((_, at) => at !== index),
    });
    this.persist();
  };
  /** Free attachment slots, so a multi-file pick can refuse only what does not fit. */
  room = () => Math.max(0, MAX_CHAT_ATTACHMENTS - this.state.attachments.length);
  restore = (
    sent: SentDraft,
    text: string,
    references: readonly ChatReference[] = [],
    files: readonly ChatFile[] = [],
    images: readonly ChatImage[] = [],
  ): boolean => {
    if (!sent.current() || sent.revision !== this.revision) return false;
    this.edit(text);
    this.publish({
      ...this.state,
      attachments: [
        ...references.map((reference) => ({
          reference,
          label: `Saved code${reference.side ? ` (${reference.side})` : ""}${reference.start ? `, lines ${reference.start}-${reference.end}` : ""}`,
        })),
        ...images.map((image) => ({ kind: "image" as const, ...image })),
        ...files.map((file) => ({ kind: "file" as const, name: file.name, text: file.text })),
      ],
    });
    this.persist();
    return true;
  };
}
const sharedDrafts = new Map<string, { draft: ChatDraft; refs: number }>();
const aliasRefCounts = new Map<string, number>();

/**
 * Returns the draft another mounted view already shares for this key, or a new one. Render
 * only looks; the effect in `useChatDraft` registers it, so a discarded render leaves nothing.
 */
function peekSharedDraft(key: string): ChatDraft {
  if (key && typeof window !== "undefined") {
    const existing = sharedDrafts.get(key);
    if (existing) return existing.draft;
  }
  let storage: Storage | undefined;
  try {
    storage = typeof sessionStorage === "undefined" ? undefined : sessionStorage;
  } catch {}
  return new ChatDraft(key, storage);
}

/**
 * Holds a chat's draft open beside a view that may be paused, so text prefilled or a
 * reference attached from elsewhere still reaches it, and the same draft is there on return.
 */
export function ChatDraftHold(props: {
  draftKey: string;
  runId?: string | undefined;
  conversationId?: string | undefined;
}) {
  useChatDraft(props.draftKey, props.runId, props.conversationId);
  return null;
}

export function useChatDraft(key: string, runId?: string, conversationId?: string) {
  const candidate = useMemo(() => peekSharedDraft(key), [key]);
  // Set when another view registered this key's draft between our render and our effect.
  // A new candidate (the key changed) drops the adoption, so a released draft is never reused.
  const [adopted, setAdopted] = useState<{ candidate: ChatDraft; draft: ChatDraft }>();
  const store = adopted?.candidate === candidate ? adopted.draft : candidate;
  useEffect(() => {
    if (key) {
      const entry = sharedDrafts.get(key);
      if (entry && entry.draft !== store) {
        setAdopted({ candidate, draft: entry.draft });
        return;
      }
      if (entry) entry.refs++;
      else sharedDrafts.set(key, { draft: store, refs: 1 });
      store.activate();
      drafts.set(key, store);
      return () => {
        const current = sharedDrafts.get(key);
        if (current && current.draft === store) {
          current.refs = Math.max(0, current.refs - 1);
          if (current.refs === 0) {
            sharedDrafts.delete(key);
            if (drafts.get(key) === store) drafts.delete(key);
            store.dispose();
          }
        } else {
          if (drafts.get(key) === store) drafts.delete(key);
          store.dispose();
        }
      };
    }
    store.activate();
    return () => {
      store.dispose();
    };
  }, [candidate, store, key]);
  useEffect(() => {
    if (!runId) return;
    const alias = `code60.orchestrationDraft:${runId}`;
    if (alias === key) return;
    drafts.set(alias, store);
    aliasRefCounts.set(alias, (aliasRefCounts.get(alias) ?? 0) + 1);
    return () => {
      const next = Math.max(0, (aliasRefCounts.get(alias) ?? 1) - 1);
      if (next === 0) {
        aliasRefCounts.delete(alias);
        if (drafts.get(alias) === store) drafts.delete(alias);
      } else {
        aliasRefCounts.set(alias, next);
      }
    };
  }, [key, runId, store]);
  useEffect(() => {
    if (!conversationId) return;
    const alias = `code60.orchestrationDraft:${conversationId}`;
    if (alias === key) return;
    drafts.set(alias, store);
    aliasRefCounts.set(alias, (aliasRefCounts.get(alias) ?? 0) + 1);
    return () => {
      const next = Math.max(0, (aliasRefCounts.get(alias) ?? 1) - 1);
      if (next === 0) {
        aliasRefCounts.delete(alias);
        if (drafts.get(alias) === store) drafts.delete(alias);
      } else {
        aliasRefCounts.set(alias, next);
      }
    };
  }, [conversationId, key, store]);
  const state = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  return {
    draft: state.text,
    storageError: state.storageError,
    attachments: state.attachments,
    attach: store.attach,
    room: store.room,
    remove: store.remove,
    restore: store.restore,
    edit: store.edit,
    sent: store.sent,
    clear: store.clear,
    submitImages: store.submitImages,
    unsent: state.unsent,
    recoverImages: store.recoverImages,
    reading: !!state.reading,
    beginRead: store.beginRead,
    notices: state.notices ?? [],
    notify: store.notify,
    dismissNotices: store.dismissNotices,
  };
}
