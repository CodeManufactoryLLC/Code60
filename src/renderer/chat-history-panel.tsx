import {
  type CSSProperties,
  lazy,
  type ReactNode,
  type RefObject,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  CustomAgentSummary,
  DesktopRun,
  OpenProject,
  OrchestrationChat,
} from "../bridge/index.js";
import type { RunEvent } from "../core/index.js";
import type { AssistantManager } from "./chat-history-assistants.js";
import { buildChatHistorySections, type ChatHistoryItem } from "./chat-history-model.js";
import {
  chatHistoryRailBox,
  chatHistoryResizeHandlers,
  loadChatHistoryWidth,
  maxChatHistoryWidth,
  minChatHistoryWidth,
} from "./chat-history-width.js";
import type { TabIntent } from "./chat-tabs.js";
import { conversationId, hasConversationRun } from "./chats.js";
import type { NavigationActions } from "./navigation-actions.js";
import { loadReadMarker, readMarkerKey, replyTurns, unreadCount } from "./unread.js";

const CarbonChatHistory = lazy(() => import("./carbon-chat-history.js"));
const emptyReplies: Readonly<Record<string, readonly number[]>> = {};

export type HistorySection = "chats" | "campaigns";

export interface ChatHistoryPanelProps {
  /** Which history this sidebar rail displays: normal chats or campaigns. Defaults to `"chats"`. */
  section?: HistorySection | undefined;
  /** Keep campaign chats, assistants and subagents out of the normal chats list. */
  excludeCampaigns?: boolean | undefined;
  /** History stays visible on Chats. Mission Control can collapse its copy. */
  collapsible?: { open: boolean; onClose(): void };
  /**
   * A view of the Primary Sidebar, which owns the width and the resize handle every view shares;
   * otherwise the history is a column of its own, with its own width and handle.
   */
  embedded?: boolean | undefined;
  chatOpen: boolean;
  conversationVisible: boolean;
  chats: readonly OrchestrationChat[];
  runs: readonly DesktopRun[];
  loadedProjects: readonly OpenProject[] | undefined;
  customAgents: readonly CustomAgentSummary[];
  selectedId: string | undefined;
  database: string | null;
  busy?: boolean;
  eventsByRun: Readonly<Record<string, readonly RunEvent[]>>;
  navigation: NavigationActions;
  onOpenProject(): void;
  onConnectDatabase(mode: import("../bridge/index.js").DatabaseMode): void;
  stayOnPage?: boolean;
  idPrefix?: string;
  onConversationActivated?: (item: ChatHistoryItem) => void;
  onNewChatStarted?: () => void;
  /** Custom Assistants are created and changed in this history. */
  assistants?: AssistantManager | undefined;
  /** The campaigns for a search text, with each conversation's unread replies for their rows. */
  campaigns?: ((query: string, unread: Readonly<Record<string, number>>) => ReactNode) | undefined;
  /** Starts the Create Campaign flow from the Campaigns history toolbar. */
  onCreateCampaign?: (() => void) | undefined;
  /** What a choice of a chat asks of the window's tabs; undefined for a plain choice. */
  onTabIntent?: ((how: TabIntent | undefined, id: string) => void) | undefined;
}

