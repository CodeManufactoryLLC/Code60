import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import type { OrchestrationChat } from "../bridge/index.js";
import { conversationId } from "./chats.js";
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
 * Keeps the unread dots current. Chats renders it where it decides which chat is open, so that one
 * place clears a dot however the chat was opened (a row, a key, search, a link or a notification),
 * and nowhere else needs to. A chat counts as seen only while the window is focused and visible.
 * It renders nothing, and only it renders again when the window gains or loses focus.
 */
export function UnreadTracker({
  chats,
  openId,
  store = unreadStore,
}: {
  chats: readonly OrchestrationChat[];
  /** The conversation open in this window's chat area; undefined while none shows. */
  openId: string | undefined;
  store?: UnreadStore;
}) {
  const attentive = useSyncExternalStore(subscribeAttention, attentiveNow, notAttentive);
  const tracked = useMemo(() => trackedChats(chats), [chats]);
  const open = openUnreadKey(chats, openId);
  useLayoutEffect(() => {
    store.track(tracked, open, attentive);
  }, [store, tracked, open, attentive]);
  return null;
}
