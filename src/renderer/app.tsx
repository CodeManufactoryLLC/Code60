import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type Action,
  type AlertRecord,
  type ApplicationClient,
  availableCommands,
  type DesktopRun,
  emptyUserKeymap,
  loadedProjects,
  recentProjects,
  storedProjects,
  type UserKeymap,
} from "../bridge/index.js";
import { AgentSetupWizard } from "./agent-setup.js";
import { useAlertLink, useAlerts } from "./alerts.js";
import { useAppActions } from "./app-actions.js";
import { appCommands } from "./app-commands.js";
import { AppDialogs } from "./app-dialogs.js";
import { AppFooter } from "./app-footer.js";
import { AppMenus } from "./app-menus.js";
import { useBackgroundFailure, useErrorToast, withNotification } from "./app-notifications.js";
import { AppPages } from "./app-pages.js";
import type { useAppPreferences } from "./app-preferences.js";
import { AppSidebar, SidebarHistoryContext, showOnChats, useAppSidebar } from "./app-sidebar.js";
import { AskStore, AskStoreContext, useAskState } from "./ask-store.js";
import { shownChatKey as sidecarChatKey } from "./campaigns/campaign-home-opens.js";
import { displayedPageTab, pageTabTarget } from "./chat-tabs.js";
import { builtinRelayId, conversationId, projectChat } from "./chats.js";
import { definitionMap } from "./command-registry.js";
import { useConversationOpens } from "./conversation-opens.js";
import { bindDatabaseWrites } from "./database-api.js";
import { DatabaseNotice } from "./database-notice.js";
import { useDesktopSnapshot } from "./desktop-snapshot.js";
import { errorMessage } from "./error-message.js";
import { useHistoryNavigation } from "./history-navigation.js";
import { focusedItem, ItemCommandRegistry, ItemCommandsContext } from "./item-commands.js";
import {
  buildKeymap,
  desktopApp,
  KeymapContext,
  KeymapStoreContext,
  PendingShortcut,
  shortcutPlatform,
  useKeyboardShortcuts,
} from "./keymap.js";
import { useKnowledgeNavigation } from "./knowledge-report.js";
import { pageAvailable, type RenderedPageId } from "./navigation.js";
import { useNavigationActions } from "./navigation-actions.js";
import { focusNavigation } from "./navigation-focus.js";
import { isNavigationHome, sidebarPageElementId } from "./navigation-tree.js";
import { OpenChatContext, OpenPageContext } from "./open-page.js";
import type { Command } from "./overlays.js";
import { CommandPalette, type ToastMessage, Toasts, type ToastTone, Tooltips } from "./overlays.js";
import { PageTabBar } from "./page-tabs.js";
import { useProjectConnection } from "./project-connection.js";
import { type ProjectRequest, ProjectSelectorContext } from "./project-selector.js";
import { useProjectWorkspace } from "./project-workspace.js";
import { useListedProjectOpen, useProjectPage } from "./projects-view.js";
import { useProviderManagement } from "./provider-management.js";
import { RelayViewContext } from "./relay-view.js";
import { useRelayView, useRelayViewState, watchedRelay } from "./relay-view-state.js";
import { resumeFallback, useResumeDestination } from "./resume-destination.js";
import { bindRunProjects } from "./run-project.js";
import { useScopeLifetime } from "./scope-lifetime.js";
import { useScopedDetails } from "./scoped-details.js";
import { useServiceDots } from "./service-status.js";
import { createSessionCommands } from "./session-commands.js";
import { requestSettingsSection } from "./settings-request.js";
import {
  shortcutCommands,
  visibleComposerInput,
  visibleStopButton,
  withShortcutLabels,
} from "./shortcut-commands.js";
import { ShortcutReference } from "./shortcut-reference.js";
import {
  createKeymapStore,
  createShortcutRunner,
  keymapDefinitions,
  keymapReadFailed,
  paletteCommandList,
  savedCommandsKey,
  shortcutScopes,
  watchKeymap,
} from "./shortcut-runner.js";
import { ShowChatContext, type ShownChat, useShownView } from "./shown-view.js";
import { useMainAreaTabs, useShowSidebarPage, useSidebarSearch } from "./sidebar-search.js";
import { useSidecarVisibility } from "./sidecar-visibility.js";
import { hasOrchestrationProvider } from "./snapshot-state.js";
import { Splash } from "./splash.js";
import { useSplashEntry } from "./splash-entry.js";
import { initialTabs, openedTabs, type SettingsSectionId, shownPage, updateTabs } from "./tabs.js";
import { selectedTerminalSource } from "./terminal-source.js";
import { everyProjectHistory } from "./transcripts.js";
import { useUpdateNotice, useUpdates } from "./updates.js";
import { knownChats, type MainTabArea, useMainTabs } from "./work-area-tabs.js";