export function ChatHistoryPanel({
  section = "chats",
  excludeCampaigns,
  collapsible,
  embedded = false,
  chatOpen,
  conversationVisible,
  chats,
  runs,
  loadedProjects,
  customAgents,
  selectedId,
  database,
  busy,
  eventsByRun,
  navigation,
  onOpenProject,
  onConnectDatabase,
  stayOnPage = false,
  idPrefix,
  onConversationActivated,
  onNewChatStarted,
  assistants,
  campaigns,
  onCreateCampaign,
  onTabIntent,
}: ChatHistoryPanelProps) {
  const open = collapsible?.open ?? true;
  const markers = useRef(new Map<string, number>());
  const railRef = useRef<HTMLElement | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const [width, setWidth] = useState(loadChatHistoryWidth);
  const [resizing, setResizing] = useState(false);
  useEffect(() => {
    if (!open) return;
    const rail = railRef.current;
    if (!rail) return;
    const onToggle = (event: Event) => {
      const source = event.target instanceof HTMLElement ? event.target : null;
      const menu = source?.closest<HTMLElement>("[data-history-section-id]");
      const id = menu?.getAttribute("data-history-section-id");
      const expanded = (event as CustomEvent<{ expanded?: boolean }>).detail?.expanded;
      if (!id || typeof expanded !== "boolean") return;
      setCollapsedGroups((current) => {
        const has = current.has(id);
        if (expanded ? !has : has) return current;
        const next = new Set(current);
        if (expanded) next.delete(id);
        else next.add(id);
        return next;
      });
    };
    rail.addEventListener("cds-side-nav-menu-toggled", onToggle);
    return () => rail.removeEventListener("cds-side-nav-menu-toggled", onToggle);
  }, [open]);
  const tabIntent = useRef(onTabIntent);
  tabIntent.current = onTabIntent;
  const openConversation = useRef(navigation.open);
  openConversation.current = navigation.open;
  useEffect(() => {
    if (!open) return;
    const rail = railRef.current;
    if (!rail) return;
    return watchTabChoices(
      rail,
      (how, id) => tabIntent.current?.(how, id),
      (id) => void openConversation.current({ kind: "conversation", id }),
    );
  }, [open]);
  const relayChats = useMemo(() => chats.filter((chat) => chat.kind === "relay"), [chats]);
  const markerScope = (id: string) => {
    const relayOwner = relayChats.find(
      (chat) => conversationId(chat) === id || chat.workers?.includes(id),
    );
    return relayOwner ? `relay:${relayOwner.conversationId ?? id}` : database;
  };
  const summaries = useMemo(
    () =>
      new Map([
        ...chats.flatMap((chat) =>
          chat.run && chat.replies ? [[chat.run.id, chat.replies] as const] : [],
        ),
        ...runs.flatMap((run) => (run.replies ? [[run.record.id, run.replies] as const] : [])),
      ]),
    [chats, runs],
  );
  // Server reply counts cover almost every conversation; only scan events where no summary exists.
  const replies = useMemo(() => {
    let result: Record<string, number[]> | undefined;
    for (const [id, events] of Object.entries(eventsByRun)) {
      if (summaries.has(id)) continue;
      result ??= {};
      result[id] = replyTurns(events);
    }
    return result ?? emptyReplies;
  }, [eventsByRun, summaries]);
  const markerKey = (scope: string, id: string) =>
    readMarkerKey(scope, id, summaries.has(id) ? "reply-count" : undefined);

  const selectedScope = selectedId ? markerScope(selectedId) : null;
  const selectedMarkerKey =
    selectedScope && selectedId && hasConversationRun(chats, runs, selectedId)
      ? markerKey(selectedScope, selectedId)
      : null;
  const selectedReplies = summaries.get(selectedId ?? "")?.count;

  useLayoutEffect(() => {
    if (!selectedMarkerKey || !conversationVisible || !selectedId) return;
    const read =
      selectedReplies ??
      (replies[selectedId] ?? []).reduce(
        (latest, turn) => Math.max(latest, turn),
        markers.current.get(selectedMarkerKey) ?? loadReadMarker(sessionStorage, selectedMarkerKey),
      );
    markers.current.set(selectedMarkerKey, read);
    try {
      sessionStorage.setItem(selectedMarkerKey, String(read));
    } catch {
      // Keep in-memory read state when browser storage is unavailable.
    }
  }, [selectedMarkerKey, conversationVisible, selectedId, replies, selectedReplies]);

  const unreadById = useMemo(() => {
    const result: Record<string, number> = {};
    for (const chat of chats) {
      const id = conversationId(chat);
      if (!id || chat.archived) continue;
      if (chatOpen && id === selectedId) {
        result[id] = 0;
        continue;
      }
      const relayOwner = relayChats.find(
        (entry) => conversationId(entry) === id || entry.workers?.includes(id),
      );
      const scope = (relayOwner ? `relay:${relayOwner.conversationId ?? id}` : database) ?? "";
      const key = readMarkerKey(scope, id, summaries.has(id) ? "reply-count" : undefined);
      const read =
        markers.current.get(key) ??
        (typeof sessionStorage === "undefined" ? 0 : loadReadMarker(sessionStorage, key));
      const summary = summaries.get(id);
      result[id] = summary
        ? Math.max(0, summary.count - read)
        : unreadCount(replies[id] ?? [], read);
    }
    return result;
  }, [chats, chatOpen, selectedId, replies, summaries, database, relayChats]);

  const apart = excludeCampaigns ?? campaigns !== undefined;
  const sections = useMemo(() => {
    // A campaign's agents show only on its own card.
    const members = new Set(customAgents.flatMap(({ id, campaign }) => (campaign ? [id] : [])));
    const inside = (chat: OrchestrationChat) =>
      !!chat.campaign || (!!chat.customAgentId && members.has(chat.customAgentId));
    const owners = apart ? chats.filter(inside) : [];
    const theirs = new Set(owners.flatMap((chat) => chat.workers ?? []));
    return buildChatHistorySections({
      chats: owners.length ? chats.filter((chat) => !inside(chat)) : chats,
      runs: theirs.size ? runs.filter((run) => !theirs.has(run.record.id)) : runs,
      loadedProjects,
      customAgents: apart ? customAgents.filter(({ id }) => !members.has(id)) : customAgents,
      selectedId,
      chatOpen,
      database,
      pending: navigation.pending,
      unreadById,
      manageAssistants: assistants !== undefined,
    });
  }, [
    apart,
    chats,
    runs,
    loadedProjects,
    customAgents,
    selectedId,
    chatOpen,
    database,
    navigation.pending,
    unreadById,
    assistants,
  ]);

  const campaignList = useMemo(
    () => campaigns && ((query: string) => campaigns(query, unreadById)),
    [campaigns, unreadById],
  );
  if (!open) return null;
  const label = section === "campaigns" ? "Campaigns history" : "Chat history";
  const content = (
    <Suspense fallback={<div className="chat-history-loading" aria-busy="true" />}>
      <CarbonChatHistory
        section={section}
        sections={sections}
        collapsedGroups={collapsedGroups}
        loadedProjects={loadedProjects ?? []}
        database={database}
        busy={busy}
        navigation={navigation}
        onClose={collapsible?.onClose}
        onOpenProject={onOpenProject}
        onConnectDatabase={onConnectDatabase}
        stayOnPage={stayOnPage}
        idPrefix={idPrefix}
        onConversationActivated={onConversationActivated}
        onNewChatStarted={onNewChatStarted}
        assistants={assistants}
        campaigns={campaignList}
        onCreateCampaign={onCreateCampaign}
      />
    </Suspense>
  );
  if (embedded) {
    return (
      <aside
        ref={railRef}
        className="chat-history-view"
        aria-label={label}
        data-history-section={section}
      >
        {content}
      </aside>
    );
  }
  return (
    <aside
      ref={railRef}
      className="chat-history-rail"
      aria-label={label}
      data-history-section={section}
      data-resizing={resizing || undefined}
      style={{ "--chat-history-width": `${width}px` } as CSSProperties}
    >
      {content}
      <HistoryResizeHandle
        rail={railRef}
        label="Resize chat history"
        width={width}
        onWidth={setWidth}
        onResizing={setResizing}
      />
    </aside>
  );
}

