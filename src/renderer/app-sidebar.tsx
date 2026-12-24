import {
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  type DatabaseMode,
  type DesktopRun,
  type Snapshot as DesktopSnapshot,
  loadedProjects,
} from "../bridge/index.js";
import { ChatHistoryPanel, type ChatHistoryPanelProps } from "./chat-history-panel.js";
import type { NavigationActions } from "./navigation-actions.js";
import { SIDEBAR_ID, toggleDockedNavigation, useNavigationHidden } from "./navigation-dock.js";
import { BackendStatus, ServiceStatus, statusDestinations, statusOpener } from "./page-tabs.js";
import type { ServiceDot } from "./service-status.js";
import type { ShownChat } from "./shown-view.js";
import { type PageId, type PageTabs, type SettingsSectionId, shownPage } from "./tabs.js";

/**
 * What only Chats knows about its chat history: the chat it shows, whether Campaign Home stands
 * over it, the assistant and campaign views it owns, and what a choice of a chat asks of its tabs.
 * Chats publishes these as it renders; the sidebar takes the rest from the app, so a hidden Chats
 * page never renders again just to keep the sidebar current.
 */
export interface SidebarHistoryOwned {
  selectedId: string | undefined;
  home: boolean;
  assistants: ChatHistoryPanelProps["assistants"];
  campaigns: ChatHistoryPanelProps["campaigns"];
  onTabIntent: ChatHistoryPanelProps["onTabIntent"];
}

/** Holds the latest `SidebarHistoryOwned` for the sidebar, which subscribes to it. */
export class SidebarHistoryStore {
  private owned: SidebarHistoryOwned | undefined;
  private readonly listeners = new Set<() => void>();
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly read = () => this.owned;
  publish(owned: SidebarHistoryOwned) {
    this.owned = owned;
    for (const listener of this.listeners) listener();
  }
}

/** The sidebar's store; null where there is no sidebar (a unit test), so Chats shows it inline. */
export const SidebarHistoryContext = createContext<SidebarHistoryStore | null>(null);

/**
 * Hands Chats' part of the chat history to the sidebar after each render. Returns whether a
 * sidebar takes it; without one, Chats renders the history itself.
 */
export function usePublishSidebarHistory(owned: SidebarHistoryOwned): boolean {
  const store = useContext(SidebarHistoryContext);
  const latest = useRef(owned);
  latest.current = owned;
  useLayoutEffect(() => {
    store?.publish(latest.current);
  });
  return store !== null;
}

type SharedHistoryProps = Omit<
  ChatHistoryPanelProps,
  "selectedId" | "assistants" | "campaigns" | "onTabIntent" | "conversationVisible"
>;

const sameEntries = (a: object, b: object) => {
  const left = Object.entries(a);
  return (
    left.length === Object.keys(b).length &&
    left.every(([key, value]) => Object.is(value, (b as Record<string, unknown>)[key]))
  );
};

/**
 * Renders again only when an input changed. `navigation` is a new object on each app render, but
 * its fields (stable actions and pending flags) say whether anything changed.
 */
export function sameHistoryProps(previous: ChatHistoryPanelProps, next: ChatHistoryPanelProps) {
  return Object.keys({ ...previous, ...next }).every((key) => {
    const a = previous[key as keyof ChatHistoryPanelProps];
    const b = next[key as keyof ChatHistoryPanelProps];
    return key === "navigation" && typeof a === "object" && a && typeof b === "object" && b
      ? sameEntries(a, b)
      : Object.is(a, b);
  });
}

const MemoHistory = memo(ChatHistoryPanel, sameHistoryProps);

/** True when two records hold the same values under the same keys. */
function sameRecord(a: object, b: object) {
  return sameEntries(a, b);
}

