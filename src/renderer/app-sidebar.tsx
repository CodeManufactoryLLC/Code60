import {
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type DatabaseMode,
  type DesktopRun,
  type Snapshot as DesktopSnapshot,
  loadedProjects,
} from "../bridge/index.js";
import {
  ChatHistoryPanel,
  type ChatHistoryPanelProps,
  type HistorySection,
} from "./chat-history-panel.js";
import type { NavigationActions } from "./navigation-actions.js";
import { SIDEBAR_ID, toggleDockedNavigation, useNavigationHidden } from "./navigation-dock.js";
import type { NavigationTarget } from "./navigation-tree.js";
import { BackendStatus, ServiceStatus, statusDestinations, statusOpener } from "./page-tabs.js";
import type { PluginProject } from "./plugins/index.js";
import { PrimarySidebar } from "./primary-sidebar.js";
import {
  type PrimarySidebarViewContext,
  type PrimarySidebarViewId,
  primarySidebarViews,
  shownSidebarView,
} from "./primary-sidebar-views.js";
import { ProjectsView, type SidebarProjects } from "./projects-view.js";
import { SidebarRelay } from "./relay-view.js";
import { createFocusRequest, SearchView, type SearchViewProps } from "./search-page.js";
import type { ServiceDot } from "./service-status.js";
import { SettingsSidebar, settingsEntryOf, settingsOpening } from "./settings-sidebar.js";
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
  activeTarget?: { key: string; section: HistorySection } | undefined;
  assistants: ChatHistoryPanelProps["assistants"];
  campaigns: ChatHistoryPanelProps["campaigns"];
  onCreateCampaign?: ChatHistoryPanelProps["onCreateCampaign"];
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
  | "section"
  | "embedded"
  | "selectedId"
  | "assistants"
  | "campaigns"
  | "onCreateCampaign"
  | "onTabIntent"
  | "conversationVisible"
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

/**
 * True when two transcript records hold the same events under the same keys. A transcript read
 * that repeats what is held gives a new array of the same events, which is no change.
 */
export function sameEvents(
  a: ChatHistoryPanelProps["eventsByRun"],
  b: ChatHistoryPanelProps["eventsByRun"],
) {
  const left = Object.entries(a);
  return (
    left.length === Object.keys(b).length &&
    left.every(([key, events]) => {
      const other = b[key];
      return (
        Object.is(events, other) ||
        (other !== undefined &&
          events.length === other.length &&
          events.every((event, index) => Object.is(event, other[index])))
      );
    })
  );
}

