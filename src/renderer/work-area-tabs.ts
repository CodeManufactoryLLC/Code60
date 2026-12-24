import { useEffect, useReducer, useRef } from "react";
import type { DesktopRun, OrchestrationChat } from "../bridge/index.js";
import type { StripChat, StripSelection } from "./chat-tab-strip.js";
import {
  type ChatTabAction,
  type ChatTabs,
  emptyChatTabs,
  type TabIntent,
  tabAfterClose,
  updateChatTabs,
} from "./chat-tabs.js";
import { type Conversation, conversationId } from "./chats.js";
import type { FileTabAction, FileTabs } from "./file-tabs.js";

/** The open chat tabs as the strip lists them; a chat without a known name is just "Chat". */
export function stripChats(
  tabs: ChatTabs,
  list: readonly Conversation[],
  working?: ReadonlySet<string>,
): StripChat[] {
  const labels = new Map(list.map(({ id, label }) => [id, label]));
  return tabs.entries.map((tab) => ({
    ...tab,
    label: labels.get(tab.id) ?? "Chat",
    ...(working ? { working: working.has(tab.id) } : {}),
  }));
}

/** Conversation ids whose run is starting or taking a turn. */
export function workingChatIds(
  chats: readonly OrchestrationChat[],
  runs: readonly DesktopRun[],
): Set<string> {
  const ids = new Set<string>();
  for (const chat of chats) {
    const id = conversationId(chat);
    const status = chat.run?.status;
    if (id && (status === "running" || status === "queued")) ids.add(id);
  }
  for (const run of runs) {
    const status = run.view?.status ?? run.record.status;
    if (status === "running" || status === "queued") ids.add(run.record.id);
  }
  return ids;
}

/** Every chat a tab may still point at: conversations that are not archived, and all runs. */
export function knownChats(
  chats: readonly OrchestrationChat[],
  runs: readonly DesktopRun[],
): Set<string> {
  return new Set([
    ...chats.flatMap((chat) => (chat.archived ? [] : (conversationId(chat) ?? []))),
    ...runs.map((run) => run.record.id),
  ]);
}

/**
 * How an open chat is rendered: running, paused out of sight, or not at all. A chat with a
 * send, an action or a file read in flight keeps running until it is done, even with its tab
 * closed, so nothing a person started is dropped.
 */
export function chatMode(chat: {
  /** The chat the window shows, or the conversation its shown worker belongs to. */
  selected: boolean;
  /** It has a tab. */
  open: boolean;
  busy: boolean;
}): "visible" | "hidden" | undefined {
  if (chat.selected || chat.busy) return "visible";
  return chat.open ? "hidden" : undefined;
}

/** A set of chats by key, changed only when a chat's membership really changes. */
export function withMember(set: ReadonlySet<string>, key: string, member: boolean) {
  if (set.has(key) === member) return set;
  const next = new Set(set);
  if (member) next.add(key);
  else next.delete(key);
  return next;
}

/** The shown chat's documents: its tabs, and whether one fills the work area in the chat's place. */
export interface DocumentHost {
  files: FileTabs;
  open: boolean;
  act(action: FileTabAction): void;
  setOpen(open: boolean): void;
}

/**
 * More documents in the strip, listed after the host's and kept by someone else: a workstream's
 * tasks, Workspace files and pull requests. One of them on show takes the work area from the chat and the host alike.
 */
export interface ExtraDocuments {
  tabs: readonly { id: number }[];
  active: number | null;
  act(
    action:
      | { type: "select" | "close"; id: number }
      | { type: "move"; id: number; to: number }
      | { type: "leave" },
  ): void;
}

interface ActionContext {
  tabs: ChatTabs;
  /** The chat on show, as the history names it. */
  shown: string | undefined;
  /** Absent for a chat that has no documents to open. */
  host: DocumentHost | undefined;
  extra?: ExtraDocuments | undefined;
  dispatch(action: ChatTabAction): void;
  open(id: string): Promise<boolean>;
}

