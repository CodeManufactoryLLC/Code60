import { useEffect, useMemo, useSyncExternalStore } from "react";
import type {
  ChatFile,
  ChatImage,
  ChatReference,
  ChatUndoResult,
  OrchestrationChat,
  QueuedMessage,
} from "../bridge/index.js";
import {
  chatFileSchema,
  chatImageSchema,
  chatReferenceSchema,
  imagesFit,
  MAX_CHAT_ATTACHMENTS,
} from "../bridge/index.js";
import { type PickedFile, readChatFiles } from "./chat-files.js";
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

interface DraftContents {
  text: string;
  attachments: readonly ChatAttachment[];
}
interface DraftSnapshot extends DraftContents {
  reading?: boolean;
  fileNotices?: readonly string[];
  unsent?: readonly RecoverableDraft[];
  storageError: string;
}
type RecoverableDraft = DraftContents & ({ revision: number } | { transferId: string });
interface SentDraft extends DraftContents {
  revision: number;
  current: () => boolean;
}

/** Only draft mechanics are shared. Sending/recovery stays in each chat controller. */
export class ChatDraft extends ScopeLifetime {
  private state: DraftSnapshot = { text: "", storageError: "", attachments: [] };
  private revision = 0;
  private pending = new Set<SentDraft>();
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
  });
  clear = (sent: SentDraft) => {
    if (!sent.current() || this.revision !== sent.revision || this.state.text !== sent.text) return;
    this.publish({ ...this.state, text: "", storageError: "", attachments: [], fileNotices: [] });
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
  private saveRecoverableDrafts() {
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
  /** The paste belongs to this draft, even if the Ask drawer closes during decoding. */
  reading = () => !!this.state.reading;
  readFiles = async (files: readonly PickedFile[]) => {
    const sent = this.sent();
    if (!sent.current() || this.reading()) return;
    this.publish({ ...this.state, reading: true, fileNotices: [] });
    const notices: string[] = [];
    try {
      const { added, refused } = await readChatFiles(files, this.room());
      if (!sent.current()) return;
      notices.push(...refused.map((item) => item.message));
      const attachments = added.map(
        (file): ChatAttachment =>
          "data" in file ? { kind: "image", ...file } : { kind: "file", ...file },
      );
      if (sent.revision !== this.revision && attachments.length) {
        this.keepDraft({ text: sent.text, attachments, transferId: `read-${sent.revision}` });
        this.saveRecoverableDrafts();
        return;
      }
      for (const file of attachments) {
        const result = this.attach(file);
        const name = attachmentLabel(file);
        if (!result.ok && result.reason === "too-large")
          notices.push(
            `Could not attach ${name}. Keep images within 672 KiB combined or remove another attachment.`,
          );
        if (result.ok && result.duplicate && file.kind === "image")
          notices.push(`${name} is already attached.`);
        if (!result.ok && result.reason === "limit-reached")
          notices.push(`Attachment limit reached (${result.limit} max). ${name} was not attached.`);
      }
    } finally {
      if (sent.current())
        this.publish({ ...this.state, reading: false, fileNotices: [...new Set(notices)] });
    }
  };
  /** Give the next message its own draft before awaiting an image receipt. */
  submitImages = (sent: SentDraft) => {
    this.pending.add(sent);
    this.clear(sent);
    const revision = ++this.revision;
    this.saveRecoverableDrafts();
    return (accepted: boolean | "unknown") => {
      if (!sent.current() || !this.pending.delete(sent)) return;
      if (accepted !== true) {
        if (accepted === false && this.revision === revision) {
          this.replaceDraft(sent);
        } else {
          // Never silently attach a refused screenshot to a newer message.
          this.keepDraft(sent);
        }
      }
      this.saveRecoverableDrafts();
    };
  };
  private keepDraft(draft: RecoverableDraft) {
    this.publish({ ...this.state, unsent: [...(this.state.unsent ?? []), draft] });
  }
  private replaceDraft({ text, attachments }: DraftContents) {
    this.revision++;
    this.publish({ ...this.state, text, attachments, storageError: "" });
    this.persist();
  }
  recoverImages = (sent: RecoverableDraft, discard = false) => {
    if (!this.capture()() || !this.state.unsent?.includes(sent)) return;
    if (!discard && (this.state.text || this.state.attachments.length)) return;
    this.publish({ ...this.state, unsent: this.state.unsent.filter((item) => item !== sent) });
    if (!discard) this.replaceDraft(sent);
    this.saveRecoverableDrafts();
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
  /** Edit and Undo have already removed the original. Never merge it into newer edits. */
  transfer = (sent: SentDraft, message: ChatUndoResult | QueuedMessage) => {
    const { text, references, files, images } = message;
    const transferId =
      "checkpointId" in message ? `undo-${message.checkpointId}` : `queue-${message.id}`;
    return this.restore(sent, text, references, files, images, transferId);
  };
  restore = (
    sent: SentDraft,
    text: string,
    references: readonly ChatReference[] = [],
    files: readonly ChatFile[] = [],
    images: readonly ChatImage[] = [],
    transferId?: string,
  ): boolean => {
    if (!sent.current()) return false;
    const attachments = [
      ...references.map((reference) => ({
        reference,
        label: `Saved code${reference.side ? ` (${reference.side})` : ""}${reference.start ? `, lines ${reference.start}-${reference.end}` : ""}`,
      })),
      ...images.map((image) => ({ kind: "image" as const, ...image })),
      ...files.map((file) => ({ kind: "file" as const, name: file.name, text: file.text })),
    ];
    if (sent.revision !== this.revision) {
      if (transferId) {
        this.keepDraft({ text, attachments, transferId });
        this.saveRecoverableDrafts();
      }
      return false;
    }
    this.replaceDraft({ text, attachments });
    return true;
  };
}
const sharedDrafts = new Map<string, { draft: ChatDraft; refs: number }>();
const aliasRefCounts = new Map<string, number>();

function acquireSharedDraft(key: string): ChatDraft {
  if (key && typeof window !== "undefined") {
    const existing = sharedDrafts.get(key);
    if (existing) return existing.draft;
  }
  let storage: Storage | undefined;
  try {
    storage = typeof sessionStorage === "undefined" ? undefined : sessionStorage;
  } catch {}
  const draft = new ChatDraft(key, storage);
  if (key && typeof window !== "undefined") {
    sharedDrafts.set(key, { draft, refs: 0 });
  }
  return draft;
}

export function useChatDraft(key: string, runId?: string, conversationId?: string) {
  const store = useMemo(() => acquireSharedDraft(key), [key]);
  useEffect(() => {
    if (key) {
      const entry = sharedDrafts.get(key);
      if (entry && entry.draft === store) {
        entry.refs++;
      } else {
        sharedDrafts.set(key, { draft: store, refs: 1 });
      }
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
  }, [store, key]);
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
    reading: store.reading,
    readFiles: store.readFiles,
    fileNotices: state.fileNotices ?? [],
    storageError: state.storageError,
    attachments: state.attachments,
    attach: store.attach,
    room: store.room,
    remove: store.remove,
    restore: store.restore,
    transfer: store.transfer,
    edit: store.edit,
    sent: store.sent,
    clear: store.clear,
    submitImages: store.submitImages,
    unsent: state.unsent,
    recoverImages: store.recoverImages,
  };
}
