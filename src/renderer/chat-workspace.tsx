import { Activity, Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { loadedProjects } from "../bridge/index.js";
import type { AppPagesProps } from "./app-page-props.js";
import { usePublishSidebarHistory } from "./app-sidebar.js";
import { connectedProviders } from "./ask-drawer-model.js";
import { useCampaignViews } from "./campaigns/use-campaign-views.js";
import { Surface as Card } from "./carbon/surfaces.js";
import { ChangedFilesStores, conversationReviews } from "./changed-files.js";
import { openChanges } from "./changes-tag.js";
import { ChatDraftHold, chatDraftKey } from "./chat-draft.js";
import { focusNewAssistant } from "./chat-history-assistants.js";
import { ChatHistoryPanel } from "./chat-history-panel.js";
import { ChatPage } from "./chat-page.js";
import { ChatTabStrip } from "./chat-tab-strip.js";
import type { TabIntent } from "./chat-tabs.js";
import {
  chatEventKey,
  conversationId,
  conversations,
  conversationTitle,
  isSelectedConversation,
  workerLabel,
} from "./chats.js";
import { useAssistantManager } from "./custom-agents.js";
import { errorMessage } from "./error-message.js";
import { showsProjectFiles } from "./file-navigation.js";
import { FilePanel } from "./file-panel.js";
import { emptyFileTabs, type FileTabs, fileTabViews, updateFileTabs } from "./file-tabs.js";
import { GitReadinessNotice, GitSetupDialog } from "./git-setup.js";
import { selectedRecallSource } from "./memory-recall-source.js";
import { PagePanelContent } from "./page-panel-content.js";
import { RelayPanel } from "./relay-panel.js";
import { RetainedProjectPanels } from "./retained-project-panels.js";
import type { ReviewPreview } from "./review-actions.js";
import { projectChatIdentity } from "./session-panel.js";
import { shownPage } from "./tabs.js";
import { selectedTerminalSource } from "./terminal-source.js";
import {
  chatMode,
  type DocumentHost,
  knownChats,
  stripChats,
  stripSelection,
  useWorkAreaTabs,
  withMember,
  workAreaActions,
  workingChatIds,
} from "./work-area-tabs.js";
import { WorkerChat } from "./worker-chat.js";

const message = errorMessage;
const noFileTabs = emptyFileTabs();
type ChatWorkspaceProps = Pick<
  AppPagesProps,
  | "api"
  | "state"
  | "project"
  | "tabs"
  | "splash"
  | "workerId"
  | "fileBrowser"
  | "transcripts"
  | "openReview"
  | "busy"
  | "openProjectFolder"
  | "connectDatabase"
  | "notify"
  | "fileAction"
  | "setError"
  | "navigation"
  | "navigationRuns"
  | "conversationOpens"
>;
export function ChatWorkspace({
  api,
  state,
  project,
  tabs,
  splash,
  workerId,
  fileBrowser,
  transcripts,
  openReview,
  busy,
  openProjectFolder,
  connectDatabase,
  notify,
  fileAction,
  setError,
  navigation,
  navigationRuns,
  conversationOpens,
}: ChatWorkspaceProps) {
  const snapshot = state?.snapshot;
  const selectionPending = navigation.projectPending || navigation.conversationPending;
  const { manager: assistants, editor: assistantEditor } = useAssistantManager(api, (text) =>
    notify(text, "error"),
  );
  const campaigns = useCampaignViews({
    api,
    snapshot,
    runs: navigationRuns,
    workerId,
    navigation,
    conversationOpens,
    shown: tabs.active === "chat" && !splash,
    assistants,
    onOpenProject: openProjectFolder,
    notify,
  });
  // Campaign Home takes the conversation's place, so no chat or file panel is active under it.
  const home = campaigns.home !== null;
  const conversationActive = tabs.active === "chat" && !selectionPending && !home;
  const [panelOpen, setPanelOpen] = useState<Record<string, boolean>>({});
  const panelKey =
    snapshot?.runs.find((run) => run.record.id === workerId)?.relay?.conversationId ??
    snapshot?.chat.conversationId ??
    "";
  const [revisionPreview, setRevisionPreview] = useState<{ id: number; preview: ReviewPreview }>();
  const {
    scope,
    gitSetupProject,
    setGitSetupProject,
    chatRequest,
    fileTabs: currentFileTabs,
    filePanel,
    explorerOpen,
    setExplorerOpen,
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
  const filesAvailable = projectFiles && !home;
  const workArea = useWorkAreaTabs({
    shown: selectedHistoryId,
    known: useMemo(
      () => [...knownChats(allChats ?? [], navigationRuns)].join("\n"),
      [allChats, navigationRuns],
    ),
    ready: snapshot !== undefined && !selectionPending,
  });
  // Only chats with a tab stay rendered, and only the shown one runs; the rest are paused.
  const openChats = useMemo(
    () => new Set(workArea.tabs.entries.map((tab) => tab.id)),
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
          open: panelOpen[owner.conversationId ?? ""] ?? false,
          setOpen: (open: boolean) =>
            setPanelOpen((all) => ({ ...all, [owner.conversationId ?? ""]: open })),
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
  const host: DocumentHost | undefined = filesAvailable
    ? { files: currentFileTabs, open: explorerOpen, act: fileAction, setOpen: setExplorerOpen }
    : relayPanel && {
        files: relayPanel.tabs,
        open: relayPanel.open,
        act: (action) => relayPanel.setTabs((current) => updateFileTabs(current, action)),
        setOpen: relayPanel.setOpen,
      };
  // Open with nothing selected, there is no document to show, so the chat stays.
  const documentOpen = host?.open === true && host.files.active !== null;
  // A campaign's document on show takes the work area from the chat and the session's documents.
  const extra = home ? undefined : campaigns.documents;
  const campaignDocument = extra !== undefined && extra.active !== null;
  const documentView =
    tabs.active === "chat" && !splash && !home && (documentOpen || campaignDocument);
  const tabChats = useMemo(
    () =>
      stripChats(
        workArea.tabs,
        conversations(allChats ?? [], navigationRuns, selectedHistoryId),
        workingChatIds(allChats ?? [], navigationRuns),
      ),
    [workArea.tabs, allChats, navigationRuns, selectedHistoryId],
  );
  const hostEntries = host?.files.entries;
  const extraTabs = extra?.tabs;
  const tabDocuments = useMemo(
    () => [...fileTabViews(hostEntries ?? []), ...(extraTabs ?? [])],
    [hostEntries, extraTabs],
  );
  const tabActions = workAreaActions({
    tabs: workArea.tabs,
    shown: selectedHistoryId,
    host,
    extra,
    dispatch: workArea.dispatch,
    open: (id) => navigation.open({ kind: "conversation", id }),
  });
  // Chats' own part of the chat history. The sidebar beside every page shows it; only where
  // there is no sidebar does Chats render the history itself.
  const historyOwned = {
    assistants,
    campaigns: campaigns.list,
    onTabIntent: (how: TabIntent | undefined, id: string) => {
      // Any choice of a chat shows the chat, not the document that was over it.
      tabActions.leaveDocument();
      workArea.intend(how, id);
    },
  };
  const inSidebar = usePublishSidebarHistory({
    ...historyOwned,
    selectedId: selectedHistoryId,
    home,
  });
  return (
    <div className="chat-workspace-body">
      {!inSidebar && (
        <ChatHistoryPanel
          chatOpen={tabs.active === "chat"}
          conversationVisible={tabs.active === "chat" && !navigation.projectPending && !home}
          chats={snapshot?.chats ?? []}
          runs={navigationRuns}
          loadedProjects={loadedProjects(snapshot ?? {})}
          customAgents={snapshot?.customAgents ?? []}
          selectedId={home ? undefined : selectedHistoryId}
          database={database}
          eventsByRun={{ ...transcripts.events, ...state?.chatEventsByRun }}
          busy={busy}
          navigation={navigation}
          onOpenProject={openProjectFolder}
          onConnectDatabase={connectDatabase}
          {...historyOwned}
        />
      )}
      {assistantEditor}
      {campaigns.dialog}
      {/* The history above keeps rendering beside other pages; the conversations need not. */}
      <PagePanelContent
        hidden={tabs.active !== "chat"}
        scope={JSON.stringify([database, directory, snapshot?.databaseEpoch])}
      >
        <Card className="chat-conversations" data-document-view={documentView || undefined}>
          {tabs.active === "chat" && !splash && !home && tabChats.length > 0 && (
            <ChatTabStrip
              chats={tabChats}
              documents={tabDocuments}
              selected={stripSelection(
                selectedHistoryId,
                documentView ? host : undefined,
                documentView ? extra : undefined,
              )}
              owner={selectedHistoryId}
              onChat={tabActions.openChat}
              onKeepChat={tabActions.keepChat}
              onCloseChat={tabActions.closeChat}
              onMoveChat={tabActions.moveChat}
              onDocument={tabActions.openDocument}
              onCloseDocument={tabActions.closeDocument}
              onMoveDocument={tabActions.moveDocument}
              onNewDocument={host ? tabActions.newDocument : undefined}
            />
          )}
          {campaigns.header}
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
              <Fragment key={key}>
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
                      !home && !workerId && isSelectedConversation(chat, snapshot?.chat)
                        ? campaigns.questions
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
                      tabs.active !== "chat" ||
                      home ||
                      !!workerId ||
                      !isSelectedConversation(chat, snapshot?.chat)
                    }
                    selectionPending={selectionPending}
                    events={chat ? (state?.chatEventsByRun[chatEventKey(chat)] ?? []) : []}
                    request={chat?.projectId === snapshot?.projectId ? chatRequest : undefined}
                    database={chat?.kind === "relay" ? null : database}
                    commands={chat?.kind === "relay" ? [] : (snapshot?.commands ?? [])}
                    runs={snapshot?.runs ?? []}
                    reviews={reviewSummaries}
                    providers={providers}
                    onReview={openReview}
                    onRevisionPreview={(preview) => {
                      if (preview.scope.kind === "relay") {
                        setRevisionPreview((current) => ({ id: (current?.id ?? 0) + 1, preview }));
                        setPanelOpen((s) => ({ ...s, [panelKey]: true }));
                      } else {
                        fileAction({ type: "ensure-changes" });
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
                        setExplorerOpen(true);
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
                            onOpen: () => openChanges(fileAction, setExplorerOpen),
                          }
                        : undefined
                    }
                  />
                </Activity>
              </Fragment>
            );
          })}
          {workerViews.map(({ id, key, events, run, current }) => {
            if (!run) return null;
            const selected = current && workerId === id;
            return (
              <Fragment key={key}>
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
                    hidden={!current || splash || home || tabs.active !== "chat" || workerId !== id}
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
              </Fragment>
            );
          })}
          {tabs.active === "chat" && campaigns.home}
          {documentView && extra?.view}
          <section className="project-file-panel-scope" hidden={!projectFiles || home}>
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
                  project.explicitProjectFiles && snapshot?.chat.kind === "relay"
                    ? (directory ?? undefined)
                    : undefined
                }
                knowledgeOwner={
                  snapshot?.projectId && snapshot.databaseEpoch !== undefined
                    ? {
                        kind: "project",
                        projectId: snapshot.projectId,
                        databaseEpoch: snapshot.databaseEpoch,
                      }
                    : undefined
                }
                key={filePanel.identity}
                tabs={currentFileTabs}
                onAction={fileAction}
                browser={fileBrowser}
                open={filesAvailable && documentOpen && !campaignDocument}
                active={!splash && conversationActive && projectFiles}
                onOpenProject={openProjectFolder}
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
              terminalSource={
                panel.id
                  ? selectedTerminalSource(state, panel.id)
                  : {
                      target: {
                        kind: "relay",
                        ...(panel.owner.conversationId
                          ? { conversationId: panel.owner.conversationId }
                          : {}),
                      },
                      label: panel.owner.title?.trim() || "Relay",
                    }
              }
              tabs={panel.tabs}
              setTabs={panel.setTabs}
              open={panel === relayPanel && !filesAvailable && documentOpen && !campaignDocument}
              revisionPreview={panel.id ? undefined : revisionPreview}
            />
          ))}
        </Card>
      </PagePanelContent>
    </div>
  );
}