/** What each choice in the tab strip does to the chats, the documents and what fills the area. */
export function workAreaActions({ tabs, shown, host, extra, dispatch, open }: ActionContext) {
  const leaveExtra = () => {
    if (extra && extra.active !== null) extra.act({ type: "leave" });
  };
  const leaveDocument = () => {
    if (host?.open) host.setOpen(false);
    leaveExtra();
  };
  const isExtra = (id: number) => extra?.tabs.some((tab) => tab.id === id) === true;
  const hosted = host?.files.entries.length ?? 0;
  return {
    leaveDocument,
    openChat(id: string) {
      leaveDocument();
      if (id !== shown) void open(id);
    },
    keepChat: (id: string) => dispatch({ type: "keep", id }),
    moveChat: (id: string, to: number) => dispatch({ type: "move", id, to }),
    /** The shown chat's tab closes only once the tab taking its place is on show. */
    closeChat(id: string) {
      if (id !== shown) return dispatch({ type: "close", id });
      const next = tabAfterClose(tabs, id);
      if (next === undefined) return;
      void open(next).then((opened) => {
        if (opened) dispatch({ type: "close", id });
      });
    },
    openDocument(id: number) {
      if (isExtra(id)) {
        if (host?.open) host.setOpen(false);
        return extra?.act({ type: "select", id });
      }
      leaveExtra();
      host?.act({ type: "select", id });
      host?.setOpen(true);
    },
    /** `to` counts along all the documents; each kind is reordered among its own. */
    moveDocument(id: number, to: number) {
      if (isExtra(id)) extra?.act({ type: "move", id, to: Math.max(0, to - hosted) });
      else host?.act({ type: "move", id, to: Math.min(to, Math.max(0, hosted - 1)) });
    },
    /** Closing the last document brings the chat back. */
    closeDocument(id: number) {
      if (isExtra(id)) return extra?.act({ type: "close", id });
      host?.act({ type: "close", id });
      if (host?.files.entries.every((tab) => tab.id === id)) leaveDocument();
    },
    /** A new tab lists what the chat can open: files, changes, memory recall, a terminal. */
    newDocument() {
      leaveExtra();
      host?.act({ type: "blank" });
      host?.setOpen(true);
    },
  };
}

/** Which tab the strip marks as filling the work area. */
export function stripSelection(
  shown: string | undefined,
  host: DocumentHost | undefined,
  extra?: ExtraDocuments,
): StripSelection | undefined {
  if (extra && extra.active !== null) return { kind: "document", id: extra.active };
  if (host?.open && host.files.active !== null) return { kind: "document", id: host.files.active };
  return shown === undefined ? undefined : { kind: "chat", id: shown };
}

/**
 * The window's chat tabs. They follow the chat on show, however it was chosen; `intend` says
 * what the next choice in the history asks for.
 */
export function useWorkAreaTabs({
  shown,
  known,
  ready,
}: {
  shown: string | undefined;
  /** `knownChats`, joined, so an unchanged set reruns nothing. */
  known: string;
  /** The chat lists have loaded, so a missing chat is really gone. */
  ready: boolean;
}) {
  const [tabs, dispatch] = useReducer(updateChatTabs, emptyChatTabs);
  const intent = useRef<TabIntent | undefined>(undefined);
  const last = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (shown === undefined) return;
    dispatch({ type: "show", id: shown, from: last.current, how: intent.current });
    intent.current = undefined;
    last.current = shown;
  }, [shown]);
  useEffect(() => {
    if (ready) dispatch({ type: "prune", known: new Set(known.split("\n")), shown });
  }, [ready, known, shown]);
  return {
    tabs,
    dispatch,
    /** A choice in the history: plain, kept, or in a new tab. The shown chat is kept at once. */
    intend(how: TabIntent | undefined, id: string) {
      if (how && id === shown) dispatch({ type: "keep", id });
      else intent.current = how;
    },
  };
}
