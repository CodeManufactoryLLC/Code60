import { useLayoutEffect, useReducer, useRef } from "react";
import type { CustomAgentSummary, DesktopRun, OrchestrationChat } from "../bridge/index.js";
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
import type { ChatView, FileTabAction, FileTabs } from "./file-tabs.js";
import { handleIconUrl, workOwnerIconUrl } from "./handle-icon.js";
import type { TerminalSource } from "./terminal-source.js";

/** Maps each agent chat or Work Owner id to its origami handle or Work Owner flag icon URL. */
export function chatIconUrls(
  chats: readonly OrchestrationChat[],
  runs: readonly DesktopRun[],
  customAgents: readonly CustomAgentSummary[] = [],
): Map<string, string> {
  const icons = new Map<string, string>();
  const assistantHandles = new Map(
    customAgents.flatMap((agent) => (agent.handle ? [[agent.id, agent.handle] as const] : [])),
  );
  for (const chat of chats) {
    const id = conversationId(chat);
    if (!id) continue;
    if (chat.campaign && !chat.customAgentId) {
      if (workOwnerIconUrl) icons.set(id, workOwnerIconUrl);
    } else if (chat.customAgentId) {
      const handle = assistantHandles.get(chat.customAgentId);
      const url = handle && handleIconUrl(handle);
      if (url) icons.set(id, url);
    } else if (chat.handle) {
      const url = handleIconUrl(chat.handle);
      if (url) icons.set(id, url);
    }
  }
  for (const run of runs) {
    if (icons.has(run.record.id) || !run.record.handle) continue;
    const url = handleIconUrl(run.record.handle);
    if (url) icons.set(run.record.id, url);
  }
  return icons;
}

/** The open chat tabs as the strip lists them; a chat without a known name is just "Chat". */
export function stripChats(
  tabs: ChatTabs,
  list: readonly Conversation[],
  working?: ReadonlySet<string>,
  icons?: ReadonlyMap<string, string>,
): StripChat[] {
  const labels = new Map(list.map(({ id, label }) => [id, label]));
  return tabs.entries.map((tab) => {
    const iconUrl = icons?.get(tab.id);
    return {
      ...tab,
      label: labels.get(tab.id) ?? "Chat",
      ...(working ? { working: working.has(tab.id) } : {}),
      ...(iconUrl ? { iconUrl } : {}),
    };
  });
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

/**
 * Documents in the strip, listed after the chats and kept by someone else: a campaign's tasks,
 * Workspace files and pull requests. One of them on show takes the work area from the chat.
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

/** The window's one New tab, which lists chats to open: whether it is open, and on show. */
export interface BlankTab {
  open: boolean;
  shown: boolean;
  set(state: { open: boolean; shown: boolean }): void;
}

interface ActionContext {
  tabs: ChatTabs;
  /** The chat on show, as the history names it. */
  shown: string | undefined;
  extra?: ExtraDocuments | undefined;
  blank?: BlankTab | undefined;
  dispatch(action: ChatTabAction): void;
  open(id: string): Promise<boolean>;
}

/**
 * What each choice in the tab strip does to the chats, the documents and what fills the area.
 * A chat's own views are chosen in its switcher, not here, and a chat keeps its view.
 */
export function workAreaActions({ tabs, shown, extra, blank, dispatch, open }: ActionContext) {
  const leaveExtra = () => {
    if (extra && extra.active !== null) extra.act({ type: "leave" });
  };
  const leaveBlank = () => {
    if (blank?.shown) blank.set({ open: blank.open, shown: false });
  };
  const leaveDocument = () => {
    leaveBlank();
    leaveExtra();
  };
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
      leaveBlank();
      extra?.act({ type: "select", id });
    },
    moveDocument: (id: number, to: number) => extra?.act({ type: "move", id, to }),
    closeDocument: (id: number) => extra?.act({ type: "close", id }),
    /** New tab opens (or shows) the one blank tab, which lists chats to open. */
    newTab() {
      leaveExtra();
      blank?.set({ open: true, shown: true });
    },
    showBlank() {
      leaveExtra();
      blank?.set({ open: true, shown: true });
    },
    closeBlank: () => blank?.set({ open: false, shown: false }),
  };
}

/**
 * Whose views the shown chat switches among: its project's when it shows project files, else
 * Relay's own. A chat with neither (no project) has no views, so its switcher is not shown.
 */
export function chatViewsHost<T>(projectFiles: boolean, project: T, relay: T | undefined) {
  return projectFiles ? project : relay;
}

/** What picking a segment asks of the chat's views. The first Terminal opens its one terminal. */
export function chatViewAction(
  files: Pick<FileTabs, "terminal">,
  terminal: TerminalSource | undefined,
  view: ChatView,
): FileTabAction {
  return view === "terminal" && terminal?.target && !files.terminal
    ? { type: "terminal", target: terminal.target, label: terminal.label }
    : { type: "view", view };
}

/** Which tab the strip marks as filling the work area. */
export function stripSelection(
  shown: string | undefined,
  extra?: ExtraDocuments,
  blank?: Pick<BlankTab, "shown">,
): StripSelection | undefined {
  if (extra && extra.active !== null) return { kind: "document", id: extra.active };
  if (blank?.shown) return { kind: "blank" };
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
  const [tabs, dispatch] = useReducer(
    updateChatTabs,
    shown !== undefined
      ? updateChatTabs(emptyChatTabs, { type: "show", id: shown })
      : emptyChatTabs,
  );
  const intent = useRef<TabIntent | undefined>(undefined);
  const last = useRef<string | undefined>(shown);
  useLayoutEffect(() => {
    if (shown === undefined) return;
    dispatch({ type: "show", id: shown, from: last.current, how: intent.current });
    intent.current = undefined;
    last.current = shown;
  }, [shown]);
  useLayoutEffect(() => {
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