export function App({
  api: transport,
  preferences,
  connected,
  backendControls,
}: {
  api: ApplicationClient;
  preferences: ReturnType<typeof useAppPreferences>;
  connected?: boolean;
  backendControls?: ReactNode;
}) {
  const [error, setError] = useState("");
  // Live views fail again on every resubscription; the same failure is toasted once (#615).
  const backgroundFailure = useBackgroundFailure(setError);
  const { state: appState, accept } = useDesktopSnapshot(transport, backgroundFailure);
  const [detailWorkerId, setDetailWorkerId] = useState<string>();
  // A page that is a Primary Sidebar view (Search) shows that view instead (below).
  const mainArea = useMainAreaTabs(initialTabs);
  const { tabs: ownTabs, setTabs } = mainArea;
  const appDatabase = appState?.snapshot.database ?? null;
  // Home opens Chats once a database is connected (`openedPage`).
  const tabs = useMemo(() => openedTabs(ownTabs, appDatabase), [ownTabs, appDatabase]);
  const projectNavigationPending = useRef(false);
  // The chat this window shows is its own choice, not a selection held by the backend.
  const [shownChatKey, setShownChat] = useState<ShownChat>();
  const {
    opens: conversationOpens,
    openedChat,
    openedFromStrip,
    strip: stripOpens,
    countOpen,
    showChat,
  } = useConversationOpens(setShownChat);
  // The project this window showed last, which Relay's chats keep showing.
  const lastProject = useRef<string>(undefined);
  const ask = useMemo(() => new AskStore(), []);
  const askState = useAskState(ask);
  const relay = useRelayViewState();
  const state = useShownView(
    useScopedDetails(
      transport,
      appState,
      backgroundFailure,
      detailWorkerId,
      !isNavigationHome(tabs.active) && !projectNavigationPending.current,
      shownChatKey,
      lastProject.current,
      // Sessions, Worktrees, Events and Messages list every loaded project's details.
      tabs.active === "sessions" || tabs.active === "worktrees" || everyProjectHistory(tabs.active),
      // The Relay view shows Relay beside any page, so Relay's details stream once it has shown.
      watchedRelay(relay, appState?.snapshot.chats ?? []),
    ),
    shownChatKey,
    lastProject,
  );
  const snapshot = state?.snapshot;
  const backendReady = snapshot !== undefined;
  const updates = useUpdates(transport, snapshot?.versions.code60);
  const runs = useRef(snapshot?.runs);
  runs.current = snapshot?.runs;
  const api = useMemo(
    () =>
      bindRunProjects(bindDatabaseWrites(transport, snapshot?.databaseEpoch), () => runs.current),
    [transport, snapshot?.databaseEpoch],
  );
  const providerManagement = useProviderManagement(api, snapshot);

  const [palette, setPalette] = useState(false);
  /** The item that had focus when the palette opened; its actions come first (plan 4.3). */
  const [paletteItem, setPaletteItem] = useState<{ kind: string; id: string }>();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [userKeymap, setUserKeymap] = useState<UserKeymap>(emptyUserKeymap);
  const [keymapRead, setKeymapRead] = useState<{ loaded: boolean; error: string | null }>({
    loaded: false,
    error: null,
  });
  const [keymapAttempt, setKeymapAttempt] = useState(0);
  const keyEnvironment = useMemo(
    () => ({ platform: shortcutPlatform(), desktop: desktopApp() }),
    [],
  );
  // Saved Commands are bindable too. Snapshots arrive often, so the definitions follow the
  // commands' identity, not each snapshot object.
  const savedKey = savedCommandsKey(availableCommands(snapshot?.commands ?? []));
  const definitions = useMemo(() => keymapDefinitions(savedKey), [savedKey]);
  const keymap = useMemo(
    () => buildKeymap(definitions, userKeymap, keyEnvironment.platform, keyEnvironment.desktop),
    [definitions, userKeymap, keyEnvironment],
  );
  const itemCommands = useMemo(() => new ItemCommandRegistry(), []);
  const keymapStore = useMemo(
    () =>
      createKeymapStore(
        keymapRead,
        (user) => transport.saveKeybindings(user),
        setUserKeymap,
        () => setKeymapAttempt((count) => count + 1),
      ),
    [keymapRead, transport],
  );
  const [notifications, setNotifications] = useState<ToastMessage[]>([]);
  const notificationId = useRef(0);
  const notify = (text: string, tone: ToastTone = "success", action?: ToastMessage["action"]) =>
    setNotifications((current) =>
      withNotification(current, { id: ++notificationId.current, text, tone, action }),
    );
  const dismissNotification = useCallback(
    (id: number) => setNotifications((current) => current.filter((item) => item.id !== id)),
    [],
  );
  const { busy, attempt, setBusy } = useAppActions(setError);
  const { theme, setTheme } = preferences;
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId | null>(null);
  // The person's choice is window-wide; Code60's own first-visit opening is for one chat alone.
  const sidecarVisibility = useSidecarVisibility();
  const [sidecarAvailable, setSidecarAvailable] = useState(false);
  const handleSidecarOpenChange = sidecarVisibility.change;
  const windowSidecarOpen = sidecarVisibility.open;
  const toggleSidecar = useCallback(() => {
    const sidecarElement =
      typeof document !== "undefined" ? document.getElementById("chat-sidecar") : null;
    const shownNow = sidecarElement
      ? !sidecarElement.hidden && getComputedStyle(sidecarElement).display !== "none"
      : windowSidecarOpen;
    handleSidecarOpenChange(!shownNow);
  }, [windowSidecarOpen, handleSidecarOpenChange]);
  const { splash, splashReady, setSetupOpen, enterApp, returnSplash } = useSplashEntry(snapshot);
  const alerts = useAlerts(transport, !splash && connected !== false);
  const services = useServiceDots(transport, !splash && connected !== undefined, connected);
  const returnToSplash = () => {
    returnSplash();
    setError("");
  };
  const updateNotice = useUpdateNotice(updates.state, !splash && !busy);
  // Counts page requests, so the Primary Sidebar can follow a link to the page already on show.
  const [pageRequests, setPageRequests] = useState(0);
  const settingsRequest = { setSettingsSection, setPageRequests, setTabs };
  const openUpdates = () => {
    // A link, like selectPage: the sidebar shows the Settings list even if Updates already shows.
    requestSettingsSection(settingsRequest, "updates", "select");
    requestAnimationFrame(() =>
      document.getElementById("app-updates")?.scrollIntoView({ block: "center" }),
    );
  };
  const orchestratorConfigured = hasOrchestrationProvider(snapshot);
  const database = snapshot?.database ?? null;
  const databaseScope = useScopeLifetime(
    JSON.stringify(["database", database, state?.databaseGeneration ?? 0]),
  );
  const directory = snapshot?.directory;
  const {
    project,
    workerId,
    fileBrowser,
    transcripts,
    selectWorker,
    showProject,
    openChat,
    fileAction,
    browseFiles,
    resume,
    openReview,
    reviewRun,
  } = useProjectWorkspace({
    api,
    state,
    tabs,
    splash,
    setTabs,
    setError,
    notify,
    setBusy,
    onWorkerSelection: setDetailWorkerId,
    navigationPending: projectNavigationPending.current,
    onChatNavigation: (request) => history.expectChat(request),
    onShowChat: showChat,
    onOpenConversation: countOpen,
    sidecarOpen: sidecarVisibility.open,
    sidecarRevealedFor: sidecarVisibility.revealedFor,
    onSidecarOpenChange: handleSidecarOpenChange,
  });
  // The Sidecar of the chat on show, by the key Code60 opens it for (the Campaign Manager's).
  const sidecarKey = sidecarChatKey(snapshot?.chat, workerId);
  const sidecarOpen = sidecarVisibility.shownFor(sidecarKey);
  const mobileSidecarExplicit = sidecarVisibility.mobileExplicitFor(sidecarKey);
  // The Project Selector belongs to the database it was opened for.
  const [projectRequest, setProjectRequest] = useState<{
    database: string;
    request: ProjectRequest;
  }>();
  const selectProject = useCallback(
    (request: ProjectRequest = {}) => {
      if (!database) return;
      setError("");
      setProjectRequest({ database, request });
    },
    [database],
  );
  // App-wide failures are reported where the user is: an error toast, unless the start screen or
  // a project dialog is showing, which display the error themselves.
  const shownRequest = projectRequest?.database === database ? projectRequest?.request : undefined;
  const appDialogOpen = Boolean(project.setup || shownRequest);
  useErrorToast(error, setError, splash || appDialogOpen, notify);
  const { scope, selected, setSelected, setSetup, setWorktreeMenu, setPollMenu, setMenu } = project;
  const databaseLoaded = snapshot !== undefined;
  useEffect(() => {
    if (!databaseLoaded || database) return;
    setTabs((current) =>
      pageAvailable(current.active, database)
        ? current
        : updateTabs(current, { type: "select", id: "chat" }),
    );
  }, [database, databaseLoaded, setTabs]);
  const shown = shownPage(tabs);
  useKnowledgeNavigation(transport, {
    page: shown,
    settingsSection,
    splash,
    workerId,
    theme,
  });
  const navigationRuns = useMemo(
    () => [
      ...new Map(
        [
          ...Object.values(state?.projectViews ?? {}).flatMap((view) => view.runs),
          ...(snapshot?.runs ?? []),
        ].map((run) => [run.record.id, run]),
      ).values(),
    ],
    [state?.projectViews, snapshot?.runs],
  );
  // The Sessions page selects runs of any project.
  const run = navigationRuns.find((item) => item.record.id === selected);
  const navigationSelectedId = workerId ?? (snapshot && conversationId(snapshot.chat));
  const selectPage = (id: import("./navigation.js").PageId) => {
    setPageRequests((count) => count + 1);
    setMenu(undefined);
    setPollMenu(undefined);
    setWorktreeMenu(undefined);
    setTabs((current) => updateTabs(current, { type: "select", id }));
  };
  const navigation = useNavigationActions({
    onProjectPending: (pending) => {
      projectNavigationPending.current = pending;
    },
    api,
    tabs,
    database,
    databaseEpoch: snapshot?.databaseEpoch,
    projects: loadedProjects(snapshot ?? {}),
    chats: snapshot?.chats ?? [],
    runs: navigationRuns,
    selectedId: navigationSelectedId,
    onPage: selectPage,
    onSection: setSettingsSection,
    selectWorker,
    onArchived: () => notify("Chat archived."),
    showChat,
    onNavigate: (target) => history.expectTarget(target),
  });
  // The Main Tab Area's tabs: the chats and pages open in this window, and its one New tab.
  const [blankTab, setBlankTab] = useState({ open: false, shown: false });
  // The Projects page shows one project at a time, and each project's page has a tab of its own.
  const projectPage = useProjectPage(snapshot, database);
  // A project chosen before the snapshot lists it opens once listed, never the first one first,
  // unless another page is on show by then.
  const openProjectPage = useListedProjectOpen(
    projectPage.projects,
    database,
    (id) => {
      projectPage.choose(id);
      selectPage("projects");
    },
    tabs.empty ? null : tabs.active,
  );
  const pageTab = displayedPageTab(tabs, settingsSection, projectPage.shown);
  const allChats = snapshot?.chats;
  const knownChatIds = useMemo(
    () => [...knownChats(allChats ?? [], navigationRuns)].join("\n"),
    [allChats, navigationRuns],
  );
  const mainTabs = useMainTabs({
    shown: navigationSelectedId,
    chatDisplayed: !tabs.empty && tabs.active === "chat" && !blankTab.shown,
    page: pageTab,
    opens: conversationOpens,
    known: knownChatIds,
    // Known once the snapshot is: a forgotten project's tab goes, as a gone chat's does.
    projects: snapshot === undefined ? undefined : projectPage.tabs,
    ready: snapshot !== undefined && !navigation.projectPending && !navigation.conversationPending,
  });
  // A page on show leaves the New tab, which only ever fills Chats.
  useEffect(() => {
    if (pageTab !== undefined)
      setBlankTab((blank) => (blank.shown ? { ...blank, shown: false } : blank));
  }, [pageTab]);
  const mainTabArea: MainTabArea = {
    ...mainTabs,
    blank: { ...blankTab, set: setBlankTab },
    displayed: tabs.empty ? undefined : (pageTab ?? navigationSelectedId),
    project: projectPage.shown,
    pageLabels: projectPage.labels,
    showPage: (key) => {
      const target = pageTabTarget(key);
      if (!target) return;
      setBlankTab((blank) => (blank.shown ? { ...blank, shown: false } : blank));
      // A tab chosen in the strip leaves the Primary Sidebar on the view it shows.
      sidebar.keepViewFor(target.page, target.section);
      if (target.page === "settings") setSettingsSection(target.section);
      if (target.project) projectPage.choose(target.project);
      selectPage(target.page);
    },
    showChats: () => selectPage("chat"),
    clear: () => setTabs((current) => updateTabs(current, { type: "clear" })),
  };
  const history = useHistoryNavigation({
    snapshot,
    tabs,
    settingsSection,
    workerId,
    runs: navigationRuns,
    navigation,
    setError,
  });
  useResumeDestination(
    !splash && snapshot && orchestratorConfigured && connected !== false
      ? `code60.resume.${JSON.stringify(database)}`
      : undefined,
    history,
    resumeFallback(builtinRelayId(snapshot?.chats ?? [])),
    setError,
  );

  useLayoutEffect(() => {
    // Focus the shown page's sidebar row, or its panel, without waiting for another frame.
    // Leave focus free on the Chat tab so the active composer can receive it directly.
    if (splash || tabs.active === "chat" || tabs.empty) return;
    // A Settings section, like any destination without a sidebar row, focuses its page.
    const id =
      settingsSection !== null && tabs.active === "settings" ? "" : sidebarPageElementId(shown);
    return focusNavigation(id && document.getElementById(id) ? id : `panel-${tabs.active}`);
  }, [tabs.active, tabs.empty, shown, settingsSection, splash]);

  // The keymap is shared by every window; reading it again on focus picks up another window's
  // changes. `keymapAttempt` retries after a failed read.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keymapAttempt is a retry trigger
  useEffect(() => {
    if (!backendReady) return;
    return watchKeymap({
      read: () => transport.readKeybindings(),
      target: window,
      loaded: (keymap) => {
        setUserKeymap(keymap);
        setKeymapRead({ loaded: true, error: null });
      },
      failed: () => setKeymapRead(keymapReadFailed),
    });
  }, [backendReady, transport, keymapAttempt]);

  const projectAttempt = (operation: () => Promise<unknown>) => attempt(operation, scope.capture());
  const databaseAttempt = (operation: () => Promise<unknown>) =>
    attempt(operation, databaseScope.capture());
  const act = (action: Action) => projectAttempt(() => api.action(action));
  const projectConnection = useProjectConnection({
    api,
    state,
    busy,
    attempt,
    notify,
    accept,
    setError,
    orchestratorConfigured,
    errorInPlace: Boolean(shownRequest),
    enterApp,
    showChat: showOnChats(showChat, selectPage),
  });
  const openProjectSelector = () => selectProject();
  const connection = { ...projectConnection, openProjectSelector };
  const { connectDatabase } = connection;
  // The chat history is the left sidebar beside every page, open until the person hides it.
  const sidebar = useAppSidebar({
    splash,
    tabs,
    settingsSection,
    pageRequests,
    snapshot,
    database,
    busy,
    navigation,
    connection,
    page: document,
    runs: navigationRuns,
    events: transcripts.events,
    chatEvents: state?.chatEventsByRun,
    projects: projectPage.projects,
    shownProject: projectPage.shown,
    onSelect: selectPage,
    onSettingsSectionSelect: setSettingsSection,
    onProjectSelect: openProjectPage,
  });
  const relayView = useRelayView(relay, {
    api,
    state,
    page: askState.page,
    sidebar,
    openRelay: () => openRelay(),
    notify,
  });
  useShowSidebarPage(mainArea, sidebar.selectView);
  // Search, in the Primary Sidebar: its results open as tabs in the Main Tab Area.
  const search = useSidebarSearch({
    api,
    provider: snapshot?.orchestration.provider ?? null,
    database,
    databaseEpoch: snapshot?.databaseEpoch ?? 0,
    databaseKey: JSON.stringify([database, state?.databaseGeneration ?? 0]),
    hasProjects: recentProjects(snapshot ?? {}).length > 0,
    focus: sidebar.searchFocus,
    intend: ({ source, projectId }, how) => {
      const chats = snapshot?.chats ?? [];
      const chat =
        source.kind === "project"
          ? chats.find((entry) => entry.projectId === projectId && !entry.archived)
          : projectChat(chats, projectId, source.runId);
      mainTabs.intend(how, source.runId ?? (chat && conversationId(chat)));
    },
    onProjects: openProjectSelector,
    setSettingsSection,
    setTabs,
  });
  const sessionCommands = (target: DesktopRun) =>
    createSessionCommands(target, {
      busy,
      directory,
      projectId: snapshot?.projectId,
      act,
      openChat,
      browseFiles,
      reviewRun,
      resume,
      setSelected,
    });
  const baseCommands = appCommands({
    api,
    busy,
    tabs,
    setTabs,
    setSettingsSection,
    preferences,
    fileAction,
    connection,
    attempt: projectAttempt,
    notify,
    snapshot,
    database,
    run,
    sessionCommands,
    setSetup,
    terminalSource: selectedTerminalSource(state, workerId),
  });
  const closeMenus = () => {
    setMenu(undefined);
    setWorktreeMenu(undefined);
  };
  const openPalette = (focused: Element | null) => {
    closeMenus();
    setPaletteItem(focusedItem(focused));
    setPalette(true);
  };
  const focusComposer = () => {
    const focus = () => visibleComposerInput(document)?.focus();
    if (tabs.active === "chat" && !tabs.empty) focus();
    else {
      selectPage("chat");
      requestAnimationFrame(() => requestAnimationFrame(focus));
    }
  };
  const toggleNavigationPanel = sidebar.toggle;
  const commands: Command[] = withShortcutLabels(
    [
      ...baseCommands,
      ...shortcutCommands({
        canGoBack: history.canGoBack,
        canGoForward: history.canGoForward,
        back: history.back,
        forward: history.forward,
        toggleNavigation: toggleNavigationPanel,
        filePanelReason:
          tabs.active !== "chat" || !sidecarAvailable ? "Open a chat first" : undefined,
        // Toggles the active chat's Sidecar open and closed.
        toggleFilePanel: toggleSidecar,
        stepConversation: (direction) => itemCommands.step("conversation", direction),
        openChat: () => selectPage("chat"),
        focusComposer,
        stopTurn: () => {
          const stop = visibleStopButton(document);
          stop?.click();
          return stop !== undefined;
        },
        showShortcuts: () => {
          closeMenus();
          setShortcutsOpen(true);
        },
        showRelay: relayView.show,
        notify: (text) => notify(text, "info"),
      }),
    ],
    keymap,
  );
  const definitionsById = useMemo(() => definitionMap(keymap.definitions), [keymap.definitions]);
  const paletteItemDetails = paletteItem && itemCommands.describe(paletteItem.kind, paletteItem.id);
  // Saved Commands are offered while a chat's message box is on screen.
  const composerDetails = palette ? itemCommands.describe("composer", "active") : undefined;
  const paletteCommands = paletteCommandList(paletteItemDetails, commands, composerDetails, keymap);
  const pendingShortcut = useKeyboardShortcuts({
    keymap,
    enabled: !splash,
    scopes: (focused) => shortcutScopes(focused, tabs.active),
    run: createShortcutRunner({
      commands,
      scopeOf: (command) => definitionsById.get(command)?.scope,
      items: itemCommands,
      openPalette,
      closeMenus,
      notify: (text) => notify(text, "info"),
    }),
  });

  /** Shows Relay on the Chats page. */
  const openRelay = async () => {
    const id = builtinRelayId(snapshot?.chats ?? []);
    if (!id) throw new Error("Relay is unavailable. Try again shortly.");
    if (!(await navigation.open({ kind: "conversation", id })))
      throw new Error("Could not open Relay. Try again shortly.");
  };
  const openConversation = (id: string) => {
    const matchedChat = snapshot?.chats.find(
      (chat) => chat.run?.id === id || chat.conversationId === id,
    );
    const resolvedId = (matchedChat && conversationId(matchedChat)) ?? id;
    void navigation.open({ kind: "conversation", id: resolvedId }).then((opened) => {
      if (!opened) notify("That conversation is no longer open.", "error");
    });
  };
  // Stable functions for the contexts below, as `openPage` is, so hidden pages skip rendering.
  const latestOpenChat = useRef(openConversation);
  latestOpenChat.current = openConversation;
  const openChatContext = useCallback((id: string) => latestOpenChat.current(id), []);
  const openPageNow = (page: RenderedPageId) => {
    if (pageAvailable(page, database)) void navigation.open({ kind: "page", id: page });
    else notify("Connect to a database first.", "error");
  };
  // Hidden pages read this from context. A new function on each render would re-render every one
  // of them on every snapshot, past the boundary that otherwise lets a hidden page skip rendering.
  const latestOpenPage = useRef(openPageNow);
  latestOpenPage.current = openPageNow;
  const openPage = useCallback((page: RenderedPageId) => latestOpenPage.current(page), []);
  const openAlert = (alert: AlertRecord) => {
    if (!alert.read) void alerts.markRead(alert.id);
    const target = alert.target;
    switch (target.kind) {
      case "relay":
        void openRelay().catch((cause: unknown) =>
          notify(errorMessage(cause, "Could not open Relay."), "error"),
        );
        return;
      case "settings":
        void navigation.open({ kind: "settings", id: target.id });
        return;
      case "custom-agent":
        void navigation.open({ kind: "custom-agent", id: target.id });
        return;
      case "conversation":
        openConversation(target.id);
        return;
      case "page":
        if (!pageAvailable(target.id, database)) {
          notify("Connect to a database first.", "error");
          return;
        }
        void navigation.open({ kind: "page", id: target.id });
        return;
    }
  };
  useAlertLink(alerts, openAlert);
  const footer = (close: () => void) => (
    <AppFooter
      api={api}
      state={state}
      transcripts={transcripts}
      tabs={tabs}
      workerId={workerId}
      busy={busy}
      connectDatabase={connectDatabase}
      updates={updates}
      openUpdates={openUpdates}
      closeWorkspace={close}
      onReturn={returnToSplash}
    />
  );
  const content = (
    <div
      className="app"
      data-product-screen={!splash || undefined}
      data-mission-control-active={(!splash && tabs.active === "mission-control") || undefined}
    >
      <Tooltips />
      <Toasts messages={notifications} onDismiss={dismissNotification} />
      <AppMenus
        state={state}
        project={project}
        api={api}
        busy={busy}
        attempt={projectAttempt}
        setTabs={setTabs}
        browseFiles={browseFiles}
        setSettingsSection={setSettingsSection}
        sessionCommands={sessionCommands}
      />
      {palette && (
        <CommandPalette
          commands={paletteCommands}
          onClose={() => {
            setPalette(false);
            setPaletteItem(undefined);
          }}
        />
      )}
      {shortcutsOpen && (
        <ShortcutReference
          keymap={keymap}
          onClose={() => setShortcutsOpen(false)}
          onCustomize={() => requestSettingsSection(settingsRequest, "keyboard-shortcuts", "open")}
        />
      )}
      <PendingShortcut chord={pendingShortcut} platform={keymap.platform} />
      {splash && (
        <Splash
          onSetupChange={setSetupOpen}
          ready={splashReady && (snapshot !== undefined || error !== "")}
          snapshot={snapshot}
          api={api}
          busy={busy}
          error={error}
          theme={theme}
          onThemeChange={setTheme}
          onConnectDatabase={connectDatabase}
          onOpenWebServer={() => {
            selectPage("web-server");
            enterApp();
          }}
          onEnter={() => {
            if (!orchestratorConfigured) return;
            enterApp();
          }}
        />
      )}
      {!splash && snapshot && !database && (
        <DatabaseNotice busy={busy} error={snapshot.databaseError} onConnect={connectDatabase} />
      )}
      <div
        className="app-workspace"
        hidden={splash}
        inert={splash}
        data-chat={!splash && tabs.active === "chat" && !tabs.empty}
        data-sidebar-open={sidebar.shown || undefined}
      >
        {!splash && (
          <PageTabBar
            readMetrics={connected === false ? undefined : transport.headerMetrics}
            projectCount={snapshot && storedProjects(snapshot).length}
            worktreeCount={snapshot?.openWorktreeCount}
            alerts={{
              items: alerts.items,
              unreadCount: alerts.unreadCount,
              ...(alerts.error ? { error: alerts.error } : {}),
              onOpenAlert: openAlert,
              onMarkRead: (id) => void alerts.markRead(id),
              onMarkUnread: (id) => void alerts.markUnread(id),
              onMarkAllRead: () => void alerts.markAllRead(),
              onDismiss: (id) => void alerts.dismiss(id),
              onViewAll: () => selectPage("inbox"),
            }}
            commands={() => openPalette(null)}
            ask={{ onShow: relayView.show }}
            sidebar={{ hidden: sidebar.hidden, shown: sidebar.shown, onToggle: sidebar.toggle }}
            sidecar={{
              open: sidecarOpen,
              available: sidecarAvailable,
              onToggle: toggleSidecar,
            }}
            connected={connected}
            services={services}
            workspace={(close) => (
              <>
                {footer(close)}
                {backendControls}
              </>
            )}
            theme={theme}
            onThemeChange={setTheme}
            tabs={tabs}
            settingsSection={settingsSection}
            sidebarView={sidebar.view}
            onSidebarViewSelect={sidebar.selectView}
            database={database}
            onSettingsSectionSelect={setSettingsSection}
            onSelect={selectPage}
            canGoBack={history.canGoBack}
            canGoForward={history.canGoForward}
            onBack={history.back}
            onForward={history.forward}
          />
        )}
        {!splash && (
          <AppSidebar
            hidden={!sidebar.shown}
            view={sidebar.view}
            history={sidebar.history}
            projects={sidebar.projects}
            search={search.sidebar}
            settings={sidebar.settings}
            appVersion={snapshot?.versions.code60}
            database={database}
          />
        )}
        <AppPages
          providerManagement={providerManagement}
          updates={updates}
          api={api}
          state={state}
          project={project}
          preferences={preferences}
          tabs={tabs}
          mainTabs={mainTabArea}
          searchOpening={search.opening}
          settingsSection={settingsSection}
          navigation={navigation}
          navigationRuns={navigationRuns}
          conversationOpens={conversationOpens}
          openedChat={openedChat}
          openedFromStrip={openedFromStrip}
          stripOpens={stripOpens}
          setSettingsSection={setSettingsSection}
          splash={splash}
          busy={busy}
          error={error}
          workerId={workerId}
          fileBrowser={fileBrowser}
          transcripts={transcripts}
          orchestratorConfigured={orchestratorConfigured}
          setTabs={setTabs}
          setError={setError}
          openProjectSelector={openProjectSelector}
          loadProject={connection.loadProject}
          connectDatabase={connectDatabase}
          attempt={databaseAttempt}
          notify={notify}
          openChat={openChat}
          showProject={showProject}
          openReview={openReview}
          openRelay={() => openRelay()}
          act={act}
          fileAction={fileAction}
          accept={accept}
          alerts={alerts}
          openAlert={openAlert}
          sidecarOpen={sidecarOpen}
          mobileSidecarExplicit={mobileSidecarExplicit}
          onSidecarOpenChange={handleSidecarOpenChange}
          onRevealSidecar={sidecarVisibility.revealFor}
          onSidecarAvailableChange={setSidecarAvailable}
        />
      </div>
      {splash && backendControls}
      {!splash &&
        snapshot &&
        (providerManagement.mode ||
          (snapshot.agentSetup?.complete && snapshot.agentSetup.session)) && (
          <AgentSetupWizard
            snapshot={snapshot}
            api={api}
            mode={providerManagement.mode ?? snapshot.agentSetup?.session?.mode ?? "add"}
            provider={providerManagement.provider ?? undefined}
            onClose={providerManagement.closeSetup}
          />
        )}
      <AppDialogs
        api={api}
        state={state}
        project={project}
        busy={busy}
        error={error}
        attempt={projectAttempt}
        notify={notify}
        updates={updates}
        updateNotice={updateNotice}
        openUpdates={openUpdates}
        connection={connection}
        projectRequest={shownRequest}
        onProjectRequestDone={() => {
          setProjectRequest(undefined);
          setError("");
        }}
      />
    </div>
  );
  return (
    <AskStoreContext.Provider value={ask}>
      <KeymapContext.Provider value={keymap}>
        <KeymapStoreContext.Provider value={keymapStore}>
          <ItemCommandsContext.Provider value={itemCommands}>
            <OpenPageContext.Provider value={openPage}>
              <OpenChatContext.Provider value={openChatContext}>
                <ShowChatContext.Provider value={showChat}>
                  <ProjectSelectorContext.Provider value={selectProject}>
                    <SidebarHistoryContext.Provider value={splash ? null : sidebar.store}>
                      <RelayViewContext.Provider value={relayView.props}>
                        {content}
                      </RelayViewContext.Provider>
                    </SidebarHistoryContext.Provider>
                  </ProjectSelectorContext.Provider>
                </ShowChatContext.Provider>
              </OpenChatContext.Provider>
            </OpenPageContext.Provider>
          </ItemCommandsContext.Provider>
        </KeymapStoreContext.Provider>
      </KeymapContext.Provider>
    </AskStoreContext.Provider>
  );
}