/** True when two values serialize alike: a fresh snapshot often repeats the same chats and runs. */
export function sameJson(a: unknown, b: unknown) {
  return Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Keeps the previous value while `equal` says nothing changed, so the sidebar's history does not
 * render again for a snapshot that repeats what it shows.
 */
export function useStable<T>(value: T, equal: (a: T, b: T) => boolean): T {
  const kept = useRef(value);
  if (!Object.is(kept.current, value) && !equal(kept.current, value)) kept.current = value;
  return kept.current;
}

/** The campaign list Chats published last, rendered on its own so it alone follows Chats. */
function PublishedCampaigns({ store, query }: { store: SidebarHistoryStore; query: string }) {
  const owned = useSyncExternalStore(store.subscribe, store.read, store.read);
  return owned?.campaigns?.(query) ?? null;
}

/**
 * Chats gives the sidebar new callbacks, and a new campaign list function, each time it renders.
 * These stand in for them and always call the latest, so the history renders again only when
 * what it shows changes. The campaign list follows Chats by itself (`PublishedCampaigns`).
 */
export function useOwnedForwarders(store: SidebarHistoryStore, owned: SidebarHistoryOwned) {
  const latest = useRef(owned);
  latest.current = owned;
  const assistants = owned.assistants !== undefined;
  const pending = owned.assistants?.pending === true;
  const forwarded = useMemo(
    () =>
      assistants
        ? {
            pending,
            create: () => latest.current.assistants?.create(),
            createIn: (...args: Parameters<NonNullable<typeof owned.assistants>["createIn"]>) =>
              latest.current.assistants?.createIn(...args),
            run: (...args: Parameters<NonNullable<typeof owned.assistants>["run"]>) =>
              latest.current.assistants?.run(...args),
          }
        : undefined,
    [assistants, pending],
  );
  const campaigns = owned.campaigns !== undefined;
  const list = useMemo(
    () =>
      campaigns ? (query: string) => <PublishedCampaigns store={store} query={query} /> : undefined,
    [campaigns, store],
  );
  const createCampaign = owned.onCreateCampaign !== undefined;
  const onCreateCampaign = useMemo(
    () => (createCampaign ? () => latest.current.onCreateCampaign?.() : undefined),
    [createCampaign],
  );
  const tabIntent = owned.onTabIntent !== undefined;
  const onTabIntent = useMemo(
    () =>
      tabIntent
        ? (...args: Parameters<NonNullable<typeof owned.onTabIntent>>) =>
            latest.current.onTabIntent?.(...args)
        : undefined,
    [tabIntent],
  );
  return { assistants: forwarded, campaigns: list, onCreateCampaign, onTabIntent };
}

/**
 * One section of the chat history in the sidebar: the app's data, with Chats' part once it has
 * published it. Chat History and Campaigns are each a Primary Sidebar view of their own section.
 */
const SidebarHistory = memo(function SidebarHistory({
  store,
  shared,
  section,
}: {
  store: SidebarHistoryStore;
  shared: SharedHistoryProps;
  section: HistorySection;
}) {
  const owned = useSyncExternalStore(store.subscribe, store.read, store.read);
  if (!owned) return null;
  return <OwnedHistory store={store} shared={shared} owned={owned} section={section} />;
});

function OwnedHistory({
  store,
  shared,
  owned,
  section,
}: {
  store: SidebarHistoryStore;
  shared: SharedHistoryProps;
  owned: SidebarHistoryOwned;
  section: HistorySection;
}) {
  const forwarded = useOwnedForwarders(store, owned);
  return (
    <MemoHistory
      {...shared}
      section={section}
      embedded
      selectedId={owned.home ? undefined : owned.selectedId}
      conversationVisible={shared.chatOpen && !shared.navigation.projectPending && !owned.home}
      {...forwarded}
    />
  );
}

/**
 * The Search view in the sidebar renders again only when its own inputs change, not each time
 * the sidebar does for another view (the chat history on a new snapshot, say).
 */
const SidebarSearchView = memo(SearchView);

/** True once Chats has published its part of the history; re-renders only when that changes. */
const published = (store: SidebarHistoryStore) => () => store.read() !== undefined;

/**
 * The Primary Sidebar's views, once Chats has published its part of the history: until then the
 * sidebar shows nothing, as Chats has not decided what its history shows.
 */
const SidebarViews = memo(function SidebarViews({
  history,
  projects,
  search,
  view,
  database,
  settings,
}: {
  history: { store: SidebarHistoryStore; shared: SharedHistoryProps };
  projects: SidebarProjects;
  search: SidebarSearch | undefined;
  view: PrimarySidebarViewId;
  database: string | null;
  settings: SidebarSettings | undefined;
}) {
  const read = useMemo(() => published(history.store), [history.store]);
  const ready = useSyncExternalStore(history.store.subscribe, read, read);
  const context = useMemo<PrimarySidebarViewContext>(
    () => ({
      history: (section) => (
        <SidebarHistory store={history.store} shared={history.shared} section={section} />
      ),
      projects: () => <ProjectsView projects={projects} />,
      search: () => search && <SidebarSearchView key={search.key} {...search.props} />,
      relay: () => <SidebarRelay />,
      settings: () => (
        <SettingsSidebar
          database={database}
          shown={settings?.shown}
          onOpen={settings?.onOpen ?? ignoreOpen}
        />
      ),
    }),
    [history, projects, search, database, settings?.shown, settings?.onOpen],
  );
  if (!ready) return null;
  return (
    <PrimarySidebar
      active={shownSidebarView(view, database)}
      views={primarySidebarViews}
      context={context}
    />
  );
});

const ignoreOpen = () => {};

/** What the Settings view needs: the entry whose page shows, and how an entry opens. */
interface SidebarSettings {
  shown: string | undefined;
  onOpen(target: NavigationTarget): void;
}

/**
 * The left sidebar: the Primary Sidebar, showing the view the Activity Bar chose, then the
 * backend and service marks and the version at its foot. It is open until the person hides it
 * with the header's panel button, which is the only thing that hides it; a very narrow window
 * shows it over the page instead of beside it. Hiding it keeps every view as it was.
 */
const noProjects: SidebarProjects = { list: [], shown: undefined, open: () => {} };

/** The Search view's inputs; `key` names the database it searches, so a new one starts afresh. */
export interface SidebarSearch {
  key: string;
  props: SearchViewProps;
}

export const AppSidebar = memo(function AppSidebar({
  hidden,
  view = "chats",
  history,
  projects = noProjects,
  search,
  settings,
  connected,
  services,
  appVersion,
  database,
  onSelect,
  onSettingsSectionSelect,
}: {
  hidden: boolean;
  /** The Primary Sidebar view the Activity Bar chose. */
  view?: PrimarySidebarViewId | undefined;
  /** The chat history's store and the app's part of its data. */
  history?: { store: SidebarHistoryStore; shared: SharedHistoryProps } | undefined;
  /** The Projects view's list, and what choosing a project does. */
  projects?: SidebarProjects | undefined;
  /** The Search view's inputs, stable while what it shows is unchanged. */
  search?: SidebarSearch | undefined;
  /** The Settings view's shown entry and opener. */
  settings?: SidebarSettings | undefined;
  connected: boolean | undefined;
  services: readonly ServiceDot[];
  appVersion: string | undefined;
  database: string | null;
  onSelect(id: PageId): void;
  onSettingsSectionSelect(id: SettingsSectionId | null): void;
}) {
  return (
    <div id={SIDEBAR_ID} className="app-sidebar" hidden={hidden}>
      <div className="app-sidebar-history">
        {history && (
          <SidebarViews
            history={history}
            projects={projects}
            search={search}
            view={view}
            database={database}
            settings={settings}
          />
        )}
      </div>
      {connected !== undefined && (
        <SidebarStatus
          connected={connected}
          services={services}
          database={database}
          onSelect={onSelect}
          onSettingsSectionSelect={onSettingsSectionSelect}
        />
      )}
      {appVersion && (
        <div className="product-navigation-version" role="note" aria-label="Code60 version">
          {appVersion.startsWith("v") ? appVersion : `v${appVersion}`}
        </div>
      )}
    </div>
  );
});

/** The backend and service marks; they render again only when one of them changes. */
const SidebarStatus = memo(function SidebarStatus({
  connected,
  services,
  database,
  onSelect,
  onSettingsSectionSelect,
}: {
  connected: boolean;
  services: readonly ServiceDot[];
  database: string | null;
  onSelect(id: PageId): void;
  onSettingsSectionSelect(id: SettingsSectionId | null): void;
}) {
  const opens = (to: (typeof statusDestinations)[keyof typeof statusDestinations]) =>
    statusOpener(to, database, { close: () => {}, onSelect, onSettingsSectionSelect });
  return (
    <div className="product-navigation-status">
      <BackendStatus connected={connected} onOpen={opens(statusDestinations.backend)} />
      {services.map((dot) => (
        <ServiceStatus key={dot.id} dot={dot} onOpen={opens(statusDestinations[dot.id])} />
      ))}
    </div>
  );
});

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
  /** The Settings section on show, while Settings shows. */
  settingsSection?: SettingsSectionId | null | undefined;
  /** Rises with each page request, so a link to the page already on show is noticed. */
  pageRequests?: number | undefined;
  snapshot: DesktopSnapshot | undefined;
  runs: readonly DesktopRun[];
  events: ChatHistoryPanelProps["eventsByRun"];
  chatEvents: ChatHistoryPanelProps["eventsByRun"] | undefined;
  database: string | null;
  busy: boolean;
  navigation: NavigationActions;
  connection: { openProjectSelector(): void; connectDatabase(mode: DatabaseMode): void };
  page: Pick<Document, "activeElement" | "getElementById">;
  /** Every known project, for the Projects view. */
  projects: readonly PluginProject[];
  /** The stored ID of the project the Projects page shows (`shownProjectId`). */
  shownProject: string | undefined;
  onSelect(id: PageId): void;
  onSettingsSectionSelect(id: SettingsSectionId | null): void;
  /** Shows a project's page, which opens or reuses its tab. */
  onProjectSelect(id: string): void;
}

