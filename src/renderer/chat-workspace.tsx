import { useEffect, useMemo, useState } from "react";
import { loadedProjects } from "../bridge/index.js";
import type { AppPagesProps } from "./app-page-props.js";
import { connectedProviders } from "./ask-drawer-model.js";
import { Surface as Card } from "./carbon/surfaces.js";
import { ChangedFilesStores, conversationReviews } from "./changed-files.js";
import { openChanges } from "./changes-tag.js";
import { chatDraftKey } from "./chat-draft.js";
import { focusNewAssistant } from "./chat-history-assistants.js";
import { ChatHistoryPanel } from "./chat-history-panel.js";
import { ChatPage } from "./chat-page.js";
import {
  chatEventKey,
  conversationId,
  conversationTitle,
  isSelectedConversation,
  workerLabel,
} from "./chats.js";
import { useAssistantManager } from "./custom-agents.js";
import { errorMessage } from "./error-message.js";
import { showsProjectFiles } from "./file-navigation.js";
import { FilePanel } from "./file-panel.js";
import { GitReadinessNotice, GitSetupDialog } from "./git-setup.js";
import { selectedRecallSource } from "./memory-recall-source.js";
import { RelayPlansPanel } from "./relay-plans-panel.js";
import { RetainedProjectPanels } from "./retained-project-panels.js";
import type { ReviewPreview } from "./review-actions.js";
import { projectChatIdentity } from "./session-panel.js";
import { shownPage } from "./tabs.js";
import { selectedTerminalSource } from "./terminal-source.js";
import { WorkerChat } from "./worker-chat.js";
import { useWorkstreamViews } from "./workstreams/use-workstream-views.js";

