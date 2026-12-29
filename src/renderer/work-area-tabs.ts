import { useCallback, useEffect, useLayoutEffect, useReducer, useRef } from "react";
import type { CustomAgentSummary, DesktopRun, OrchestrationChat } from "../bridge/index.js";
import type { StripSelection, StripTab } from "./chat-tab-strip.js";
import {
  emptyMainTabs,
  type MainTabAction,
  type MainTabs,
  pageTabChoice,
  pageTabTarget,
  type TabIntent,
  tabAfterClose,
  updateMainTabs,
} from "./chat-tabs.js";
import { type Conversation, conversationId } from "./chats.js";
import { handleIconUrl, workOwnerIconUrl } from "./handle-icon.js";
import { pageDefinitions, settingsLabels } from "./navigation.js";
import { pageIcon } from "./page-icons.js";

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

/**
 * The open tabs as the strip lists them: a chat without a known name is just "Chat", and a page
 * tab is named for its page, on Settings for its section, and on Projects for its project
 * (`pageLabels`, by tab key), with the page's icon.
 */
export function stripTabs(
  tabs: MainTabs,
  list: readonly Conversation[],
  working?: ReadonlySet<string>,
  icons?: ReadonlyMap<string, string>,
  pageLabels?: ReadonlyMap<string, string>,
): StripTab[] {
  const labels = new Map(list.map(({ id, label }) => [id, label]));
  return tabs.entries.map((tab) => {
    const page = tab.kind === "page" ? pageTabTarget(tab.id) : undefined;
    if (page)
      return {
        ...tab,
        label:
          pageLabels?.get(tab.id) ??
          (page.section ? settingsLabels[page.section] : pageDefinitions[page.page].label),
        icon: pageIcon(page.page),
      };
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

/** The Main Tab Area's tabs as the window holds them, for the strip wherever it is drawn. */
export interface MainTabArea {
  tabs: MainTabs;
  dispatch(action: MainTabAction): void;
  /** Says what the next choice of a chat asks of its tab (plain preview, kept, or new kept). */
  intend(how: TabIntent | undefined, id: string): void;
  blank: BlankTab;
  /** The chat or page tab on show (`ActionContext.displayed`). */
  displayed: string | undefined;
  /** The stored ID of the project the Projects page shows, which its tab is keyed by. */
  project?: string | undefined;
  /** Names for page tabs that their page alone does not name: a project's, by tab key. */
  pageLabels?: ReadonlyMap<string, string> | undefined;
  showPage(key: string): void;
  showChats(): void;
  clear(): void;
}

interface ActionContext {
  tabs: MainTabs;
  /** The chat on show on Chats, as the history names it, also while a page is on show. */
  shown: string | undefined;
  /** The chat or page tab filling the area, or undefined while the default page shows. */
  displayed: string | undefined;
  extra?: ExtraDocuments | undefined;
  blank?: BlankTab | undefined;
  dispatch(action: MainTabAction): void;
  /** Shows a chat on Chats. */
  open(id: string): Promise<boolean>;
  /** Shows a page tab's page (`pageTabTarget`). */
  showPage(key: string): void;
  /** Shows Chats, for the New tab to fill. */
  showChats(): void;
  /** Shows the default page: no tab is open. */
  clear(): void;
}

/**
 * What each choice in the tab strip does to the chats, the pages, the documents and what fills the
 * area. A chat's own views are chosen in its switcher, not here, and a chat keeps its view.
 */
export function workAreaActions({
  tabs,
  shown,
  displayed,
  extra,
  blank,
  dispatch,
  open,
  showPage,
  showChats,
  clear,
}: ActionContext) {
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
  /**
   * Puts a tab on show: a page, or the chat already on show behind it, at once (true); another
   * chat once it opens (a promise).
   */
  const showTab = (id: string): boolean | Promise<boolean> => {
    if (pageTabTarget(id)) showPage(id);
    else if (id === shown) showChats();
    else return open(id);
    return true;
  };
  return {
    leaveDocument,
    openTab(id: string) {
      leaveDocument();
      if (id !== displayed) void showTab(id);
    },
    keepTab: (id: string) => dispatch({ type: "keep", id }),
    moveTab: (id: string, to: number) => dispatch({ type: "move", id, to }),
    /**
     * The tab on show closes only once the tab taking its place is on show. Closing the last
     * tab leaves the default page; a chat closed this way keeps running and stays in the history.
     */
    closeTab(id: string) {
      if (id !== displayed) return dispatch({ type: "close", id });
      const next = tabAfterClose(tabs, id);
      if (next === undefined) {
        leaveDocument();
        dispatch({ type: "close", id });
        return clear();
      }
      const onShow = showTab(next);
      if (onShow === true) return dispatch({ type: "close", id });
      if (onShow !== false)
        void onShow.then((opened) => {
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
      showChats();
    },
    showBlank() {
      leaveExtra();
      blank?.set({ open: true, shown: true });
      showChats();
    },
    /**
     * Its chat's tab takes the area back; when that chat has no tab, the last tab does, or the
     * default page when none is open.
     */
    closeBlank() {
      const wasShown = blank?.shown === true;
      blank?.set({ open: false, shown: false });
      if (!wasShown || tabs.entries.some((tab) => tab.id === displayed)) return;
      const last = tabs.entries.at(-1)?.id;
      if (last === undefined) clear();
      else void showTab(last);
    },
  };
}

/**
 * Whose Sidecar tabs the shown chat owns: its project's when it shows project files, else
 * Relay's own. A chat with neither (no project) has no Sidecar.
 */
export function chatViewsHost<T>(projectFiles: boolean, project: T, relay: T | undefined) {
  return projectFiles ? project : relay;
}

/** Which tab the strip marks as filling the work area: `displayed` is a chat or page tab. */
export function stripSelection(
  displayed: string | undefined,
  extra?: ExtraDocuments,
  blank?: Pick<BlankTab, "shown">,
): StripSelection | undefined {
  if (extra && extra.active !== null) return { kind: "document", id: extra.active };
  if (blank?.shown) return { kind: "blank" };
  return displayed === undefined ? undefined : { kind: "tab", id: displayed };
}

/**
 * The Main Tab Area's tabs. They follow the chat or page on show, however it was chosen: a chat
 * gets its tab once Chats shows it, a page once it is on show. `intend` says what the next choice
 * of a chat asks for; page entries report their clicks through `pageTabChoice`.
 */
export function useMainTabs({
  shown,
  chatDisplayed,
  page,
  opens,
  known,
  projects,
  ready,
}: {
  shown: string | undefined;
  /** Chats fills the area with the shown chat (not the New tab or the default page). */
  chatDisplayed: boolean;
  /** The page tab on show (`displayedPageTab`). */
  page: string | undefined;
  /** Goes up at every open of a conversation, also of the one already shown. */
  opens: number;
  /** `knownChats`, joined, so an unchanged set reruns nothing. */
  known: string;
  /** Every Projects page tab there can be (`useProjectPage`), joined; absent, none is dropped. */
  projects?: string | undefined;
  /** The chat lists have loaded, so a missing chat is really gone. */
  ready: boolean;
}) {
  const [tabs, dispatch] = useReducer(
    updateMainTabs,
    shown !== undefined && chatDisplayed
      ? updateMainTabs(emptyMainTabs, { type: "show", id: shown })
      : page !== undefined
        ? updateMainTabs(emptyMainTabs, { type: "show", id: page, kind: "page" })
        : emptyMainTabs,
  );
  // What the next chat shown asks of its tab, and which chat it was asked for ("" for whichever
  // shows next). A choice for another chat lapses, so it never carries over to a later one.
  const intent = useRef<{ how: TabIntent; id: string } | undefined>(undefined);
  const pageIntent = useRef<TabIntent | undefined>(undefined);
  // The tab last on show, which a tab opened beside it follows.
  const last = useRef<string | undefined>(undefined);
  const chatOnShow = chatDisplayed ? shown : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: opens reruns the show of an open chat
  useLayoutEffect(() => {
    if (chatOnShow === undefined) return;
    const asked = intent.current;
    const how = asked && (asked.id === "" || asked.id === chatOnShow) ? asked.how : undefined;
    dispatch({ type: "show", id: chatOnShow, from: last.current, how });
    intent.current = undefined;
    last.current = chatOnShow;
  }, [chatOnShow, opens]);
  useLayoutEffect(() => {
    if (page === undefined) return;
    dispatch({ type: "show", id: page, kind: "page", from: last.current, how: pageIntent.current });
    pageIntent.current = undefined;
    last.current = page;
  }, [page]);
  useLayoutEffect(() => {
    if (!ready) return;
    dispatch({
      type: "prune",
      known: new Set(known.split("\n")),
      shown,
      projects: projects === undefined ? undefined : new Set(projects.split("\n")),
      page,
    });
  }, [ready, known, shown, projects, page]);
  const current = useRef({ chatOnShow, page });
  current.current = { chatOnShow, page };
  // A click on a page entry says how its tab opens; a double-click keeps the one already on show.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const listen = (event: Event) => {
      if (!event.isTrusted) return;
      const choice = pageTabChoice(event as MouseEvent);
      if (choice) {
        const { page: onShow, chatOnShow: activeChat } = current.current;
        if (choice.how === "keep") {
          const active = onShow ?? activeChat;
          if (active !== undefined) dispatch({ type: "keep", id: active });
          return;
        }
        pageIntent.current = choice.how;
        // A middle click chooses nothing by itself, so it chooses the entry here.
        if (choice.open) {
          const entry = (event.composedPath() as Element[]).find(
            (node) =>
              typeof node.getAttribute === "function" && node.hasAttribute("data-page-tab-choice"),
          );
          (entry as HTMLElement | undefined)?.click();
        }
        return;
      }
      const chatChoice = pageTabChoice(event as MouseEvent, "data-chat-tab-choice");
      if (!chatChoice) return;
      const activeChat = current.current.chatOnShow;
      if (chatChoice.how === "keep") {
        if (activeChat !== undefined) dispatch({ type: "keep", id: activeChat });
      } else intent.current = chatChoice.how && { how: chatChoice.how, id: "" };
    };
    const types = ["click", "dblclick", "auxclick"] as const;
    for (const type of types) document.addEventListener(type, listen, true);
    return () => {
      for (const type of types) document.removeEventListener(type, listen, true);
    };
  }, []);
  return {
    tabs,
    dispatch,
    /** An unresolved search destination (undefined) belongs to the next chat, never the old one. */
    intend: useCallback((how: TabIntent | undefined, id: string | undefined) => {
      const active = current.current.chatOnShow;
      if (how === "keep" && active !== undefined && (id === "" || id === active))
        dispatch({ type: "keep", id: active });
      else if (how && id !== undefined && id === active) dispatch({ type: "keep", id });
      else intent.current = how && { how, id: id ?? "" };
    }, []),
  };
}
