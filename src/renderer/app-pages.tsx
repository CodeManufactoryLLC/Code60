import { Column, Grid } from "@carbon/react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ProjectSearchOpened } from "../bridge/index.js";
import type { AppPagesProps } from "./app-page-props.js";
import { useOpenRestored } from "./archive-open.js";
import { ArchivePage } from "./archive-page.js";
import { autoApprovalSaver, githubAutoApprovalSaver } from "./auto-approve-settings.js";
import { Surface as Card } from "./carbon/surfaces.js";
import { chatDraftKey, prefillChatDraft } from "./chat-draft.js";
import { ChatWorkspace } from "./chat-workspace.js";
import { builtinRelayId, conversationId, projectChat } from "./chats.js";
import { CommandsPage } from "./commands-page.js";
import { ContainerPreviewPage } from "./container-preview.js";
import { ContentHeaderSlot } from "./content-page-header.js";
import { DatabaseActions } from "./database-actions.js";
import { DebuggerPage } from "./debugger.js";
import { errorMessage } from "./error-message.js";
import { EventsPage } from "./events.js";
import { GithubPage } from "./github-page.js";
import { HealthCheckPage } from "./health-check.js";
import { HeartbeatPage } from "./heartbeat.js";
import { HomePage } from "./home-page.js";
import { InboxPage } from "./inbox-page.js";
import { LogsPage } from "./logs.js";
import { MainDefaultPage } from "./main-default-page.js";
import { McpWorkspace } from "./mcp-workspace.js";
import { MemoriesPage } from "./memories.js";
import { MemoryPage } from "./memory.js";
import { MessagesPage } from "./messages.js";
import { MissionControlPage } from "./mission-control-page.js";
import {
  isSettingsSection,
  mainAreaPages,
  pageDefinitions,
  type RenderedPageId,
  settingsLabels,
} from "./navigation.js";
import { NavigationHomePage } from "./navigation-home-page.js";
import { staticChildren } from "./navigation-tree.js";
import { NotificationSettingsSection } from "./notification-settings.js";
import { useOpenChat } from "./open-page.js";
import { PagePanelContent } from "./page-panel-content.js";
import { PageTabStrip } from "./page-tab-strip.js";
import { PageTitleNavigationContext } from "./page-title.js";
import { PAGE_VERSION } from "./page-version.js";
import { hasPageHeader, pageWidth } from "./page-width.js";
import { ALL_PROJECTS, ProjectFilter, ProjectsPage, projectGithubApi } from "./plugins/index.js";
import { PollingControls, PollingPage, pollingView } from "./polling.js";
import { projectChatsApi } from "./project-chats.js";
import { projectPagesKey } from "./project-pages-key.js";
import { PromptEditorPage } from "./prompt-editor.js";
import { ProvidersPage } from "./providers-page.js";
import { SchedulesPage } from "./schedules.js";
import {
  intendFile,
  intendingShow,
  intendNext,
  runChat,
  searchResultReady,
} from "./search-open.js";
import { historyView, sessionsView } from "./session-presentation.js";
import { SessionsTable } from "./sessions.js";
import { SettingsPage } from "./settings-page.js";
import { SystemManagerPage } from "./system-manager.js";
import { updateTabs } from "./tabs.js";
import { TokenVisionPage } from "./token-vision-page.js";
import { UpdatesSection } from "./updates.js";
import { UsagePage } from "./usage-page.js";
import { VectorSearchPage } from "./vector-search-page.js";
import { WebServerPage } from "./web-server.js";
import { WorktreesPage, worktreesView } from "./worktrees.js";

const noChats: readonly never[] = [];
const noAssistants: readonly never[] = [];