const message = errorMessage;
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
}: ChatWorkspaceProps) {
  const snapshot = state?.snapshot;
  const selectionPending = navigation.projectPending || navigation.conversationPending;
  const conversationActive = tabs.active === "chat" && !selectionPending;
  const [panelOpen, setPanelOpen] = useState<Record<string, boolean>>({});
  const panelKey =
    snapshot?.runs.find((run) => run.record.id === workerId)?.relay?.conversationId ??
    snapshot?.chat.conversationId ??
    "";
  const relayPanelOpen = panelOpen[panelKey] ?? false;
  const [planRequest, setPlanRequest] = useState<{ conversationId: string; serial: number }>();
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
  const plans =
    snapshot?.chats.filter((chat) => chat.kind !== "relay").flatMap((chat) => chat.plans ?? []) ??
    [];
  const relayWorker = snapshot?.runs.find((run) => run.record.id === workerId)?.relay;
  const relay = snapshot?.chats.find(
    (chat) =>
      chat.kind === "relay" &&
      (relayWorker
        ? chat.conversationId === relayWorker.conversationId
        : chat.conversationId === snapshot?.chat.conversationId),
  );
  const relayActive = snapshot?.chat.kind === "relay" && !workerId;
  const displayedRelayPlan = relayActive ? relay?.plans?.at(-1) : undefined;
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
  const { manager: assistants, editor: assistantEditor } = useAssistantManager(api, (text) =>
    notify(text, "error"),
  );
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
  const workstreams = useWorkstreamViews({
    api,
    snapshot,
    runs: navigationRuns,
    workerId,
    navigation,
    shown: tabs.active === "chat" && !splash,
    onOpenProject: openProjectFolder,
    notify,
  });
  const providers = useMemo(() => connectedProviders(snapshot?.agentSetup), [snapshot?.agentSetup]);
  return (
    <div
      className="chat-workspace-body"
      data-file-panel-open={
        projectFiles ? explorerOpen : relayActive || relayWorkerActive ? relayPanelOpen : undefined
      }
    >
      <ChatHistoryPanel
        chatOpen={tabs.active === "chat"}
        conversationVisible={tabs.active === "chat" && !navigation.projectPending}
        chats={snapshot?.chats ?? []}
        runs={navigationRuns}
        loadedProjects={loadedProjects(snapshot ?? {})}
        customAgents={snapshot?.customAgents ?? []}
        selectedId={selectedHistoryId}
        database={database}
        eventsByRun={{ ...transcripts.events, ...state?.chatEventsByRun }}
        busy={busy}
        navigation={navigation}
        onOpenProject={openProjectFolder}
        onConnectDatabase={connectDatabase}
        assistants={assistants}
        workstreams={workstreams.tree}
      />
      {assistantEditor}
      {workstreams.dialog}
      <Card className="chat-conversations">
        <div id="workspace-panel-actions" />
        {workstreams.header}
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

        {(snapshot?.chats.length ? snapshot.chats : [snapshot?.chat]).map((chat) => (
          <ChatPage
            key={
              chat?.kind === "relay"
                ? chatDraftKey(chat)
                : `${database}:${chat?.projectId}:${projectChatIdentity(chat?.run?.id, chat?.directory)}`
            }
            api={api}
            notice={chat?.kind === "relay" ? null : projectNotice}
            questions={
              !workerId && isSelectedConversation(chat, snapshot?.chat)
                ? workstreams.questions
                : undefined
            }
            chat={
              chat ? { ...chat, title: conversationTitle(snapshot?.chats ?? [], chat) } : undefined
            }
            hidden={
              tabs.active !== "chat" || !!workerId || !isSelectedConversation(chat, snapshot?.chat)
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
              chat?.kind !== "relay" && !workerId && isSelectedConversation(chat, snapshot?.chat)
                ? {
                    store: changedFiles,
                    reviews: changeReviews,
                    project: directory ?? "",
                    onOpen: () => openChanges(fileAction, setExplorerOpen),
                  }
                : undefined
            }
          />
        ))}
        {workerViews.map(({ id, key, events, run, current }) => {
          if (!run) return null;
          return (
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
              hidden={!current || splash || tabs.active !== "chat" || workerId !== id}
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
              onBusyChange={(_, busy) => project.onWorkerBusyChange?.(key, busy)}
            />
          );
        })}
      </Card>
      {tabs.active === "chat" && workstreams.panel}
      <section
        className="project-file-panel-scope"
        hidden={!projectFiles || workstreams.panel !== null}
      >
        <RetainedProjectPanels id={filePanel.identity} liveIds={retainedPanelIds}>
          <FilePanel
            disabled={!database}
            plans={plans}
            viewPlan={displayedRelayPlan}
            onViewPlan={
              displayedRelayPlan && relay?.conversationId
                ? () => {
                    project.showConversationFiles?.();
                    setPlanRequest((previous) => ({
                      conversationId: relay.conversationId as string,
                      serial: (previous?.serial ?? 0) + 1,
                    }));
                  }
                : undefined
            }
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
            currentChat={workerId ? undefined : snapshot?.chat.run?.id}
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
            open={explorerOpen}
            onToggle={() => setExplorerOpen((value) => !value)}
            active={!splash && conversationActive && projectFiles}
            onOpenProject={openProjectFolder}
          />
        </RetainedProjectPanels>
      </section>
      {snapshot?.chats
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
          ].map((id) => (
            <RelayPlansPanel
              key={`${owner.conversationId}:${owner.generation}:${id ?? "relay"}`}
              snapshot={{ ...snapshot, chat: owner }}
              api={api}
              plans={id ? [] : (owner.plans ?? [])}
              conversationId={owner.conversationId}
              currentChat={!id ? owner.conversationId : undefined}
              generation={owner.generation}
              active={
                !splash &&
                conversationActive &&
                owner.conversationId === relay?.conversationId &&
                (id ? relayWorkerActive && workerId === id : relayActive) &&
                !projectFiles
              }
              recallSource={recallSource}
              terminalSource={
                id
                  ? selectedTerminalSource(state, id)
                  : {
                      target: {
                        kind: "relay",
                        ...(owner.conversationId ? { conversationId: owner.conversationId } : {}),
                      },
                      label: owner.title?.trim() || "Relay",
                    }
              }
              open={panelOpen[owner.conversationId ?? ""] ?? false}
              onOpen={(open) => setPanelOpen((s) => ({ ...s, [owner.conversationId ?? ""]: open }))}
              planRequest={id ? undefined : planRequest}
              revisionPreview={id ? undefined : revisionPreview}
            />
          )),
        )}
    </div>
  );
}
