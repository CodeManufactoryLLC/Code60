import { useEffect, useReducer, useRef, useState } from "react";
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
export function stripChats(tabs: ChatTabs, list: readonly Conversation[]): StripChat[] {
  const labels = new Map(list.map(({ id, label }) => [id, label]));
  return tabs.entries.map((tab) => ({ ...tab, label: labels.get(tab.id) ?? "Chat" }));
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

interface ActionContext {
  tabs: ChatTabs;
  /** The chat on show, as the history names it. */
  shown: string | undefined;
  files: FileTabs;
  /** A document fills the work area in place of the chat. */
  documentView: boolean;
  /** The files panel is open, beside the chat or as the document view. */
  explorerOpen: boolean;
  dispatch(action: ChatTabAction): void;
  open(id: string): Promise<boolean>;
  fileAction(action: FileTabAction): void;
  setExplorerOpen(open: boolean): void;
  setMaximized(maximized: boolean): void;
}

/** What each choice in the tab strip does to the chats, the documents and the layout. */
export function workAreaActions(context: ActionContext) {
  const { tabs, shown, files, documentView, explorerOpen, dispatch, fileAction } = context;
  const leaveDocument = () => {
    if (!documentView) return;
    context.setMaximized(false);
    context.setExplorerOpen(false);
  };
  // A document opens beside the chat when the panel already is, else it fills the work area.
  const showDocument = () => {
    if (explorerOpen) return;
    context.setExplorerOpen(true);
    context.setMaximized(true);
  };
  return {
    openChat(id: string) {
      leaveDocument();
      if (id !== shown) void context.open(id);
    },
    keepChat: (id: string) => dispatch({ type: "keep", id }),
    /** The shown chat's tab closes only once the tab taking its place is on show. */
    closeChat(id: string) {
      if (id !== shown) return dispatch({ type: "close", id });
      const next = tabAfterClose(tabs, id);
      if (next === undefined) return;
      void context.open(next).then((opened) => {
        if (opened) dispatch({ type: "close", id });
      });
    },
    openDocument(id: number) {
      fileAction({ type: "select", id });
      showDocument();
    },
    closeDocument(id: number) {
      fileAction({ type: "close", id });
      if (files.entries.every((tab) => tab.id === id)) leaveDocument();
    },
    openFiles() {
      fileAction({ type: "explorer" });
      showDocument();
    },
    /** The panel toggle: from the document view it brings the chat back beside the document. */
    togglePanel() {
      if (documentView) context.setMaximized(false);
      else context.setExplorerOpen(!explorerOpen);
    },
  };
}

/** Which tab the strip marks as filling the work area. */
export function stripSelection(
  shown: string | undefined,
  files: FileTabs,
  documentView: boolean,
): StripSelection | undefined {
  if (documentView && files.active !== null) return { kind: "document", id: files.active };
  return shown === undefined ? undefined : { kind: "chat", id: shown };
}

/**
 * The window's chat tabs and whether a document fills the work area. Tabs follow the chat on
 * show, however it was chosen; `intend` says what the next choice in the history asks for.
 */
export function useWorkAreaTabs({
  shown,
  known,
  ready,
  available,
  explorerOpen,
  setExplorerOpen,
}: {
  shown: string | undefined;
  /** `knownChats`, joined, so an unchanged set reruns nothing. */
  known: string;
  /** The chat lists have loaded, so a missing chat is really gone. */
  ready: boolean;
  /** The shown chat's files panel can be shown at all. */
  available: boolean;
  explorerOpen: boolean;
  setExplorerOpen(open: boolean): void;
}) {
  const [tabs, dispatch] = useReducer(updateChatTabs, emptyChatTabs);
  const [maximized, setMaximized] = useState(false);
  const documentView = maximized && explorerOpen && available;
  const intent = useRef<TabIntent | undefined>(undefined);
  const last = useRef<{ shown: string | undefined; documentView: boolean }>({
    shown: undefined,
    documentView: false,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: Only a newly shown chat moves the tabs; the layout it leaves is read as it was.
  useEffect(() => {
    if (shown === undefined) return;
    dispatch({ type: "show", id: shown, from: last.current.shown, how: intent.current });
    intent.current = undefined;
    // Another chat never opens over a document: its own chat shows first.
    if (last.current.shown !== undefined && last.current.documentView) {
      setMaximized(false);
      setExplorerOpen(false);
    }
    last.current.shown = shown;
  }, [shown]);
  useEffect(() => {
    last.current.documentView = documentView;
  }, [documentView]);
  useEffect(() => {
    if (ready) dispatch({ type: "prune", known: new Set(known.split("\n")), shown });
  }, [ready, known, shown]);
  return {
    tabs,
    dispatch,
    documentView,
    setMaximized,
    /** A choice in the history: plain, kept, or in a new tab. The shown chat is kept at once. */
    intend(how: TabIntent | undefined, id: string) {
      if (how && id === shown) dispatch({ type: "keep", id });
      else intent.current = how;
    },
  };
}
