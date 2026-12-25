import {
  type CSSProperties,
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type {
  CustomAgentSummary,
  DesktopRun,
  OpenProject,
  OrchestrationChat,
} from "../bridge/index.js";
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
import { conversationId } from "./chats.js";
import type { NavigationActions } from "./navigation-actions.js";
import { showsUnread, type UnreadStore, unreadKey, unreadStore } from "./unread.js";

const CarbonChatHistory = lazy(() => import("./carbon-chat-history.js"));
const noUnread: Readonly<Record<string, boolean>> = {};

export interface ChatHistoryPanelProps {
  /** History stays visible on Chats. Mission Control can collapse its copy. */
  collapsible?: { open: boolean; onClose(): void };
  chatOpen: boolean;
  chats: readonly OrchestrationChat[];
  runs: readonly DesktopRun[];
  loadedProjects: readonly OpenProject[] | undefined;
  customAgents: readonly CustomAgentSummary[];
  selectedId: string | undefined;
  database: string | null;
  busy?: boolean;
  navigation: NavigationActions;
  onOpenProject(): void;
  onConnectDatabase(mode: import("../bridge/index.js").DatabaseMode): void;
  stayOnPage?: boolean;
  idPrefix?: string;
  onConversationActivated?: (item: ChatHistoryItem) => void;
  onNewChatStarted?: () => void;
  /** Custom Assistants are created and changed in this history. */
  assistants?: AssistantManager | undefined;
  /** Campaigns above the other chats, for the search text. Their chats show only there. */
  campaigns?: ((query: string) => ReactNode) | undefined;
  /** What a choice of a chat asks of the window's tabs; undefined for a plain choice. */
  onTabIntent?: ((how: TabIntent | undefined, id: string) => void) | undefined;
  /** Where the rows' unread dots come from; the window's store unless a test gives one. */
  unread?: UnreadStore | undefined;
}

export function ChatHistoryPanel({
  collapsible,
  chatOpen,
  chats,
  runs,
  loadedProjects,
  customAgents,
  selectedId,
  database,
  busy,
  navigation,
  onOpenProject,
  onConnectDatabase,
  stayOnPage = false,
  idPrefix,
  onConversationActivated,
  onNewChatStarted,
  assistants,
  campaigns,
  onTabIntent,
  unread = unreadStore,
}: ChatHistoryPanelProps) {
  const open = collapsible?.open ?? true;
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
  const unreadById = useUnreadById(chats, unread);

  const apart = campaigns !== undefined;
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

  if (!open) return null;
  return (
    <aside
      ref={railRef}
      className="chat-history-rail"
      aria-label="Chat history"
      data-resizing={resizing || undefined}
      style={{ "--chat-history-width": `${width}px` } as CSSProperties}
    >
      <Suspense fallback={<div className="chat-history-loading" aria-busy="true" />}>
        <CarbonChatHistory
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
          campaigns={campaigns}
        />
      </Suspense>
      {/* biome-ignore lint/a11y/useSemanticElements: A focusable separator is the ARIA window-splitter pattern; <hr> cannot take focus or keys. */}
      <div
        role="separator"
        tabIndex={0}
        className="chat-history-resize"
        aria-label="Resize chat history"
        aria-orientation="vertical"
        aria-valuemin={minChatHistoryWidth}
        aria-valuemax={maxChatHistoryWidth}
        aria-valuenow={width}
        {...chatHistoryResizeHandlers({
          width,
          rail: () => chatHistoryRailBox(railRef.current),
          onWidth: setWidth,
          onResizing: setResizing,
        })}
      />
    </aside>
  );
}

/**
 * Which chats show the unread dot, by conversation id. The history renders again only when a dot
 * appears or clears, or the chats change; the same dots keep the same object.
 */
export function useUnreadById(
  chats: readonly OrchestrationChat[],
  store: UnreadStore,
): Readonly<Record<string, boolean>> {
  const version = useSyncExternalStore(store.subscribe, store.version, store.version);
  const kept = useRef(noUnread);
  return useMemo(() => {
    const next = unreadDots(chats, store, version);
    if (sameDots(kept.current, next)) return kept.current;
    kept.current = next;
    return next;
  }, [chats, store, version]);
}

/** The chats whose rows show the dot now. `version` only says when to ask again. */
export function unreadDots(
  chats: readonly OrchestrationChat[],
  store: Pick<UnreadStore, "unread">,
  _version?: number,
): Readonly<Record<string, boolean>> {
  let result: Record<string, boolean> | undefined;
  for (const chat of chats) {
    const id = conversationId(chat);
    const key = unreadKey(chat);
    if (!id || !key || chat.archived || !showsUnread(chat) || !store.unread(key)) continue;
    result ??= {};
    result[id] = true;
  }
  return result ?? noUnread;
}

function sameDots(a: Readonly<Record<string, boolean>>, b: Readonly<Record<string, boolean>>) {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => b[key] === true);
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
