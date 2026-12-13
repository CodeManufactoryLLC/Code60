import { Column, Grid } from "@carbon/react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ProjectSearchOpened } from "../bridge/index.js";
import {
  loadedProjects,
  recentProjects,
  specPlanRunProblems,
  specPlanWorkflow,
} from "../bridge/index.js";
import type { AppPagesProps } from "./app-page-props.js";
import { AppsPage } from "./apps-page.js";
import { autoApprovalSaver, githubAutoApprovalSaver } from "./auto-approve-settings.js";
import { AutomationsPage } from "./automations.js";
import { Surface as Card } from "./carbon/surfaces.js";
import { chatDraftKey, prefillChatDraft } from "./chat-draft.js";
import { ChatWorkspace } from "./chat-workspace.js";
import { builtinRelayId, conversationId } from "./chats.js";
import { CloneCode60Page } from "./clone-code60.js";
import { CommandsPage } from "./commands-page.js";
import { ConfigurationsTable } from "./configurations.js";
import { ContainerPreviewPage } from "./container-preview.js";
import { ContentHeaderSlot } from "./content-page-header.js";
import { CustomAgentsPage } from "./custom-agents.js";
import { DatabaseActions } from "./database-actions.js";
import { DebuggerPage } from "./debugger.js";
import { DecisionModelPage } from "./decision-model-page.js";
import { EpisodicMemoryPage, memoryTesterView } from "./episodic-memory.js";
import { errorMessage } from "./error-message.js";
import { EventsPage } from "./events.js";
import { GithubPage } from "./github-page.js";
import { HealthCheckPage } from "./health-check.js";
import { HeartbeatPage } from "./heartbeat.js";
import { HomePage } from "./home-page.js";
import { InboxPage } from "./inbox-page.js";
import { LogsPage } from "./logs.js";
import { McpWorkspace } from "./mcp-workspace.js";
import { MemoriesPage } from "./memories.js";
import { MemoryPage } from "./memory.js";
import { MessagesPage } from "./messages.js";
import { MissionControlPage } from "./mission-control-page.js";
import {
  isSettingsSection,
  pageDefinitions,
  type RenderedPageId,
  renderedPages,
  settingsLabels,
} from "./navigation.js";
import { NavigationHomePage } from "./navigation-home-page.js";
import { staticChildren } from "./navigation-tree.js";
import { NotificationSettingsSection } from "./notification-settings.js";
import { PagePanelContent } from "./page-panel-content.js";
import { PageTitle, PageTitleNavigationContext } from "./page-title.js";
import { usePageTransition } from "./page-transition.js";
import { PAGE_VERSION } from "./page-version.js";
import {
  ALL_PROJECTS,
  FactoryPage,
  factoryApi,
  OpenSpecPage,
  openSpecApi,
  ProjectFilter,
  ProjectTasksPage,
  projectTasksApi,
  SpecsPage,
  specsApi,
} from "./plugins/index.js";
import { pluginSaver } from "./plugins-settings.js";
import { PollingControls, PollingPage, pollingView } from "./polling.js";
import { PromptEditorPage } from "./prompt-editor.js";
import { ProvidersPage } from "./providers-page.js";
import { RagPage } from "./rag.js";
import { searchResultReady } from "./search-open.js";
import { SearchPage } from "./search-page.js";
import { historyView, sessionsView } from "./session-presentation.js";
import { SessionsTable } from "./sessions.js";
import { SettingsHomePage } from "./settings-home-page.js";
import { SettingsPage } from "./settings-page.js";
import { specChat } from "./spec-chat.js";
import { SystemManagerPage } from "./system-manager.js";
import { updateTabs } from "./tabs.js";
import { TokenVisionPage } from "./token-vision-page.js";
import { UpdatesSection } from "./updates.js";
import { UsagePage } from "./usage-page.js";
import { VectorSearchPage } from "./vector-search-page.js";
import { WebServerPage } from "./web-server.js";
import { WorkflowsPage } from "./workflows.js";
import { WorktreesPage, worktreesView } from "./worktrees.js";