/**
 * Decides whether a newly shown conversation or Campaign Home should switch the sidebar between
 * normal Chats and Campaigns. Manual clicks on the activity bar icons stay put until the active
 * conversation or Campaign Home actually changes to a different target.
 */
export function nextSectionForTarget(
  previousKey: string | undefined,
  target: { key: string; section: HistorySection } | undefined,
): { key: string | undefined; section?: HistorySection } {
  if (!target) return { key: previousKey };
  if (previousKey === undefined) {
    return target.section === "campaigns"
      ? { key: target.key, section: "campaigns" }
      : { key: target.key };
  }
  if (target.key === previousKey) return { key: previousKey };
  return { key: target.key, section: target.section };
}

/**
 * The view the sidebar shows once Chats shows another target: Search stays, so its results stay
 * in the sidebar while they open, and so does Relay, which sits beside any page; every other view
 * follows the target to its history section.
 */
const keptOnTarget: readonly PrimarySidebarViewId[] = ["search", "relay"];
function viewForTarget(
  current: PrimarySidebarViewId,
  section: HistorySection,
): PrimarySidebarViewId {
  return keptOnTarget.includes(current) ? current : section;
}

/**
 * The app's left sidebar: whether the person hid it, the panel button's toggle, which Primary
 * Sidebar view the Activity Bar chose, whether it shows now (Mission Control keeps its own
 * history column), and the chat history's store and data.
 */