/** True when two values serialize alike: a fresh snapshot often repeats the same chats and runs. */
function sameJson(a: unknown, b: unknown) {
  return Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Keeps the previous value while `equal` says nothing changed, so the sidebar's history does not
 * render again for a snapshot that repeats what it shows.
 */
function useStable<T>(value: T, equal: (a: T, b: T) => boolean): T {
  const kept = useRef(value);
  if (!Object.is(kept.current, value) && !equal(kept.current, value)) kept.current = value;
  return kept.current;
}

/** The chat history in the sidebar: the app's data, with Chats' part once it has published it. */
function SidebarHistory({
  store,
  shared,
}: {
  store: SidebarHistoryStore;
  shared: SharedHistoryProps;
}) {
  const owned = useSyncExternalStore(store.subscribe, store.read, store.read);
  if (!owned) return null;
  return (
    <MemoHistory
      {...shared}
      selectedId={owned.home ? undefined : owned.selectedId}
      conversationVisible={shared.chatOpen && !shared.navigation.projectPending && !owned.home}
      assistants={owned.assistants}
      campaigns={owned.campaigns}
      onTabIntent={owned.onTabIntent}
    />
  );
}

/**
 * The left sidebar: the chat history, then the backend and service marks and the version at its
 * foot. It is open until the person hides it with the header's panel button, which is the only
 * thing that hides it; a very narrow window shows it over the page instead of beside it.
 */
export function AppSidebar({
  hidden,
  history,
  connected,
  services,
  appVersion,
  database,
  onSelect,
  onSettingsSectionSelect,
}: {
  hidden: boolean;
  /** The chat history's store and the app's part of its data. */
  history?: { store: SidebarHistoryStore; shared: SharedHistoryProps } | undefined;
  connected: boolean | undefined;
  services: readonly ServiceDot[];
  appVersion: string | undefined;
  database: string | null;
  onSelect(id: PageId): void;
  onSettingsSectionSelect(id: SettingsSectionId | null): void;
}) {
  const opens = (to: (typeof statusDestinations)[keyof typeof statusDestinations]) =>
    statusOpener(to, database, { close: () => {}, onSelect, onSettingsSectionSelect });
  return (
    <div id={SIDEBAR_ID} className="app-sidebar" hidden={hidden}>
      <div className="app-sidebar-history">
        {history && <SidebarHistory store={history.store} shared={history.shared} />}
      </div>
      {connected !== undefined && (
        <div className="product-navigation-status">
          <BackendStatus connected={connected} onOpen={opens(statusDestinations.backend)} />
          {services.map((dot) => (
            <ServiceStatus key={dot.id} dot={dot} onOpen={opens(statusDestinations[dot.id])} />
          ))}
        </div>
      )}
      {appVersion && (
        <div className="product-navigation-version" role="note" aria-label="Code60 version">
          {appVersion.startsWith("v") ? appVersion : `v${appVersion}`}
        </div>
      )}
    </div>
  );
}

const noChats: never[] = [];
const noAgents: never[] = [];

/** Custom Assistants live in the chat history, so asking for them shows a hidden sidebar. */
export function revealForAssistants(asked: boolean, hidden: boolean, show: () => void) {
  if (asked && hidden) show();
}

/**
 * Shows a chat, and Chats with it: the sidebar opens projects from any page, so an opened
 * project's chat should not stay behind the page that was showing.
 */
export function showOnChats(show: (key: ShownChat) => void, select: (id: "chat") => void) {
  return (key: ShownChat) => {
    show(key);
    select("chat");
  };
}

interface SidebarInputs {
  splash: boolean;
  tabs: PageTabs;
  snapshot: DesktopSnapshot | undefined;
  runs: readonly DesktopRun[];
  events: ChatHistoryPanelProps["eventsByRun"];
  chatEvents: ChatHistoryPanelProps["eventsByRun"] | undefined;
  database: string | null;
  busy: boolean;
  navigation: NavigationActions;
  connection: { openProjectFolder(): void; connectDatabase(mode: DatabaseMode): void };
  page: Pick<Document, "activeElement" | "getElementById">;
}

/**
 * The app's left sidebar: whether the person hid it, the panel button's toggle, whether it shows
 * now (Mission Control keeps its own history column), and the chat history's store and data.
 */
export function useAppSidebar(inputs: SidebarInputs) {
  const { splash, tabs, snapshot } = inputs;
  const [hidden, setHidden] = useNavigationHidden();
  const store = useMemo(() => new SidebarHistoryStore(), []);
  // The history renders again only when its inputs change, so its callbacks stay put.
  const latest = useRef(inputs.connection);
  latest.current = inputs.connection;
  const actions = useMemo(
    () => ({
      onOpenProject: () => latest.current.openProjectFolder(),
      onConnectDatabase: (mode: DatabaseMode) => latest.current.connectDatabase(mode),
    }),
    [],
  );
  // A snapshot or transcript read that repeats what the history shows keeps its inputs as they
  // were, so the history renders again only for a real change.
  const shared: SharedHistoryProps = {
    chatOpen: tabs.active === "chat",
    chats: useStable(snapshot?.chats ?? noChats, sameJson),
    runs: useStable(inputs.runs, sameJson),
    loadedProjects: useStable(loadedProjects(snapshot ?? {}), sameJson),
    customAgents: useStable(snapshot?.customAgents ?? noAgents, sameJson),
    database: inputs.database,
    eventsByRun: useStable({ ...inputs.events, ...inputs.chatEvents }, sameRecord),
    busy: inputs.busy,
    navigation: inputs.navigation,
    ...actions,
  };
  const asked =
    !splash && (["custom-agents", "assistants"] as const).some((id) => shownPage(tabs) === id);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new ask shows it again.
  useEffect(() => revealForAssistants(asked, hidden, () => setHidden(false)), [asked]);
  return {
    hidden,
    shown: !splash && !hidden && tabs.active !== "mission-control",
    toggle: () => toggleDockedNavigation(hidden, setHidden, inputs.page),
    store,
    history: { store, shared },
  };
}
