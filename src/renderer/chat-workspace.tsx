import {
  Activity,
  type CSSProperties,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { loadedProjects } from "../bridge/index.js";
import type { AppPagesProps } from "./app-page-props.js";
import { usePublishSidebarHistory } from "./app-sidebar.js";
import {
  CampaignAgentChatModal,
  type CampaignHomeAgentTarget,
} from "./campaigns/campaign-agent-chat-modal.js";
import {
  agentHomeReveal,
  managerHomeOptions,
  shownChatKey,
  useCampaignHomeOpens,
  useManagerCampaignHome,
} from "./campaigns/campaign-home-opens.js";
import { useCampaignViews } from "./campaigns/use-campaign-views.js";
import { useWorkspaceFiles } from "./campaigns/workspace-browser.js";
import { Surface as Card } from "./carbon/surfaces.js";
import { ChangedFilesStores, conversationReviews } from "./changed-files.js";
import { openChanges } from "./changes-tag.js";
import { blankTabChoices, ChatBlankTab } from "./chat-blank-tab.js";
import { ChatDraftHold, chatDraftKey } from "./chat-draft.js";
import { focusNewAssistant } from "./chat-history-assistants.js";
import { ChatHistoryPanel } from "./chat-history-panel.js";
import { ChatPage } from "./chat-page.js";
import { ChatSidecarStrip, sidecarChoiceAction, useSidecarSash } from "./chat-sidecar.js";
import { ChatTabStrip } from "./chat-tab-strip.js";
import type { TabIntent } from "./chat-tabs.js";
import {
  chatEventKey,
  conversationId,
  conversations,
  conversationTitle,
  isSelectedConversation,
  shownChatKey as windowChatKey,
  workerLabel,
} from "./chats.js";
import { useAssistantManager } from "./custom-agents.js";
import { errorMessage } from "./error-message.js";
import { fileOpenerTarget, showsProjectFiles } from "./file-navigation.js";
import { FilePanel } from "./file-panel.js";
import {
  activeSidecarTab,
  emptyFileTabs,
  type FileTabAction,
  type FileTabs,
  sidecarChoicesFor,
  updateFileTabs,
  workspacePairAction,
} from "./file-tabs.js";
import { GitReadinessNotice, GitSetupDialog } from "./git-setup.js";
import { selectedRecallSource } from "./memory-recall-source.js";
import { RelayChanges } from "./relay-changes.js";
import { RelayPanel } from "./relay-panel.js";
import { connectedProviders } from "./relay-view-model.js";
import { RetainedProjectPanels } from "./retained-project-panels.js";
import type { ReviewPreview } from "./review-actions.js";
import { projectChatIdentity } from "./session-panel.js";
import { SidecarSubagents, subagentsForChat } from "./sidecar-subagents.js";
import { shownPage } from "./tabs.js";
import { selectedTerminalSource, type TerminalSource } from "./terminal-source.js";
import { ToolFiles } from "./tool-step.js";
import { projectTreeOpener } from "./tree-open-model.js";
import {
  chatIconUrls,
  chatMode,
  chatViewsHost,
  stripSelection,
  stripTabs,
  withMember,
  workAreaActions,
  workingChatIds,
} from "./work-area-tabs.js";
import { WorkerChat } from "./worker-chat.js";

const message = errorMessage;
const noFileTabs = emptyFileTabs();
const noDocuments: readonly never[] = [];
type ChatWorkspaceProps = Pick<
  AppPagesProps,
  | "api"
  | "state"
  | "project"
  | "tabs"
  | "mainTabs"
  | "splash"
  | "workerId"
  | "fileBrowser"
  | "transcripts"
  | "openReview"
  | "busy"
  | "openProjectSelector"
  | "connectDatabase"
  | "notify"
  | "fileAction"
  | "setError"
  | "navigation"
  | "navigationRuns"
  | "conversationOpens"
  | "openedChat"
  | "openedFromStrip"
  | "stripOpens"
  | "sidecarOpen"
  | "mobileSidecarExplicit"
  | "onSidecarOpenChange"
  | "onRevealSidecar"
  | "onSidecarAvailableChange"
>;
export function ChatWorkspace({
  api,
  state,
  project,
  tabs,
  mainTabs,
  splash,
  workerId,
  fileBrowser,
  transcripts,
  openReview,
  busy,
  openProjectSelector,
  connectDatabase,
  notify,
  fileAction,
  setError,
  navigation,
  navigationRuns,
  conversationOpens,
  openedChat,
  openedFromStrip = false,
  stripOpens,
  sidecarOpen = true,
  mobileSidecarExplicit = false,
  onSidecarOpenChange,
  onRevealSidecar,
  onSidecarAvailableChange,
}: ChatWorkspaceProps) {
  const snapshot = state?.snapshot;
  const selectionPending = navigation.projectPending || navigation.conversationPending;
  const { manager: assistants, editor: assistantEditor } = useAssistantManager(
    api,
    (text) => notify(text, "error"),
    snapshot?.agentSetup,
  );
  const [homeAgentModal, setHomeAgentModal] = useState<CampaignHomeAgentTarget | undefined>();
  const campaigns = useCampaignViews({
    api,
    snapshot,
    runs: navigationRuns,
    workerId,
    navigation,
    conversationOpens,
    openedChat,
    requestedWorkerId: project.requestedWorkerId,
    blank: mainTabs.blank.shown,
    showChats: mainTabs.showChats,
    dismissBlank: () => mainTabs.blank.set({ open: mainTabs.blank.open, shown: false }),
    shown: tabs.active === "chat" && !tabs.empty && !splash,
    assistants,
    onHomeAgent: setHomeAgentModal,
    notify,
  });
  const fileRoot = fileBrowser.root;
  // A project chat or a campaign assistant, whose root is the project's: Relay and other Custom
  // Assistant chats keep their tree as it was (no menu, and a double-click opens the preview).
  const openerTarget = fileOpenerTarget(snapshot, fileRoot);
  const openerProject = openerTarget?.projectId;
  const openerRoot = openerTarget?.root;
  const openerEpoch = snapshot?.databaseEpoch;
  const offersOpenWith = snapshot?.openWith === true;
  const fileOpener = useMemo(
    () =>
      api && openerRoot && openerProject && openerEpoch !== undefined
        ? projectTreeOpener(
            api,
            { projectId: openerProject, databaseEpoch: openerEpoch, root: openerRoot },
            offersOpenWith,
            (text) => notify(text, "error"),
          )
        : undefined,
    [api, openerRoot, openerProject, openerEpoch, offersOpenWith, notify],
  );
  const chatOnShow = tabs.active === "chat" && !tabs.empty;
  const conversationActive = chatOnShow && !selectionPending;
  const databaseEpoch = snapshot?.databaseEpoch;
  useEffect(() => {
    if (!chatOnShow) setHomeAgentModal(undefined);
  }, [chatOnShow]);
  useEffect(() => {
    void project.scope.database;
    void databaseEpoch;
    setHomeAgentModal(undefined);
  }, [project.scope.database, databaseEpoch]);
  const [revisionPreview, setRevisionPreview] = useState<{ id: number; preview: ReviewPreview }>();
  const {
    scope,
    gitSetupProject,
    setGitSetupProject,
    chatRequest,
    fileTabs: currentFileTabs,
    filePanel,
  } = project;
  const database = scope.database;
  const directory = scope.project;
  // Kept chats render in key order, not recency order, so showing one never moves the others.
  const workerViews = [...(project.keptWorkers ?? [])]
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .flatMap(({ id, key, owner: ownerKey }) => {
      if (ownerKey === "relay")
        return [
          {
            id,
            key,
            events: undefined,
            run: snapshot?.runs.find((run) => run.relay && run.record.id === id),
            current: true,
          },
        ];
      const owner = project.retainedScopes.find((entry) => entry.viewKey === ownerKey);
      if (!owner) return [];
      const projectId = loadedProjects(snapshot ?? {})?.find(
        (entry) => entry.path === owner.project,
      )?.id;
      const current = owner.viewKey === scope.viewKey;
      const runs = current
        ? snapshot?.runs
        : projectId
          ? state?.projectViews?.[projectId]?.runs
          : [];
      return [
        {
          id,
          key,
          events: owner.transcripts(api).snapshot().events[id],
          run: runs?.find((run) => !run.relay && run.record.id === id),
          current,
        },
      ];
    });
  const relayWorker = snapshot?.runs.find((run) => run.record.id === workerId)?.relay;
  const relay = snapshot?.chats.find(
    (chat) =>
      chat.kind === "relay" &&
      (relayWorker
        ? chat.conversationId === relayWorker.conversationId
        : chat.conversationId === snapshot?.chat.conversationId),
  );
  const relayActive = snapshot?.chat.kind === "relay" && !workerId;
  const relayWorkerActive = !!snapshot?.runs.find((run) => run.record.id === workerId)?.relay;
  const recallSource = selectedRecallSource(state, workerId, transcripts, scope.viewKey);
  const terminalSource = selectedTerminalSource(state, workerId);
  const reviewSummaries = snapshot?.reviews ?? [];
  // The changes tag and the Changes tab both count only the shown conversation's reviews.
  const allReviews = snapshot?.reviews;
  const shownRelay = snapshot?.chat.kind === "relay";
  const shownChatId = snapshot?.chat.run?.id;
  const changeReviews = useMemo(
    () => conversationReviews(allReviews ?? [], { relay: shownRelay, chatId: shownChatId }),
    [allReviews, shownRelay, shownChatId],
  );
  const retainedPanelIds = project.retainedScopes.flatMap((owner) =>
    [...owner.panels.values()].map((panel) => panel.identity),
  );
  // The Changes tab and the chat's changes tag read one store per session panel.
  const changedFilesStores = useMemo(() => new ChangedFilesStores(api), [api]);
  useEffect(() => () => changedFilesStores.dispose(), [changedFilesStores]);
  const retainedPanelKey = JSON.stringify([...retainedPanelIds, filePanel.identity]);
  useEffect(() => {
    changedFilesStores.retain(JSON.parse(retainedPanelKey) as string[]);
  }, [changedFilesStores, retainedPanelKey]);
  const changedFiles = changedFilesStores.get(filePanel.identity);
  const projectFiles =
    showsProjectFiles(snapshot, workerId) ||
    (project.explicitProjectFiles === true && !relayWorkerActive);
  // A campaign assistant browses its campaign's project; its other views stay its own.
  const assistantFiles = relayActive && showsProjectFiles(snapshot, undefined);
  const needsGitCheck =
    conversationActive &&
    snapshot?.chat.kind !== "relay" &&
    Boolean(directory) &&
    Boolean(snapshot?.gitReadiness) &&
    snapshot?.gitReadiness?.status !== "ready";
  const gitProjectId = snapshot?.projectId ?? undefined;
  const gitDatabaseEpoch = snapshot?.databaseEpoch;
  useEffect(() => {
    if (!needsGitCheck || !directory) return;
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      void api
        .checkGit({
          project: directory,
          ...(gitProjectId ? { projectId: gitProjectId, databaseEpoch: gitDatabaseEpoch } : {}),
        })
        .catch(() => {});
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [api, directory, gitProjectId, gitDatabaseEpoch, needsGitCheck]);
  // Null once Git is ready, so chats add no notice row for a met requirement.
  const projectNotice =
    snapshot?.chat.kind !== "relay" &&
    directory &&
    snapshot?.gitReadiness &&
    snapshot.gitReadiness.status !== "ready" ? (
      <GitReadinessNotice
        state={snapshot.gitReadiness}
        onSetup={() => setGitSetupProject(directory)}
        onCheck={() => {
          const current = scope.capture();
          void api
            .checkGit({
              project: directory,
              ...(snapshot?.projectId
                ? { projectId: snapshot.projectId, databaseEpoch: snapshot.databaseEpoch }
                : {}),
            })
            .catch((cause) => {
              if (current()) setError(message(cause));
            });
        }}
      />
    ) : null;
  const selectedHistoryId = workerId ?? (snapshot && conversationId(snapshot.chat));
  // The Custom Assistants and Assistants page ids open Chats on its assistants: the history, at
  // New Assistant.
  const assistantsAsked =
    !splash && (["custom-agents", "assistants"] as const).some((id) => shownPage(tabs) === id);
  useEffect(() => {
    if (!assistantsAsked) return;
    return focusNewAssistant(document, {
      request: (callback) => requestAnimationFrame(callback),
      cancel: (frame) => cancelAnimationFrame(frame),
    });
  }, [assistantsAsked]);
  const providers = useMemo(() => connectedProviders(snapshot?.agentSetup), [snapshot?.agentSetup]);
  // The window's tabs: open chats, then the shown chat's documents, which can fill the work area.
  const allChats = snapshot?.chats;
  const filesAvailable = projectFiles;
  // A campaign's Work Owner and assistants open the File Explorer and Workspace tabs together.
  const sidecarAction =
    filesAvailable && campaigns.workspace
      ? (action: FileTabAction) => fileAction(workspacePairAction(action))
      : fileAction;
  const workArea = mainTabs;
  // Only chats with a tab stay rendered, and only the shown one runs; the rest are paused.
  const openChats = useMemo(
    () => new Set(workArea.tabs.entries.flatMap((tab) => (tab.kind === "chat" ? [tab.id] : []))),
    [workArea.tabs],
  );
  const [busyChats, setBusyChats] = useState<ReadonlySet<string>>(() => new Set());
  const onChatBusy = useCallback(
    (key: string, busy: boolean) => setBusyChats((current) => withMember(current, key, busy)),
    [],
  );
  // Relay and each of its workers keep their own documents, apart from any project's.
  const [relayTabs, setRelayTabs] = useState<Record<string, FileTabs>>({});
  const relayPanels = (snapshot?.chats ?? [])
    .filter((chat) => chat.kind === "relay")
    .flatMap((owner) =>
      [
        undefined,
        ...workerViews
          .filter(({ run }) => {
            const worker = run?.relay;
            return (
              worker &&
              worker.conversationId === owner.conversationId &&
              worker.generation === owner.generation
            );
          })
          .map(({ id }) => id),
      ].map((id) => {
        const key = `${owner.conversationId}:${owner.generation}:${id ?? "relay"}`;
        return {
          key,
          owner,
          id,
          tabs: relayTabs[key] ?? noFileTabs,
          setTabs: (update: (tabs: FileTabs) => FileTabs) =>
            setRelayTabs((all) => ({ ...all, [key]: update(all[key] ?? noFileTabs) })),
          terminalSource: (id
            ? selectedTerminalSource(state, id)
            : {
                target: {
                  kind: "relay",
                  ...(owner.conversationId ? { conversationId: owner.conversationId } : {}),
                },
                label: owner.title?.trim() || "Relay",
              }) satisfies TerminalSource | undefined,
          active:
            !splash &&
            conversationActive &&
            owner.conversationId === relay?.conversationId &&
            (id ? relayWorkerActive && workerId === id : relayActive) &&
            !projectFiles,
        };
      }),
    );
  const relayPanel = relayPanels.find((panel) => panel.active);
  // The shown chat's Sidecar tabs: a project's panel, or Relay's own.
  const host = chatViewsHost<
    | {
        files: FileTabs;
        act(action: FileTabAction): void;
        /** Changes the tabs and leaves the Sidecar open or closed as it is. */
        add(action: FileTabAction): void;
        terminal: TerminalSource | undefined;
      }
    | undefined
  >(
    filesAvailable,
    {
      files: currentFileTabs,
      act: sidecarAction,
      add: filePanel.act,
      terminal: terminalSource,
    },
    relayPanel && {
      files: relayPanel.tabs,
      add: (action) => relayPanel.setTabs((tabs) => updateFileTabs(tabs, action)),
      act: (action) => {
        const next = updateFileTabs(relayPanel.tabs, action);
        relayPanel.setTabs(() => next);
        if (action.type === "close") {
          if (relayPanel.tabs.entries.length > 0 && next.entries.length === 0) {
            onSidecarOpenChange?.(false);
          }
        } else if (action.type !== "move") {
          onSidecarOpenChange?.(true);
        }
      },
      terminal: relayPanel.terminalSource,
    },
  );
  const chatShown = chatOnShow && !splash;
  // The window's one New tab, listing chats to open.
  const { blank } = workArea;
  const blankShown = chatShown && blank.shown;
  // A campaign's document on show takes the work area from the chat and its Sidecar.
  const extra = campaigns.documents;
  const campaignDocument = extra !== undefined && extra.active !== null;
  const documentView = chatShown && (campaignDocument || blankShown);
  const tabChats = useMemo(
    () =>
      stripTabs(
        workArea.tabs,
        conversations(allChats ?? [], navigationRuns, selectedHistoryId),
        workingChatIds(allChats ?? [], navigationRuns),
        chatIconUrls(allChats ?? [], navigationRuns, snapshot?.customAgents ?? []),
        workArea.pageLabels,
      ),
    [
      workArea.tabs,
      allChats,
      navigationRuns,
      selectedHistoryId,
      snapshot?.customAgents,
      workArea.pageLabels,
    ],
  );
  const sidecarAvailable = chatShown && !documentView && host !== undefined && tabChats.length > 0;
  useEffect(() => {
    onSidecarAvailableChange?.(sidecarAvailable);
  }, [onSidecarAvailableChange, sidecarAvailable]);
  const sidecarShown = sidecarAvailable && sidecarOpen;
  // A campaign's agents open Campaign Home in their own chats' Sidecars (code60_open_campaign_home).
  const { sidecarHome } = campaigns;
  const chatKey = shownChatKey(snapshot?.chat, workerId);
  // The person's open of the Campaign Manager's chat shows Campaign Home beside it; a switch back
  // through the Main Tab Area's tabs does not (R5). First, so the first visit still opens the
  // Sidecar when an agent's waiting open adds the tab too.
  useManagerCampaignHome(
    managerHomeOptions({
      ...{ opens: conversationOpens, opened: openedChat, passive: openedFromStrip },
      ...{ workerId, chat: snapshot?.chat, chatKey, sidecarHome, onShow: sidecarAvailable },
      ...{ tabs: host?.files, host },
      onReveal: onRevealSidecar,
    }),
  );
  // A chat that stopped belonging to a campaign loses its Campaign Home tab there too.
  useCampaignHomeOpens({
    api,
    requests: snapshot?.campaignHomeRequests,
    chatKey,
    onShow: sidecarAvailable,
    tabs: host?.files,
    add: (action) => host?.add(action),
    reveal: agentHomeReveal(chatKey, onRevealSidecar),
    stray: sidecarHome === "none",
    close: (id) => host?.act({ type: "close", id }),
  });
  const campaignHome = typeof sidecarHome === "object" ? sidecarHome.node : undefined;
  const activeSidecarChat = !workerId
    ? (snapshot?.chats.find((chat) => isSelectedConversation(chat, snapshot.chat)) ??
      snapshot?.chat)
    : undefined;
  const subagentsNode = (
    <SidecarSubagents
      items={subagentsForChat(activeSidecarChat, navigationRuns, snapshot?.chats ?? [])}
      onOpen={(runId, label) => setHomeAgentModal({ kind: "agent", runId, label })}
    />
  );
  // A campaign's Work Owner and assistants also browse its workspace, beside the project.
  const workspaceSource = filesAvailable ? campaigns.workspace : undefined;
  const workspaceTab = activeSidecarTab(currentFileTabs);
  const workspaceBrowser = useWorkspaceFiles(
    workspaceSource,
    sidecarShown &&
      !splash &&
      conversationActive &&
      (workspaceTab?.kind === "workspace" || workspaceTab?.kind === "workspace-file"),
    workspaceTab?.kind === "workspace-file" ? workspaceTab.path : null,
    filePanel.identity,
    retainedPanelIds,
  );
  const splitRef = useRef<HTMLDivElement>(null);
  const sidecarRatio = useSidecarSash(splitRef, sidecarShown);
  const tabDocuments = extra?.tabs ?? noDocuments;
  const tabActions = workAreaActions({
    tabs: workArea.tabs,
    shown: selectedHistoryId,
    displayed: workArea.displayed,
    blank,
    extra,
    dispatch: workArea.dispatch,
    // A chat chosen from the strip is a switch back, not an open the person asked for.
    open: (id) => {
      const opening = () => navigation.open({ kind: "conversation", id });
      if (!stripOpens) return opening();
      const chat = allChats?.find((each) => conversationId(each) === id);
      return stripOpens.run(chat && windowChatKey(chat), opening);
    },
    showPage: workArea.showPage,
    showChats: workArea.showChats,
    clear: workArea.clear,
  });
  const keptChatKey = workArea.tabs.entries
    .filter((tab) => tab.kind === "chat" && tab.kept)
    .map((tab) => tab.id)
    .join("\n");
  const keptChats = useMemo(
    () => new Set(keptChatKey ? keptChatKey.split("\n") : []),
    [keptChatKey],
  );
  // Chats' own part of the chat history. The sidebar beside every page shows it; only where
  // there is no sidebar does Chats render the history itself.
  const historyOwned = {
    assistants,
    campaigns: campaigns.list,
    onCreateCampaign: campaigns.create,
    keptChats,
    onTabChoice: (how: TabIntent | undefined, id: string) => {
      // Any choice of a chat shows the chat, not the document that was over it.
      tabActions.leaveDocument();
      workArea.intend(how, id);
    },
  };
  const inSidebar = usePublishSidebarHistory({
    ...historyOwned,
    selectedId: selectedHistoryId,
    activeTarget: campaigns.activeTarget,
  });
  const chatEventsByRun = state?.chatEventsByRun;
  const eventsByRun = useMemo(
    () => ({ ...transcripts.events, ...chatEventsByRun }),
    [transcripts.events, chatEventsByRun],
  );
  return (
    <div className="chat-workspace-body">
      {!inSidebar && (
        <ChatHistoryPanel
          excludeCampaigns
          chatOpen={chatOnShow}
          conversationVisible={chatOnShow && !navigation.projectPending}
          chats={snapshot?.chats ?? []}
          runs={navigationRuns}
          loadedProjects={loadedProjects(snapshot ?? {})}
          customAgents={snapshot?.customAgents ?? []}
          selectedId={selectedHistoryId}
          database={database}
          eventsByRun={eventsByRun}
          busy={busy}
          navigation={navigation}
          onOpenProject={openProjectSelector}
          onConnectDatabase={connectDatabase}
          {...historyOwned}
        />
      )}
      {assistantEditor}
      {campaigns.dialog}
      {homeAgentModal && (
        <CampaignAgentChatModal
          target={homeAgentModal}
          api={api}
          state={state}
          runs={navigationRuns}
          database={database}
          providers={providers}
          selectionPending={selectionPending}
          onEnsureOwner={campaigns.ensureOwner}
          onOpenFullChat={() => {
            if (homeAgentModal.kind === "owner") {
              campaigns.openOwner(homeAgentModal.campaignId);
            } else if (homeAgentModal.kind === "agent") {
              void navigation.open({ kind: "conversation", id: homeAgentModal.runId });
            } else {
              void navigation.open({ kind: "custom-agent", id: homeAgentModal.assistantId });
            }
          }}
          onReview={openReview}
          onRevisionPreview={(preview) => {
            setRevisionPreview((current) => ({ id: (current?.id ?? 0) + 1, preview }));
            onSidecarOpenChange?.(true);
          }}
          onFileAction={fileAction}
          onCopied={() => notify("Copied.")}
          onClose={() => setHomeAgentModal(undefined)}
        />
      )}
      <div
        ref={splitRef}
        className="chat-split-layout"
        data-sidecar-open={sidecarShown || undefined}
        style={
          sidecarShown
            ? ({ "--chat-sidecar-share": `${(sidecarRatio * 100).toFixed(3)}%` } as CSSProperties)
            : undefined
        }
      >
        <Card className="chat-conversations" data-document-view={documentView || undefined}>
          {chatShown && (tabChats.length > 0 || tabDocuments.length > 0 || blank.open) && (
            <ChatTabStrip
              tabs={tabChats}
              documents={tabDocuments}
              selected={stripSelection(
                workArea.displayed,
                documentView ? extra : undefined,
                chatShown ? blank : undefined,
              )}
              owner={selectedHistoryId}
              onTab={tabActions.openTab}
              onKeepTab={tabActions.keepTab}
              onCloseTab={tabActions.closeTab}
              onMoveTab={tabActions.moveTab}
              onDocument={tabActions.openDocument}
              onCloseDocument={tabActions.closeDocument}
              onMoveDocument={tabActions.moveDocument}
              blank={blank.open}
              onBlank={tabActions.showBlank}
              onCloseBlank={tabActions.closeBlank}
              onNewTab={tabActions.newTab}
            />
          )}
          {campaigns.header &&
            (chatShown ? (
              <div className="chat-view-header">{campaigns.header}</div>
            ) : (
              campaigns.header
            ))}
          {gitSetupProject === directory && gitSetupProject && (
            <GitSetupDialog
              key={`${snapshot?.projectId}:${snapshot?.databaseEpoch}`}
              api={api}
              project={gitSetupProject}
              projectId={snapshot?.projectId ?? undefined}
              databaseEpoch={snapshot?.databaseEpoch}
              onClose={() => setGitSetupProject(undefined)}
              onReady={() => {
                setGitSetupProject(undefined);
                notify("Git initialized. Ready to run workers.");
              }}
            />
          )}

          {(snapshot?.chats.length ? snapshot.chats : [snapshot?.chat]).map((chat) => {
            const key =
              chat?.kind === "relay"
                ? chatDraftKey(chat)
                : `${database}:${chat?.projectId}:${projectChatIdentity(chat?.run?.id, chat?.directory)}`;
            const id = chat && conversationId(chat);
            const mode = chatMode({
              selected: !chat || isSelectedConversation(chat, snapshot?.chat),
              open: id !== undefined && openChats.has(id),
              busy: busyChats.has(key),
            });
            if (!mode) return null;
            return (
              <ToolFiles
                key={key}
                value={
                  filesAvailable &&
                  directory &&
                  chat?.kind === "project" &&
                  !workerId &&
                  isSelectedConversation(chat, snapshot?.chat)
                    ? { project: directory, open: fileAction }
                    : null
                }
              >
                {chat && (
                  <ChatDraftHold
                    draftKey={chatDraftKey(chat)}
                    runId={chat.run?.id}
                    conversationId={chat.conversationId}
                  />
                )}
                <Activity mode={mode}>
                  <ChatPage
                    onBusyChange={(busy) => onChatBusy(key, busy)}
                    api={api}
                    notice={chat?.kind === "relay" ? null : projectNotice}
                    questions={
                      !workerId && isSelectedConversation(chat, snapshot?.chat)
                        ? campaigns.decisionNotice
                        : undefined
                    }
                    decisions={
                      !workerId && isSelectedConversation(chat, snapshot?.chat)
                        ? campaigns.decisions
                        : undefined
                    }
                    chat={
                      chat
                        ? { ...chat, title: conversationTitle(snapshot?.chats ?? [], chat) }
                        : undefined
                    }
                    timerTarget={
                      isSelectedConversation(chat, snapshot?.chat)
                        ? campaigns.timerTarget
                        : undefined
                    }
                    hidden={
                      !chatOnShow || !!workerId || !isSelectedConversation(chat, snapshot?.chat)
                    }
                    selectionPending={selectionPending}
                    events={chat ? (state?.chatEventsByRun[chatEventKey(chat)] ?? []) : []}
                    request={chat?.projectId === snapshot?.projectId ? chatRequest : undefined}
                    database={chat?.kind === "relay" ? null : database}
                    commands={chat?.kind === "relay" ? [] : (snapshot?.commands ?? [])}
                    runs={snapshot?.runs ?? []}
                    customAgents={snapshot?.customAgents ?? []}
                    reviews={reviewSummaries}
                    providers={providers}
                    onReview={openReview}
                    onRevisionPreview={(preview) => {
                      if (preview.scope.kind === "relay") {
                        setRevisionPreview((current) => ({
                          id: (current?.id ?? 0) + 1,
                          preview,
                        }));
                        onSidecarOpenChange?.(true);
                      } else {
                        fileAction(
                          preview.application
                            ? { type: "application", preview }
                            : {
                                type: "revision",
                                reviewId: preview.scope.reviewId,
                                revisionId: preview.revisionId,
                                title: preview.title,
                                scope: preview.scope,
                                ...(preview.related ? { related: preview.related } : {}),
                              },
                        );
                      }
                    }}
                    active={
                      !splash &&
                      conversationActive &&
                      !workerId &&
                      isSelectedConversation(chat, snapshot?.chat)
                    }
                    onCopied={() => notify("Copied.")}
                    changes={
                      chat?.kind !== "relay" &&
                      !workerId &&
                      isSelectedConversation(chat, snapshot?.chat)
                        ? {
                            store: changedFiles,
                            reviews: changeReviews,
                            project: directory ?? "",
                            onOpen: () => openChanges(fileAction),
                          }
                        : undefined
                    }
                  />
                </Activity>
              </ToolFiles>
            );
          })}
          {workerViews.map(({ id, key, events, run, current }) => {
            if (!run) return null;
            const selected = current && workerId === id;
            return (
              <ToolFiles
                key={key}
                value={
                  selected && filesAvailable && directory && !run.relay
                    ? { project: directory, worktree: run.record.worktree, open: fileAction }
                    : null
                }
              >
                <ChatDraftHold draftKey={`code60.workerDraft:${id}`} />
                <Activity
                  mode={chatMode({ selected, open: true, busy: busyChats.has(key) }) ?? "hidden"}
                >
                  <WorkerChat
                    key={key}
                    notice={run.relay ? null : projectNotice}
                    api={api}
                    run={run}
                    label={workerLabel(snapshot?.chats ?? [], run)}
                    orchestrated={snapshot?.workers.includes(id) ?? false}
                    events={
                      current && (snapshot?.liveIds.includes(id) || workerId === id)
                        ? (transcripts.events[id] ?? events ?? [])
                        : (events ?? transcripts.events[id] ?? [])
                    }
                    active={current && !splash && conversationActive && workerId === id}
                    hidden={!current || splash || !chatOnShow || workerId !== id}
                    selectionPending={selectionPending}
                    request={chatRequest}
                    loading={
                      !snapshot?.liveIds.includes(id) &&
                      transcripts.events[id] === undefined &&
                      !transcripts.errors[id]
                    }
                    historyError={transcripts.errors[id]}
                    onRetry={transcripts.retry}
                    onCopied={() => notify("Copied.")}
                    onBusyChange={(_, busy) => {
                      onChatBusy(key, busy);
                      project.onWorkerBusyChange?.(key, busy);
                    }}
                  />
                </Activity>
              </ToolFiles>
            );
          })}
          {documentView && campaignDocument && extra?.view}
          {blankShown && !campaignDocument && (
            <ChatBlankTab
              choices={blankTabChoices(
                conversations(allChats ?? [], navigationRuns, selectedHistoryId),
                openChats,
              )}
              onOpen={(id) => {
                blank.set({ open: false, shown: false });
                workArea.intend("new", id);
                void navigation.open({ kind: "conversation", id });
              }}
            />
          )}
        </Card>
        <aside
          id="chat-sidecar"
          className="chat-sidecar"
          aria-label="Chat sidecar"
          hidden={!sidecarShown}
          inert={!sidecarShown || undefined}
          data-sidecar-empty={(host?.files.entries.length ?? 0) === 0 || undefined}
          data-mobile-explicit={mobileSidecarExplicit || undefined}
        >
          {host && (
            <ChatSidecarStrip
              tabs={host.files}
              projectFiles={projectFiles}
              choices={sidecarChoicesFor(!!workspaceSource, campaignHome !== undefined)}
              onAction={host.act}
              onChooseNew={(choice) => host.act(sidecarChoiceAction(choice, host.terminal))}
            />
          )}
          <section className="project-file-panel-scope" hidden={!projectFiles}>
            <RetainedProjectPanels id={filePanel.identity} liveIds={retainedPanelIds}>
              <FilePanel
                disabled={!database}
                api={api}
                changedFiles={changedFiles}
                recallSource={recallSource}
                terminalSource={terminalSource}
                reviews={reviewSummaries}
                changeReviews={changeReviews}
                project={directory ?? ""}
                targetLabel={
                  project.explicitProjectFiles && snapshot?.chat.kind === "relay" && !assistantFiles
                    ? (directory ?? undefined)
                    : undefined
                }
                changesContent={
                  assistantFiles ? (
                    <RelayChanges
                      api={api}
                      snapshot={snapshot}
                      active={
                        sidecarShown &&
                        !splash &&
                        conversationActive &&
                        activeSidecarTab(currentFileTabs)?.kind === "changes"
                      }
                    />
                  ) : undefined
                }
                knowledgeOwner={
                  assistantFiles
                    ? snapshot?.chat.conversationId && snapshot.chat.generation !== undefined
                      ? {
                          kind: "relay",
                          conversationId: snapshot.chat.conversationId,
                          generation: snapshot.chat.generation,
                        }
                      : undefined
                    : snapshot?.projectId && snapshot.databaseEpoch !== undefined
                      ? {
                          kind: "project",
                          projectId: snapshot.projectId,
                          databaseEpoch: snapshot.databaseEpoch,
                        }
                      : undefined
                }
                key={filePanel.identity}
                tabs={currentFileTabs}
                onAction={sidecarAction}
                browser={fileBrowser}
                opener={fileOpener}
                workspace={
                  workspaceSource && {
                    browser: workspaceBrowser,
                    opener: workspaceSource.opener,
                  }
                }
                campaignHome={campaignHome}
                campaignHomeStatus={campaigns.sidecarHomeStatus}
                subagents={subagentsNode}
                open={sidecarShown && filesAvailable}
                active={!splash && conversationActive && projectFiles}
                onOpenProject={openProjectSelector}
              />
            </RetainedProjectPanels>
          </section>
          {relayPanels.map((panel) => (
            <RelayPanel
              key={panel.key}
              snapshot={snapshot && { ...snapshot, chat: panel.owner }}
              api={api}
              conversationId={panel.owner.conversationId}
              generation={panel.owner.generation}
              active={panel.active}
              recallSource={recallSource}
              terminalSource={panel.terminalSource}
              tabs={panel.tabs}
              setTabs={panel.setTabs}
              onAction={panel === relayPanel ? host?.act : undefined}
              open={sidecarShown && panel === relayPanel && !filesAvailable}
              campaignHome={panel === relayPanel ? campaignHome : undefined}
              campaignHomeStatus={panel === relayPanel ? campaigns.sidecarHomeStatus : undefined}
              subagents={panel === relayPanel ? subagentsNode : undefined}
              revisionPreview={panel.id ? undefined : revisionPreview}
            />
          ))}
        </aside>
      </div>
    </div>
  );
}