export function useAppSidebar(inputs: SidebarInputs) {
  const { splash, tabs, snapshot } = inputs;
  const [hidden, setHidden] = useNavigationHidden();
  const [view, setView] = useState<PrimarySidebarViewId>("chats");
  // Goes up each time Search is asked for, which puts the cursor in its field.
  const [searchFocus] = useState(createFocusRequest);
  const [overMission, setOverMission] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another page ends the ask.
  useEffect(() => setOverMission(false), [tabs.active]);
  const store = useMemo(() => new SidebarHistoryStore(), []);
  const previousTarget = useRef<string | undefined>(undefined);
  useEffect(() => {
    const sync = () => {
      const next = nextSectionForTarget(previousTarget.current, store.read()?.activeTarget);
      previousTarget.current = next.key;
      const section = next.section;
      if (section) setView((current) => viewForTarget(current, section));
    };
    sync();
    return store.subscribe(sync);
  }, [store]);
  // The history renders again only when its inputs change, so its callbacks stay put.
  const latest = useRef(inputs);
  latest.current = inputs;
  const latestHidden = useRef(hidden);
  latestHidden.current = hidden;
  const actions = useMemo(
    () => ({
      onOpenProject: () => latest.current.connection.openProjectSelector(),
      onConnectDatabase: (mode: DatabaseMode) => latest.current.connection.connectDatabase(mode),
    }),
    [],
  );
  // The sidebar renders again only when what it shows changes, so its page openers stay put too.
  const openers = useMemo(
    () => ({
      onSelect: (id: PageId) => latest.current.onSelect(id),
      onSettingsSectionSelect: (id: SettingsSectionId | null) =>
        latest.current.onSettingsSectionSelect(id),
      /**
       * Shows a view. Chat History and Campaigns show Chats with it; Search changes only the
       * sidebar and puts the cursor in its field.
       */
      selectView: (next: PrimarySidebarViewId) => {
        setView(next);
        // Mission Control keeps its own history column, so the sidebar steps aside there until
        // the person asks for one of its views.
        if (latest.current.tabs.active === "mission-control") setOverMission(true);
        if (latestHidden.current) setHidden(false);
        // A list of places to go (Projects, Search, Settings) changes the sidebar and opens no tab.
        if (!primarySidebarViews[next].leavesTab) latest.current.onSelect("chat");
        if (next === "search") searchFocus.ask();
      },
      openSetting: (target: NavigationTarget) => void latest.current.navigation.open(target),
      /** The tab strip is about to show this page tab: the sidebar stays on its view. */
      keepViewFor: (page: PageId, section: SettingsSectionId | null) => {
        kept.current = settingsOpening(page, section);
      },
      openProject: (id: string) => latest.current.onProjectSelect(id),
    }),
    [setHidden, searchFocus],
  );
  // A Settings page shown from anywhere (a link in Commands, an alert, Search, a status mark or a
  // retired page id) shows the Settings list beside it. Settings with no page of its own shows
  // only that list, so it also shows a hidden sidebar. A choice in the tab strip is not a link:
  // it shows its tab and leaves the sidebar on the view it shows (`keepViewFor`). Each page
  // request runs this again, so a link to the Settings page already on show still shows the list,
  // and a hold from the tab strip lasts only for the request it was made for.
  const section = inputs.settingsSection ?? null;
  const closed = splash || tabs.empty;
  const settingsShown = closed ? undefined : settingsEntryOf(tabs.active, section);
  const settingsOpened = closed ? undefined : settingsOpening(tabs.active, section);
  const kept = useRef<string | undefined>(undefined);
  // Mission Control keeps its own column and the sidebar steps aside there, so opening it from a
  // link leaves the view the sidebar will show again elsewhere.
  const besideMission = tabs.active === "mission-control";
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a newly shown Settings page moves the sidebar.
  useEffect(() => {
    const held = kept.current;
    kept.current = undefined;
    if (settingsOpened === undefined || held === settingsOpened || besideMission) return;
    setView("settings");
    if (settingsOpened === "settings" && latestHidden.current) setHidden(false);
  }, [settingsOpened, inputs.pageRequests]);
  const settings = useMemo(
    () => ({ shown: settingsShown, onOpen: openers.openSetting }),
    [settingsShown, openers],
  );
  // A snapshot or transcript read that repeats what the history shows keeps its inputs as they
  // were, so the history renders again only for a real change.
  const fresh: SharedHistoryProps = {
    excludeCampaigns: true,
    chatOpen: tabs.active === "chat",
    chats: useStable(snapshot?.chats ?? noChats, sameJson),
    runs: useStable(inputs.runs, sameJson),
    loadedProjects: useStable(loadedProjects(snapshot ?? {}), sameJson),
    customAgents: useStable(snapshot?.customAgents ?? noAgents, sameJson),
    database: inputs.database,
    eventsByRun: useStable({ ...inputs.events, ...inputs.chatEvents }, sameEvents),
    busy: inputs.busy,
    navigation: inputs.navigation,
    ...actions,
  };
  // `navigation` is a new object on each app render; its fields say whether it changed.
  const shared = useStable(fresh, (a, b) =>
    sameHistoryProps(a as ChatHistoryPanelProps, b as ChatHistoryPanelProps),
  );
  const history = useMemo(() => ({ store, shared }), [store, shared]);
  const projectList = useStable(inputs.projects, sameJson);
  const onProjects = !splash && !tabs.empty && tabs.active === "projects";
  const shownProject = onProjects ? inputs.shownProject : undefined;
  const { openProject } = openers;
  const projects = useMemo<SidebarProjects>(
    () => ({ list: projectList, shown: shownProject, open: openProject }),
    [projectList, shownProject, openProject],
  );
  // However the Projects page opened (Commands, an alert, a saved destination), the sidebar
  // shows the project list beside it.
  useEffect(() => {
    if (onProjects) setView("projects");
  }, [onProjects]);
  const asked =
    !splash && (["custom-agents", "assistants"] as const).some((id) => shownPage(tabs) === id);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new ask shows it again.
  useEffect(() => {
    revealForAssistants(asked, hidden, () => setHidden(false));
    if (asked) setView("chats");
  }, [asked]);
  return {
    hidden,
    view: shownSidebarView(view, inputs.database),
    searchFocus,
    shown: !splash && !hidden && (tabs.active !== "mission-control" || overMission),
    toggle: () => toggleDockedNavigation(hidden, setHidden, inputs.page),
    store,
    history,
    projects,
    settings,
    ...openers,
  };
}
