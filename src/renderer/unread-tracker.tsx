import { memo, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import type { OrchestrationChat } from "../bridge/index.js";
import { conversationId } from "./chats.js";
import type { PageId } from "./tabs.js";
import {
  trackedChats,
  type UnreadStore,
  unreadKey,
  unreadStore,
  watchWindowAttention,
  windowAttentive,
} from "./unread.js";

const subscribeAttention = (listener: () => void) =>
  watchWindowAttention(window, document, listener);
const attentiveNow = () => windowAttentive(document);
const notAttentive = () => false;

/** The key of the chat open as `openId`, or undefined when no chat with a dot is open. */
export function openUnreadKey(
  chats: readonly OrchestrationChat[],
  openId: string | undefined,
): string | undefined {
  if (!openId) return undefined;
  const chat = chats.find((entry) => conversationId(entry) === openId);
  return chat && unreadKey(chat);
}

/**
 * The chat a page shows, as that page last said. Chats and the Mission Control drawer each set
 * theirs when they render; a hidden page stops rendering, so the tracker asks only the page on
 * show.
 */
export class OpenChatSource {
  private id: string | undefined;
  private readonly listeners = new Set<() => void>();
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly read = () => this.id;
  set(id: string | undefined) {
    if (id === this.id) return;
    this.id = id;
    for (const listener of this.listeners) listener();
  }
}

/** Where a chat can be open: the Chats work area, and the Mission Control chat drawer. */
export const openChats = { chats: new OpenChatSource(), drawer: new OpenChatSource() };
export type OpenChats = typeof openChats;

/** Says which chat a page shows: undefined while it shows none. */
export function usePublishOpenChat(source: OpenChatSource, id: string | undefined) {
  useLayoutEffect(() => {
    source.set(id);
  }, [source, id]);
  useLayoutEffect(() => () => source.set(undefined), [source]);
}

/** The chat being looked at on `page`: Chats' open chat, or Mission Control's drawer chat. */
export function openChatOn(page: PageId | undefined, sources: OpenChats): string | undefined {
  if (page === "chat") return sources.chats.read();
  if (page === "mission-control") return sources.drawer.read();
  return undefined;
}

/**
 * Keeps the unread dots current from the app's live chat list, whichever page shows, so the
 * sidebar beside Settings or Mission Control lights too. The one open chat is the one the page on
 * show reports (Chats or the Mission Control drawer), so that alone clears a dot however the
 * chat was opened: a row, a key, search, a link or a notification. A chat counts as seen only
 * while the window is focused and visible. It renders nothing.
 */
export const UnreadTracker = memo(function UnreadTracker({
  chats,
  page,
  store = unreadStore,
  sources = openChats,
}: {
  chats: readonly OrchestrationChat[];
  /** The page on show; undefined while none is (the splash). */
  page: PageId | undefined;
  store?: UnreadStore;
  sources?: OpenChats;
}) {
  const attentive = useSyncExternalStore(subscribeAttention, attentiveNow, notAttentive);
  // Read again here only to run again when a page reports another chat.
  const shownInChats = useSyncExternalStore(
    sources.chats.subscribe,
    sources.chats.read,
    sources.chats.read,
  );
  const shownInDrawer = useSyncExternalStore(
    sources.drawer.subscribe,
    sources.drawer.read,
    sources.drawer.read,
  );
  const tracked = useMemo(() => trackedChats(chats), [chats]);
  useLayoutEffect(() => {
    // Read now, not at render: the page on show reports its chat in its own layout effect, which
    // runs before this one in the same commit.
    void shownInChats;
    void shownInDrawer;
    store.track(tracked, openUnreadKey(chats, openChatOn(page, sources)), attentive);
  }, [store, tracked, chats, page, sources, attentive, shownInChats, shownInDrawer]);
  return null;
});
