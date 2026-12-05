import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ApplicationClient,
  type OrchestrationChat,
  RELAY_HISTORY_DISPLAY_LIMIT,
  type RelayHistoryMessage,
  type RelayHistoryPage,
} from "../bridge/index.js";
import type { TimelineItem } from "./chat-timeline.js";
import { errorMessage } from "./error-message.js";

/**
 * Relay's saved conversation from before the live one, read a page at a time as the reader
 * scrolls up. It is evidence on screen only: no Copy, no paging buttons, no resumed work.
 */
export interface Scrollback {
  /** Which conversation, connection and rewind these pages belong to. */
  key: string;
  /** Oldest first. */
  messages: readonly RelayHistoryMessage[];
  /** The next older page; null once the start is reached, undefined before the first read. */
  cursor: string | null | undefined;
  loading: boolean;
  error: string;
  incomplete: boolean;
  damaged: boolean;
  /** Older saved messages exist past the display limit. */
  capped: boolean;
}

export const emptyScrollback = (key: string): Scrollback => ({
  key,
  messages: [],
  cursor: undefined,
  loading: false,
  error: "",
  incomplete: false,
  damaged: false,
  capped: false,
});

/** A new connection or a rewind changes what was saved before the live conversation. */
export function scrollbackKey(chat: OrchestrationChat | undefined): string | null {
  if (chat?.kind !== "relay" || !chat.conversationId) return null;
  return JSON.stringify([chat.conversationId, chat.generation ?? 0, chat.rewindRevision ?? 0]);
}

export function canLoadOlder(state: Scrollback, limit = RELAY_HISTORY_DISPLAY_LIMIT): boolean {
  return (
    !state.loading &&
    !state.damaged &&
    !state.capped &&
    state.cursor !== null &&
    state.messages.length < limit
  );
}

/**
 * Puts an older page in front. A message too large for one page arrives in pieces with the same
 * ID, newest piece first, so a piece that continues the oldest shown message joins it.
 */
export function prependPage(
  state: Scrollback,
  page: RelayHistoryPage,
  limit = RELAY_HISTORY_DISPLAY_LIMIT,
): Scrollback {
  const older = [...page.messages];
  const newer = [...state.messages];
  const last = older.at(-1);
  const first = newer[0];
  if (last && first && last.id === first.id) {
    older.pop();
    newer[0] = {
      ...first,
      text: last.text + first.text,
      ...(last.partial ? { partial: true } : {}),
    };
    if (!last.partial) delete newer[0].partial;
  }
  const messages = [...older, ...newer];
  const capped = messages.length > limit || (messages.length === limit && page.cursor !== null);
  return {
    ...state,
    messages: messages.slice(-limit),
    cursor: page.cursor,
    loading: false,
    error: "",
    incomplete: state.incomplete || page.incomplete,
    damaged: page.damaged,
    capped,
  };
}

/** What the top of the conversation says about the saved messages above it, if anything. */
export function scrollbackStatus(state: Scrollback, limit = RELAY_HISTORY_DISPLAY_LIMIT) {
  if (state.loading) return { tone: "info" as const, text: "Loading earlier messages…" };
  if (state.error)
    return {
      tone: "warning" as const,
      text: `Earlier messages couldn’t be loaded. Scroll up to try again. ${state.error}`,
    };
  if (state.damaged)
    return {
      tone: "warning" as const,
      text: "Earlier messages can’t be read. Check Relay storage in Health Check.",
    };
  if (state.capped)
    return {
      tone: "info" as const,
      text: `Showing the latest ${limit} saved messages. Older messages stay saved on disk.`,
    };
  if (state.incomplete && state.cursor === null && state.messages.length)
    return {
      tone: "warning" as const,
      text: "Some earlier messages weren’t saved, so this history has gaps.",
    };
  return undefined;
}

/** Rows for the top of the transcript: the status, if any, then the saved messages in order. */
export function scrollbackItems(state: Scrollback): TimelineItem[] {
  const status = scrollbackStatus(state);
  return [
    ...(status
      ? [{ kind: "notice" as const, id: "scrollback", notice: { id: "scrollback", ...status } }]
      : []),
    ...state.messages.map((message) => ({
      kind: "saved" as const,
      id: `saved:${message.id}`,
      message,
    })),
  ];
}

/** Reads within this distance of the top count as reaching it. */
const SCROLLBACK_THRESHOLD = 240;

export function nearTop(scrollTop: number, threshold = SCROLLBACK_THRESHOLD): boolean {
  return scrollTop <= threshold;
}

/**
 * Keeps the reader's place when rows are added above them: the row that was first moves down by
 * the added height, and the scroll position follows it.
 */
export function keptScrollTop(previous: { top: number; offset: number }, offset: number): number {
  return previous.top + Math.max(0, offset - previous.offset);
}

/**
 * Loads the page just before the live conversation when Relay is shown, then one older page each
 * time `loadOlder` is called. Answers for an earlier key are dropped.
 */
export function useRelayScrollback(
  api: Pick<ApplicationClient, "readRelayHistory">,
  chat: OrchestrationChat | undefined,
  active: boolean,
) {
  const key = scrollbackKey(chat);
  const conversationId = chat?.conversationId;
  const [state, setState] = useState<Scrollback>(() => emptyScrollback(key ?? ""));
  const current = useRef(state);
  current.current = state.key === (key ?? "") ? state : emptyScrollback(key ?? "");
  const shown = current.current;

  const load = useCallback(() => {
    const before = current.current;
    if (!key || !conversationId || !canLoadOlder(before)) return;
    const loading = { ...before, loading: true, error: "" };
    current.current = loading;
    setState(loading);
    api
      .readRelayHistory({ conversationId, before: before.cursor ?? null })
      .then(
        (page) => (previous: Scrollback) =>
          previous.key === key ? prependPage(previous, page) : previous,
        (cause: unknown) => (previous: Scrollback) =>
          previous.key === key
            ? { ...previous, loading: false, error: errorMessage(cause) }
            : previous,
      )
      .then((update) => {
        setState((previous) => {
          const next = update(previous);
          current.current = next;
          return next;
        });
      });
  }, [api, key, conversationId]);

  useEffect(() => {
    if (active && key && shown.cursor === undefined && !shown.loading && !shown.error) load();
  }, [active, key, shown.cursor, shown.loading, shown.error, load]);

  return { state: shown, loadOlder: load };
}