/** The column's right edge, which drags or steps its width (the ARIA window splitter). */
export function HistoryResizeHandle({
  rail,
  label,
  width,
  onWidth,
  onResizing,
}: {
  rail: RefObject<HTMLElement | null>;
  label: string;
  width: number;
  onWidth(width: number): void;
  onResizing(resizing: boolean): void;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: A focusable separator is the ARIA window-splitter pattern; <hr> cannot take focus or keys.
    <div
      role="separator"
      tabIndex={0}
      className="chat-history-resize"
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={minChatHistoryWidth}
      aria-valuemax={maxChatHistoryWidth}
      aria-valuenow={width}
      {...chatHistoryResizeHandlers({
        width,
        rail: () => chatHistoryRailBox(rail.current),
        onWidth,
        onResizing,
      })}
    />
  );
}

/**
 * Reports each choice of a chat in the history before the history acts on it. Returns the
 * function that stops watching.
 */
export function watchTabChoices(
  rail: Pick<EventTarget, "addEventListener" | "removeEventListener">,
  intend: (how: TabIntent | undefined, id: string) => void,
  open: (id: string) => void,
) {
  const listen = (event: Event) => {
    const choice = historyTabChoice(event as MouseEvent);
    if (!choice) return;
    intend(choice.how, choice.id);
    // A middle click selects nothing by itself, so it opens the conversation here.
    if (choice.open) open(choice.id);
  };
  const types = ["click", "dblclick", "auxclick"] as const;
  for (const type of types) rail.addEventListener(type, listen, true);
  return () => {
    for (const type of types) rail.removeEventListener(type, listen, true);
  };
}

/**
 * What a click on a history item asks of the window's tabs: a double-click keeps the chat's tab,
 * a Ctrl, Command or middle click opens it in a new one, and a plain click asks for nothing.
 */
export function historyTabChoice(
  event: Pick<MouseEvent, "type" | "button" | "metaKey" | "ctrlKey" | "composedPath">,
): { how: TabIntent | undefined; id: string; open: boolean } | undefined {
  const item = event
    .composedPath()
    .find(
      (node): node is Element =>
        typeof (node as Element).getAttribute === "function" &&
        (node as Element).getAttribute("data-command-item") === "conversation",
    );
  const id = item?.getAttribute("data-command-item-id");
  if (!id) return undefined;
  if (event.type === "dblclick") return { how: "keep", id, open: false };
  if (event.type === "auxclick")
    return event.button === 1 ? { how: "new", id, open: true } : undefined;
  return { how: event.metaKey || event.ctrlKey ? "new" : undefined, id, open: false };
}