export function AppPages(props: AppPagesProps) {
  const { updates } = props;
  const {
    api,
    state,
    project,
    preferences,
    tabs,
    mainTabs,
    settingsSection,
    navigation,
    navigationRuns,
    splash,
    busy,
    fileBrowser,
    transcripts,
    setTabs,
    setError,
    openProjectSelector,
    connectDatabase,
    attempt,
    notify,
    openChat,
    showProject,
    fileAction,
    accept,
  } = props;
  const snapshot = state?.snapshot;
  const openRestored = useOpenRestored({ api, snapshot, navigation, notify });
  // Opens a chat as the chat history does, for the Projects page's Chats tab.
  const openConversation = useOpenChat();
  const titleNavigation = useMemo(
    () => ({
      selectionPending: navigation.projectPending || navigation.conversationPending,
      header: !splash,
    }),
    [navigation.projectPending, navigation.conversationPending, splash],
  );
  const { scope, selected, setSelected, setPollMenu, setWorktreeMenu, setSetup, setMenu } = project;
  const database = scope.database;
  const directory = scope.project;
  const databaseKey = JSON.stringify([database, state?.databaseGeneration ?? 0]);
  const {
    theme,
    setTheme,
    textStyles,
    setTextStyles,
    lines,
    setLines,
    density,
    setDensity,
    fit,
    setFit,
    accentColor,
    setAccentColor,
    signals,
    setSignals,
    tokenVision,
    setTokenVision,
    tokenVisionColors,
    setTokenVisionColor,
    charts,
    setCharts,
    chartTickMs,
    setChartTickMs,
  } = preferences;
  // Sessions lists every loaded project's runs, and Relay's, whatever chat the window shows.
  const [sessionFilter, setSessionFilter] = useState(ALL_PROJECTS);
  const sessions = useMemo(() => sessionsView(state, sessionFilter), [state, sessionFilter]);
  // Polling lists the shared sources and every loaded project's own sources.
  const [pollingFilter, setPollingFilter] = useState(ALL_PROJECTS);
  const polling = useMemo(() => pollingView(snapshot, pollingFilter), [snapshot, pollingFilter]);
  // Events and Messages list the history of every loaded project, and Relay's, with one filter.
  const [historyFilter, setHistoryFilter] = useState(ALL_PROJECTS);
  const history = useMemo(() => historyView(state, historyFilter), [state, historyFilter]);
  // Worktrees lists every loaded project's worktrees, whatever chat the window shows.
  const [worktreeFilter, setWorktreeFilter] = useState(ALL_PROJECTS);
  const worktrees = useMemo(() => worktreesView(state, worktreeFilter), [state, worktreeFilter]);
  const { target: searchTarget, setTarget: setSearchTarget, how: searchHow } = props.searchOpening;
  const intendTab = mainTabs.intend;
  // The case a Debug action asked the Debugger to show.
  const [debugFocus, setDebugFocus] = useState<string | undefined>();

  // The result whose chat this window was asked to show, so it asks only once.
  const searchShown = useRef<ProjectSearchOpened | null>(null);
  useEffect(() => {
    // The tab the result asked for, said just before the chat it opens is shown (`useMainTabs`).
    const how = searchHow.current;
    if (
      !searchTarget ||
      !searchResultReady(searchTarget, snapshot, directory, searchShown, {
        showProject: intendingShow(showProject, how, intendTab, (projectId, runId) => {
          const chat = projectChat(snapshot?.chats ?? [], projectId, runId);
          return chat && conversationId(chat);
        }),
        setError,
        setTarget: setSearchTarget,
      })
    )
      return;
    setSearchTarget(null);
    searchHow.current = undefined;
    const source = searchTarget.source;
    if (source.kind === "file" && source.path) {
      const shown = props.workerId ?? conversationId(snapshot.chat);
      intendFile(how, searchShown.current === searchTarget, shown, intendTab);
      fileAction({ type: "file", path: source.path });
      fileBrowser.selectFile(source.path);
      setTabs((current) => updateTabs(current, { type: "select", id: "chat" }));
    } else if (source.kind === "project") {
      const projectChat = snapshot.chats.find(
        (chat) => chat.projectId === searchTarget.projectId && !chat.archived,
      );
      const id = projectChat && conversationId(projectChat);
      if (id) {
        intendNext(how, intendTab, id);
        void navigation.open({ kind: "conversation", id });
      } else {
        setTabs((current) => updateTabs(current, { type: "select", id: "chat" }));
        // The project has no chat of its own, so the chat on show stays: the choice lapses.
        showProject(searchTarget.projectId).catch((cause: unknown) =>
          setError(errorMessage(cause)),
        );
      }
    } else if (source.runId) {
      const shown = props.workerId ?? conversationId(snapshot.chat);
      intendNext(how, intendTab, runChat(source.runId, shown, snapshot.chat.run?.id));
      setSelected(source.runId);
      openChat(source.runId, false, source.eventIndex);
    }
  }, [
    searchTarget,
    snapshot,
    directory,
    showProject,
    setError,
    fileAction,
    fileBrowser,
    setTabs,
    navigation,
    setSelected,
    openChat,
    searchHow,
    intendTab,
    setSearchTarget,
    props.workerId,
  ]);
  const projectsKey = projectPagesKey(snapshot ?? null);
  const noDatabase = (
    <section className="welcome">
      <p>No database connected</p>
      <DatabaseActions disabled={busy || !snapshot} onConnect={connectDatabase} />
    </section>
  );
  const views = {
    "mcp-servers": (
      <McpWorkspace
        api={api}
        active={!splash && tabs.active === "mcp-servers"}
        contextKey={projectsKey}
        lines={lines}
        density={density}
        fit={fit}
        textStyles={textStyles}
      />
    ),
    providers: (
      <ProvidersPage
        api={api}
        snapshot={snapshot}
        management={props.providerManagement}
        active={!splash && tabs.active === "providers"}
      />
    ),
    github: (
      <GithubPage
        api={api}
        active={!splash && tabs.active === "github"}
        contextKey={projectsKey}
        pollingPaused={snapshot?.polling.paused ?? false}
      />
    ),
    tables: (
      <NavigationHomePage
        page="tables"
        cards={staticChildren("tables", database)}
        onOpen={({ target }) => void navigation.open(target)}
      />
    ),
    "system-manager": (
      <SystemManagerPage
        api={api}
        active={!splash && tabs.active === "system-manager"}
        pollingPaused={snapshot?.polling.paused ?? false}
      />
    ),
    "health-check": (
      <HealthCheckPage
        api={api}
        active={!splash && tabs.active === "health-check"}
        onDebug={(checkId, targetId) => {
          void (async () => {
            try {
              const next = await api.debugger?.({
                action: "open",
                checkId,
                ...(targetId ? { targetId } : {}),
              });
              setDebugFocus(next?.focusCaseId);
              if (!next?.focusCaseId)
                notify("This check passes now, so there is nothing to debug.", "info");
              void navigation.open({ kind: "page", id: "debugger" });
            } catch (cause) {
              notify(errorMessage(cause, "Could not open the Debugger."), "error");
            }
          })();
        }}
        clientVersion={PAGE_VERSION}
        onNotify={notify}
        onAskChat={(prompt) => {
          prefillChatDraft("code60.orchestrationDraft:relay", prompt);
          void props.openRelay().catch(() => void navigation.open({ kind: "page", id: "chat" }));
        }}
        onNavigate={(link, prompt) => {
          if (link.kind === "relay") {
            if (prompt) prefillChatDraft("code60.orchestrationDraft:relay", prompt);
            void props.openRelay().catch(() => void navigation.open({ kind: "page", id: "chat" }));
          } else if (link.kind === "settings" && isSettingsSection(link.id)) {
            void navigation.open({ kind: "settings", id: link.id });
          } else if (link.kind === "page") {
            if (link.id === "chat" && prompt) {
              const key = chatDraftKey(snapshot?.chat) || "code60.orchestrationDraft:relay";
              prefillChatDraft(key, prompt);
            }
            void navigation.open({ kind: "page", id: link.id as RenderedPageId });
          }
        }}
      />
    ),
    schedules: (
      <SchedulesPage api={api} active={!splash && tabs.active === "schedules"} onNotify={notify} />
    ),
    heartbeat: (
      <HeartbeatPage
        api={api}
        active={!splash && tabs.active === "heartbeat"}
        onNotify={notify}
        onAskChat={(prompt) => {
          prefillChatDraft("code60.orchestrationDraft:relay", prompt);
          void props.openRelay().catch(() => void navigation.open({ kind: "page", id: "chat" }));
        }}
        onNavigate={(link, prompt) => {
          if (link.kind === "relay") {
            if (prompt) prefillChatDraft("code60.orchestrationDraft:relay", prompt);
            void props.openRelay().catch(() => void navigation.open({ kind: "page", id: "chat" }));
          } else if (link.kind === "settings" && isSettingsSection(link.id)) {
            void navigation.open({ kind: "settings", id: link.id });
          } else if (link.kind === "page") {
            if (link.id === "chat" && prompt) {
              const key = chatDraftKey(snapshot?.chat) || "code60.orchestrationDraft:relay";
              prefillChatDraft(key, prompt);
            }
            void navigation.open({ kind: "page", id: link.id as RenderedPageId });
          }
        }}
      />
    ),
    debugger: (
      <DebuggerPage
        api={api}
        active={!splash && tabs.active === "debugger"}
        focusCaseId={debugFocus}
        onNotify={notify}
        onNavigate={(link) => {
          if (link.kind === "relay")
            void props.openRelay().catch(() => void navigation.open({ kind: "page", id: "chat" }));
          else if (link.kind === "settings" && isSettingsSection(link.id))
            void navigation.open({ kind: "settings", id: link.id });
          else if (link.kind === "page")
            void navigation.open({ kind: "page", id: link.id as RenderedPageId });
        }}
      />
    ),
    usage: <UsagePage api={api} active={!splash && tabs.active === "usage"} onNotify={notify} />,
    "vector-search": (
      <VectorSearchPage
        api={api}
        active={!splash && tabs.active === "vector-search"}
        onNotify={notify}
      />
    ),
    memories: (
      <MemoriesPage
        api={api}
        active={!splash && tabs.active === "memories"}
        lines={lines}
        density={density}
        fit={fit}
        textStyles={textStyles}
      />
    ),
    home: (
      <HomePage
        database={database}
        relayAvailable={Boolean(builtinRelayId(snapshot?.chats ?? []))}
        onOpenRelay={props.openRelay}
        onOpenPage={(id) => void navigation.open({ kind: "page", id })}
        {...(database ? { onOpenProject: openProjectSelector } : {})}
      />
    ),
    chat: <ChatWorkspace {...props} />,
    settings: (
      <>
        {settingsSection === null && (
          // The Settings list lives in the Primary Sidebar, which Settings shows beside it.
          <p className="settings-list-note">Choose a setting from the Settings list.</p>
        )}
        <SettingsPage
          section={settingsSection}
          archive={
            <ArchivePage
              api={api}
              active={!splash && tabs.active === "settings" && settingsSection === "archive"}
              databaseEpoch={snapshot?.databaseEpoch}
              notify={notify}
              onOpen={openRestored}
            />
          }
          memory={
            <MemoryPage
              api={api}
              active={!splash && tabs.active === "settings" && settingsSection === "memory"}
              onManage={() =>
                setTabs((current) => updateTabs(current, { type: "select", id: "memories" }))
              }
            />
          }
          notifications={
            <NotificationSettingsSection
              api={api}
              active={!splash && tabs.active === "settings" && settingsSection === "notifications"}
            />
          }
          updates={<UpdatesSection updates={updates} />}
          versions={snapshot?.versions}
          pollingControls={
            snapshot && (
              <fieldset disabled={!database} className="database-dependent-controls">
                <legend className="sr-only">Project polling</legend>
                <PollingControls
                  polling={snapshot.polling}
                  api={api}
                  chartTickMs={chartTickMs}
                  onChartTick={setChartTickMs}
                  onOpenMonitor={() =>
                    setTabs((current) => updateTabs(current, { type: "select", id: "polling" }))
                  }
                />
              </fieldset>
            )
          }
          autoApproval={snapshot?.orchestration.allowAll ?? true}
          onAutoApprovalChange={autoApprovalSaver(api, Boolean(snapshot))}
          githubAutoApproval={snapshot?.orchestration.githubAutoApproval ?? false}
          onGithubAutoApprovalChange={githubAutoApprovalSaver(api, Boolean(snapshot))}
          rulesApi={snapshot ? api : undefined}
          theme={theme}
          onTheme={setTheme}
          accentColor={accentColor}
          onAccentColor={setAccentColor}
          textStyles={textStyles}
          onTextStyles={setTextStyles}
          lines={lines}
          onLines={setLines}
          density={density}
          onDensity={setDensity}
          fit={fit}
          onFit={setFit}
          signals={signals}
          onSignals={setSignals}
          charts={charts}
          onCharts={setCharts}
        />
      </>
    ),
    prompts: (
      <>
        {database && snapshot ? (
          <PromptEditorPage
            key={databaseKey}
            prompts={snapshot.prompts}
            busy={busy}
            onSave={async (id, template) => {
              const saved = await attempt(() => api.savePromptTemplate({ id, template }));
              if (saved) notify("Prompt template saved.");
              return saved;
            }}
            onReset={async (id) => {
              let reset = false;
              const ok = await attempt(async () => {
                reset = await api.resetPromptTemplate(id);
              });
              if (ok && reset) notify("Prompt template reset.");
              return ok && reset;
            }}
          />
        ) : (
          noDatabase
        )}
      </>
    ),
    projects:
      database && snapshot ? (
        <ProjectsPage
          key={databaseKey}
          snapshot={snapshot}
          project={mainTabs.project}
          active={!splash && tabs.active === "projects"}
          github={projectGithubApi(api)}
          chats={projectChatsApi(snapshot, (id) => openConversation?.(id))}
          onOpenProject={openProjectSelector}
          onLoadProject={props.loadProject}
        />
      ) : (
        noDatabase
      ),
    commands: (
      <>
        {database && snapshot && (
          <CommandsPage
            key={databaseKey}
            commands={snapshot.commands}
            api={api}
            onSnapshot={(next) => accept(next)}
          />
        )}
      </>
    ),
    logs: (
      <>
        <LogsPage
          api={api}
          active={tabs.active === "logs"}
          projects={sessions.projects}
          lines={lines}
          density={density}
          fit={fit}
          textStyles={textStyles}
        />
      </>
    ),
    polling: (
      <>
        {snapshot && (
          <PollingPage
            key={databaseKey}
            workspace={database ?? "none"}
            view={polling}
            onFilter={setPollingFilter}
            chartTickMs={chartTickMs}
            visible={tabs.active === "polling"}
            lines={lines}
            density={density}
            fit={fit}
            textStyles={textStyles}
            onActions={(id, bounds) => {
              setPollMenu({ id, bounds });
            }}
          />
        )}
      </>
    ),
    worktrees: (
      <>
        {
          <WorktreesPage
            key={databaseKey}
            workspace={database ?? undefined}
            view={worktrees}
            onFilter={setWorktreeFilter}
            onActions={(id, bounds) => setWorktreeMenu({ id, bounds, workspace: database ?? "" })}
            lines={lines}
            density={density}
            fit={fit}
            textStyles={textStyles}
          />
        }
      </>
    ),
    messages: (
      <>
        <MessagesPage
          key={databaseKey}
          data={transcripts}
          workspace={database ?? ""}
          runs={history.runs}
          projects={history.projects}
          filter={history.filter}
          onFilter={setHistoryFilter}
          lines={lines}
          density={density}
          fit={fit}
          textStyles={textStyles}
        />
      </>
    ),
    "token-vision": (
      <TokenVisionPage
        enabled={tokenVision}
        colors={tokenVisionColors}
        themeColor={accentColor}
        onEnabledChange={setTokenVision}
        onColorChange={setTokenVisionColor}
      />
    ),
    "web-server": <WebServerPage api={api} visible={tabs.active === "web-server"} />,
    "container-preview": (
      <ContainerPreviewPage api={api} visible={tabs.active === "container-preview"} />
    ),
    "mission-control": (
      <MissionControlPage
        api={api}
        active={tabs.active === "mission-control"}
        chatContext={{
          api,
          state,
          project,
          navigation,
          navigationRuns,
          transcripts,
          workerId: props.workerId,
          splash,
          busy,
          openProjectSelector,
          connectDatabase,
          notify,
          openReview: props.openReview,
          fileAction,
          onOpenFullChat: () =>
            setTabs((current) => updateTabs(current, { type: "select", id: "chat" })),
        }}
      />
    ),
    events: (
      <>
        <EventsPage
          key={databaseKey}
          data={transcripts}
          workspace={database ?? ""}
          runs={history.runs}
          projects={history.projects}
          filter={history.filter}
          onFilter={setHistoryFilter}
          lines={lines}
          density={density}
          fit={fit}
          textStyles={textStyles}
          onOpen={(id, eventIndex) => {
            setSelected(id);
            openChat(id, false, eventIndex);
          }}
        />
      </>
    ),
    inbox: (
      <InboxPage
        api={api}
        snapshot={snapshot}
        alerts={props.alerts}
        active={!splash && tabs.active === "inbox"}
        onOpenAlert={props.openAlert}
      />
    ),
    sessions: (
      <>
        {snapshot?.databaseError && (
          <div className="warning-banner" role="status">
            {snapshot.databaseError}
          </div>
        )}
        {snapshot?.warnings.map((warning) => (
          <div className="warning-banner" key={warning}>
            {warning}
          </div>
        ))}
        {database ? (
          <main className="sessions" aria-label="Sessions" data-heading-lines={lines.heading}>
            <SessionsTable
              key={databaseKey}
              pageActionBar={
                <ProjectFilter
                  projects={sessions.projects}
                  value={sessions.filter}
                  onChoose={setSessionFilter}
                />
              }
              pageActions={[
                ...(snapshot?.active
                  ? [
                      {
                        id: "app-pages-1",
                        label: "Stop all runs",
                        danger: true,
                        run: () => void attempt(() => api.stopAll()),
                        disabled: busy,
                      },
                    ]
                  : []),
              ]}
              tableId="sessions"
              workspace={database}
              onAdd={() => {
                setError("");
                setSetup(true);
              }}
              addDisabled={!sessions.projects.length || busy}
              rows={sessions.rows}
              events={sessions.events}
              charts={charts}
              chartTickMs={chartTickMs}
              visible={tabs.active === "sessions"}
              selected={selected}
              onSelect={(id) => {
                setSelected(id);
                openChat(id);
                setError("");
              }}
              onActions={(id, bounds, contextual) => {
                setSelected(id);
                setMenu({ id, bounds, contextual });
              }}
              lines={lines}
              density={density}
              fit={fit}
              textStyles={textStyles}
            />
          </main>
        ) : (
          <section className="welcome">
            <DatabaseActions disabled={busy || !snapshot} onConnect={connectDatabase} />
          </section>
        )}
      </>
    ),
  } satisfies Record<(typeof mainAreaPages)[number]["id"], ReactNode>;
  const panelScope = JSON.stringify([databaseKey, scope.viewKey]);
  // No tab open: every page stays mounted, hidden, under the default page.
  const empty = tabs.empty === true;
  const shownPanel = empty ? undefined : tabs.active;
  // Over Chats the chat workspace draws the strip itself, beside its Sidecar.
  const pageStrip = !splash && shownPanel !== "chat";
  return (
    <PageTitleNavigationContext.Provider value={titleNavigation}>
      <Grid
        fullWidth
        className="product-page-grid"
        data-chat-active={shownPanel === "chat" || undefined}
        data-mission-control-active={shownPanel === "mission-control" || undefined}
        data-main-tab-strip={pageStrip || undefined}
      >
        {pageStrip && (
          <Column sm={4} md={8} lg={16} className="main-tab-strip-row">
            <PageTabStrip
              mainTabs={mainTabs}
              chats={snapshot?.chats ?? noChats}
              runs={navigationRuns}
              customAgents={snapshot?.customAgents ?? noAssistants}
              selectedId={props.workerId ?? (snapshot && conversationId(snapshot.chat))}
              navigation={navigation}
            />
          </Column>
        )}
        {empty && !splash && (
          <Column sm={4} md={8} lg={16} className="page-panel main-default-panel">
            <MainDefaultPage version={snapshot?.versions.code60} />
          </Column>
        )}
        {mainAreaPages.map(({ id }) => {
          const Shell = id === "chat" || id === "mission-control" ? "div" : Card;
          return (
            <Column
              as={Shell}
              sm={4}
              md={8}
              lg={16}
              key={id}
              className="page-panel"
              data-page-width={pageWidth(id)}
              role="tabpanel"
              tabIndex={-1}
              id={`panel-${id}`}
              aria-label={
                id === "settings" && settingsSection
                  ? settingsLabels[settingsSection]
                  : pageDefinitions[id].label
              }
              aria-labelledby={
                id === "chat" && snapshot
                  ? `conversation-${props.workerId ?? conversationId(snapshot.chat)}`
                  : undefined
              }
              hidden={shownPanel !== id}
            >
              <PagePanelContent hidden={shownPanel !== id} scope={panelScope}>
                {hasPageHeader(id) && (
                  <ContentHeaderSlot
                    fallback={
                      id === "settings" && settingsSection
                        ? settingsLabels[settingsSection]
                        : pageDefinitions[id].label
                    }
                  />
                )}
                {views[id]}
              </PagePanelContent>
            </Column>
          );
        })}
      </Grid>
    </PageTitleNavigationContext.Provider>
  );
}