export function AppPages(props: AppPagesProps) {
  const { updates } = props;
  const { setExplorerOpen } = props.project;
  const {
    api,
    state,
    project,
    preferences,
    tabs,
    settingsSection,
    navigation,
    navigationRuns,
    splash,
    busy,
    fileBrowser,
    transcripts,
    orchestratorConfigured,
    setTabs,
    setError,
    openProjectFolder,
    connectDatabase,
    attempt,
    notify,
    openChat,
    showProject,
    fileAction,
    accept,
    onChatHistoryOpenChange,
    requestedWorkflow,
    onOpenWorkflow,
    onDraftWorkflow,
  } = props;
  const snapshot = state?.snapshot;
  usePageTransition(
    tabs.active,
    tabs.active === "settings"
      ? settingsSection
      : tabs.active === "chat"
        ? (props.workerId ?? (snapshot && conversationId(snapshot.chat)))
        : undefined,
    !splash,
  );
  const titleNavigation = useMemo(
    () => ({
      selectionPending: navigation.projectPending || navigation.conversationPending,
      header: !splash,
    }),
    [navigation.projectPending, navigation.conversationPending, splash],
  );
  const {
    scope,
    selected,
    setSelected,
    selectedConfiguration,
    setSelectedConfiguration,
    setConfigurationEditor,
    setConfigurationMenu,
    setPollMenu,
    setWorktreeMenu,
    setSetup,
    setMenu,
  } = project;
  const database = scope.database;
  const directory = scope.project;
  const workspace = scope.workspace;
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
  // The Memory Tester extracts from any loaded project, the window's own until one is chosen.
  const [memoryProject, setMemoryProject] = useState<string>();
  const memoryTester = useMemo(
    () => memoryTesterView(state, memoryProject),
    [state, memoryProject],
  );
  // Polling lists the shared sources and every loaded project's own sources.
  const [pollingFilter, setPollingFilter] = useState(ALL_PROJECTS);
  const polling = useMemo(() => pollingView(snapshot, pollingFilter), [snapshot, pollingFilter]);
  // Events and Messages list the history of every loaded project, and Relay's, with one filter.
  const [historyFilter, setHistoryFilter] = useState(ALL_PROJECTS);
  const history = useMemo(() => historyView(state, historyFilter), [state, historyFilter]);
  // Worktrees lists every loaded project's worktrees, whatever chat the window shows.
  const [worktreeFilter, setWorktreeFilter] = useState(ALL_PROJECTS);
  const worktrees = useMemo(() => worktreesView(state, worktreeFilter), [state, worktreeFilter]);
  const parentHome = (page: "tables" | "advanced" | "experiments") => (
    <NavigationHomePage
      page={page}
      cards={staticChildren(page, database)}
      onOpen={({ target }) => void navigation.open(target)}
    />
  );
  const [searchTarget, setSearchTarget] = useState<ProjectSearchOpened | null>(null);
  // The case a Debug action asked the Debugger to show.
  const [debugFocus, setDebugFocus] = useState<string | undefined>();
  // The spec Write spec just started: the Specs page opens on it, whatever it showed before.
  const [specFocus, setSpecFocus] = useState<{ project: string; specId: string }>();
  // The result whose chat this window was asked to show, so it asks only once.
  const searchShown = useRef<ProjectSearchOpened | null>(null);
  useEffect(() => {
    if (
      !searchTarget ||
      !searchResultReady(searchTarget, snapshot, directory, searchShown, {
        showProject,
        setError,
        setTarget: setSearchTarget,
      })
    )
      return;
    setSearchTarget(null);
    const source = searchTarget.source;
    if (source.kind === "file" && source.path) {
      fileAction({ type: "file", path: source.path });
      fileBrowser.selectFile(source.path);
      setExplorerOpen(true);
      setTabs((current) => updateTabs(current, { type: "select", id: "chat" }));
    } else if (source.kind === "project") {
      const projectChat = snapshot.chats.find(
        (chat) => chat.projectId === searchTarget.projectId && !chat.archived,
      );
      const id = projectChat && conversationId(projectChat);
      onChatHistoryOpenChange(true);
      if (id) void navigation.open({ kind: "conversation", id });
      else {
        setTabs((current) => updateTabs(current, { type: "select", id: "chat" }));
        showProject(searchTarget.projectId).catch((cause: unknown) =>
          setError(errorMessage(cause)),
        );
      }
    } else if (source.runId) {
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
    setExplorerOpen,
    setTabs,
    navigation,
    setSelected,
    openChat,
    onChatHistoryOpenChange,
  ]);
  // Pages that read per-project data reload when a project opens or closes or the database changes.
  const projectsKey = JSON.stringify([
    snapshot?.databaseEpoch,
    loadedProjects(snapshot ?? {})?.map((p) => p.id),
  ]);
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
    assistants: (
      <HomePage
        page="assistants"
        database={database}
        relayAvailable={Boolean(builtinRelayId(snapshot?.chats ?? []))}
        onOpenRelay={props.openRelay}
        onOpenPage={(id) => void navigation.open({ kind: "page", id })}
      />
    ),
    "custom-agents": (
      <CustomAgentsPage
        storageError={snapshot?.customAgentError}
        api={api}
        agents={snapshot?.customAgents ?? []}
        active={!splash && tabs.active === "custom-agents"}
        onOpen={(id) => navigation.open({ kind: "custom-agent", id })}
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
    tables: parentHome("tables"),
    advanced: parentHome("advanced"),
    experiments: parentHome("experiments"),
    workflows: (
      <WorkflowsPage
        api={api}
        active={!splash && tabs.active === "workflows"}
        paused={snapshot?.polling.paused ?? false}
        providerReady={snapshot?.agentSetup?.complete ?? false}
        requestedWorkflow={requestedWorkflow}
        onProvider={() => void navigation.open({ kind: "page", id: "providers" })}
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
    automations: (
      <AutomationsPage
        api={api}
        active={!splash && tabs.active === "automations"}
        agents={snapshot?.agents ?? []}
        onOpenWorkflow={onOpenWorkflow}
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
    apps: (
      <AppsPage
        database={database}
        onOpen={(id) =>
          void navigation.open(
            isSettingsSection(id) ? { kind: "settings", id } : { kind: "page", id },
          )
        }
      />
    ),
    home: (
      <HomePage
        database={database}
        relayAvailable={Boolean(builtinRelayId(snapshot?.chats ?? []))}
        onOpenRelay={props.openRelay}
        onOpenPage={(id) => void navigation.open({ kind: "page", id })}
        {...(database ? { onOpenProject: openProjectFolder } : {})}
      />
    ),
    chat: <ChatWorkspace {...props} />,
    rag: (
      <RagPage
        key={databaseKey}
        api={api}
        database={database}
        databaseEpoch={snapshot?.databaseEpoch}
      />
    ),
    settings: (
      <>
        {settingsSection === null && (
          <SettingsHomePage
            database={database}
            onOpen={(id) => {
              void navigation.open(
                isSettingsSection(id) ? { kind: "settings", id } : { kind: "page", id },
              );
            }}
          />
        )}
        <SettingsPage
          section={settingsSection}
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
          plugins={snapshot?.plugins}
          onPluginChange={pluginSaver(api, Boolean(snapshot))}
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
    configurations: (
      <>
        {database && snapshot ? (
          <main className="sessions" aria-label="Configurations" data-heading-lines={lines.heading}>
            <ConfigurationsTable
              key={databaseKey}
              tableId="configurations"
              workspace={database}
              onAdd={() => {
                setError("");
                setConfigurationEditor("new");
              }}
              addDisabled={busy}
              configurations={snapshot.configurations}
              selected={selectedConfiguration}
              onSelect={setSelectedConfiguration}
              onActions={(id, bounds) => {
                setSelectedConfiguration(id);
                setConfigurationMenu({ id, bounds });
              }}
              lines={lines}
              density={density}
              fit={fit}
              textStyles={textStyles}
            />
          </main>
        ) : (
          <section className="welcome">
            <p>Connect to a database to manage run configurations.</p>
            <DatabaseActions disabled={busy || !snapshot} onConnect={connectDatabase} />
          </section>
        )}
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
          <section className="welcome">
            <p>Connect to a database to edit prompt templates.</p>
            <DatabaseActions disabled={busy || !snapshot} onConnect={connectDatabase} />
          </section>
        )}
      </>
    ),
    openspec:
      database && snapshot ? (
        <OpenSpecPage
          key={databaseKey}
          api={openSpecApi(api)}
          snapshot={snapshot}
          active={!splash && tabs.active === "openspec"}
          onOpenProject={() => void openProjectFolder()}
        />
      ) : (
        <section className="welcome">
          <p>Connect to a database to browse OpenSpec in your projects.</p>
          <DatabaseActions disabled={busy || !snapshot} onConnect={connectDatabase} />
        </section>
      ),
    specs:
      database && snapshot ? (
        <SpecsPage
          key={databaseKey}
          api={specsApi(api)}
          snapshot={snapshot}
          active={!splash && tabs.active === "specs"}
          focus={specFocus}
          onOpenProject={() => void openProjectFolder()}
          workflows={{ open: onOpenWorkflow, start: onDraftWorkflow }}
          work={{
            ...(snapshot.plugins?.factory
              ? {
                  queue: (request) => factoryApi(api).queue(request),
                  openFactory: () =>
                    setTabs((current) => updateTabs(current, { type: "open", id: "factory" })),
                }
              : {}),
            ...(snapshot.plugins?.tasks
              ? { move: (request) => projectTasksApi(api).moveProjectTask(request) }
              : {}),
          }}
          chat={specChat(
            {
              api,
              state,
              project,
              navigation,
              splash,
              notify,
              openReview: props.openReview,
              onOpenFullChat: () =>
                setTabs((current) => updateTabs(current, { type: "select", id: "chat" })),
            },
            !splash && tabs.active === "specs",
          )}
        />
      ) : (
        <section className="welcome">
          <p>Connect to a database to see specs in your projects.</p>
          <DatabaseActions disabled={busy || !snapshot} onConnect={connectDatabase} />
        </section>
      ),
    factory:
      database && snapshot ? (
        <FactoryPage
          key={databaseKey}
          api={factoryApi(api)}
          snapshot={snapshot}
          onOpenProject={() => void openProjectFolder()}
          active={!splash && tabs.active === "factory"}
          onOpenWorkflow={onOpenWorkflow}
          onOpenSpec={
            snapshot.plugins?.specs
              ? (project, specId) => {
                  setSpecFocus({ project, specId });
                  setTabs((current) => updateTabs(current, { type: "open", id: "specs" }));
                }
              : undefined
          }
        />
      ) : (
        <section className="welcome">
          <p>Connect to a database to set up a project's Factory.</p>
          <DatabaseActions disabled={busy || !snapshot} onConnect={connectDatabase} />
        </section>
      ),
    projects:
      database && snapshot ? (
        <ProjectTasksPage
          key={databaseKey}
          api={projectTasksApi(api)}
          snapshot={snapshot}
          active={!splash && tabs.active === "projects"}
          specs={{
            ...(snapshot.plugins?.specs
              ? {
                  open: (spec) => {
                    setSpecFocus(spec);
                    setTabs((current) => updateTabs(current, { type: "open", id: "specs" }));
                  },
                  run: async (project, specId) => {
                    const specs = specsApi(api);
                    const spec = await specs.get({ ...project, id: specId });
                    const problem = specPlanRunProblems(spec)[0];
                    if (problem) throw new Error(problem);
                    onDraftWorkflow(
                      specPlanWorkflow(spec),
                      (record) =>
                        specs.linkRun({
                          ...project,
                          id: spec.id,
                          revision: spec.revision,
                          workflowId: record.id,
                        }),
                      project,
                    );
                  },
                }
              : {}),
            ...(snapshot.plugins?.factory
              ? { queue: (request) => factoryApi(api).queue(request) }
              : {}),
          }}
          onOpenProject={() => void openProjectFolder()}
          lines={lines}
          density={density}
          fit={fit}
          textStyles={textStyles}
        />
      ) : (
        <section className="welcome">
          <p>Connect to a database to track project tasks.</p>
          <DatabaseActions disabled={busy || !snapshot} onConnect={connectDatabase} />
        </section>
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
    "clone-code60": <CloneCode60Page api={api} visible={tabs.active === "clone-code60"} />,
    "token-vision": (
      <TokenVisionPage
        enabled={tokenVision}
        colors={tokenVisionColors}
        themeColor={accentColor}
        onEnabledChange={setTokenVision}
        onColorChange={setTokenVisionColor}
      />
    ),
    "decision-model": <DecisionModelPage api={api} />,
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
          openProjectFolder,
          connectDatabase,
          notify,
          openReview: props.openReview,
          fileAction,
          onOpenFullChat: () =>
            setTabs((current) => updateTabs(current, { type: "select", id: "chat" })),
        }}
      />
    ),
    "contributor-tools": (
      <>
        <main className="contributor-tools">
          <PageTitle page="contributor-tools" />
          <p>No contributor tools yet.</p>
        </main>
      </>
    ),
    "episodic-memory": (
      <>
        <EpisodicMemoryPage
          key={databaseKey}
          api={api}
          view={memoryTester}
          onChoose={setMemoryProject}
          data={transcripts}
          provider={orchestratorConfigured ? (snapshot?.orchestration.provider ?? null) : null}
          defaultPrompt={
            typeof snapshot?.prompts.find((entry) => entry.id === "memory.episodic-instructions")
              ?.template === "string"
              ? (snapshot.prompts.find((entry) => entry.id === "memory.episodic-instructions")
                  ?.template as string)
              : undefined
          }
        />
      </>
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
    search: (
      <>
        <SearchPage
          key={databaseKey}
          api={api}
          provider={snapshot?.orchestration.provider ?? null}
          database={database}
          databaseEpoch={snapshot?.databaseEpoch ?? 0}
          hasProjects={recentProjects(snapshot ?? {}).length > 0}
          onProjects={openProjectFolder}
          onOpen={setSearchTarget}
          onOpenSettings={(section) => {
            props.setSettingsSection(section);
            setTabs((current) => updateTabs(current, { type: "open", id: "settings" }));
          }}
        />
      </>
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
  } satisfies Record<RenderedPageId, ReactNode>;
  const panelScope = JSON.stringify([databaseKey, scope.viewKey]);
  return (
    <PageTitleNavigationContext.Provider value={titleNavigation}>
      <Grid
        fullWidth
        className="product-page-grid"
        data-chat-active={tabs.active === "chat" || undefined}
        data-mission-control-active={tabs.active === "mission-control" || undefined}
      >
        {renderedPages.map(({ id }) => {
          const Shell = id === "chat" || id === "mission-control" ? "div" : Card;
          return (
            <Column
              as={Shell}
              sm={4}
              md={8}
              lg={16}
              key={id}
              className="page-panel"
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
              hidden={tabs.active !== id}
            >
              <PagePanelContent hidden={tabs.active !== id} scope={panelScope}>
                {id !== "chat" && id !== "mission-control" && (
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
