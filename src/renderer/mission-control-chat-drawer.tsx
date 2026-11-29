import { Close, Maximize } from "@carbon/icons-react";
import { Button } from "@carbon/react";
import type { AppPagesProps } from "./app-page-props.js";
import { Button as AppButton } from "./carbon/button.js";
import { chatDraftKey } from "./chat-draft.js";
import { ChatPage } from "./chat-page.js";
import { chatEventKey, conversationTitle, isSelectedConversation, workerLabel } from "./chats.js";
import { ContentHeaderSlot } from "./content-page-header.js";
import { Icon } from "./icons.js";
import { projectChatIdentity } from "./session-panel.js";
import { WorkerChat } from "./worker-chat.js";

export type MissionControlChatContext = Pick<
  AppPagesProps,
  | "api"
  | "state"
  | "project"
  | "navigation"
  | "navigationRuns"
  | "transcripts"
  | "workerId"
  | "splash"
  | "showPicker"
  | "notify"
  | "openReview"
  | "fileAction"
> & {
  onOpenFullChat(): void;
};

export function MissionControlChatDrawer({
  context,
  active,
  historyOpen,
  onReopenHistory,
  onClose,
}: {
  context: MissionControlChatContext;
  active: boolean;
  historyOpen: boolean;
  onReopenHistory(): void;
  onClose(): void;
}) {
  const {
    api,
    state,
    project,
    navigation,
    transcripts,
    workerId,
    splash,
    showPicker,
    notify,
    openReview,
    fileAction,
    onOpenFullChat,
  } = context;
  const snapshot = state?.snapshot;
  const selectionPending = navigation.projectPending || navigation.conversationPending;
  const conversationActive = active && !splash && !selectionPending;
  const database = project.scope.database;
  const directory = project.scope.project;
  const activeWorkerRun = workerId
    ? snapshot?.runs.find((run) => run.record.id === workerId)
    : undefined;
  const activeChat = !activeWorkerRun
    ? (snapshot?.chats.find((chat) => isSelectedConversation(chat, snapshot.chat)) ??
      snapshot?.chat)
    : undefined;

  return (
    <section
      className="mission-control-chat-drawer chat-conversations"
      aria-label="Mission Control chat"
      data-history-open={historyOpen || undefined}
    >
      {!historyOpen && (
        <AppButton
          type="button"
          className="icon-button chat-history-reopen"
          aria-label="Open chat history"
          title="Open chat history"
          onClick={onReopenHistory}
        >
          <Icon name="side-panel--open" />
        </AppButton>
      )}
      <div className="mission-control-chat-drawer-actions">
        <Button
          type="button"
          kind="ghost"
          size="sm"
          hasIconOnly
          iconDescription="Open in full Chat"
          tooltipPosition="bottom"
          renderIcon={Maximize}
          onClick={onOpenFullChat}
        />
        <Button
          type="button"
          kind="ghost"
          size="sm"
          hasIconOnly
          iconDescription="Close chat"
          tooltipPosition="bottom"
          renderIcon={Close}
          onClick={onClose}
        />
      </div>
      <ContentHeaderSlot />
      {activeWorkerRun ? (
        <WorkerChat
          key={`mc-worker:${activeWorkerRun.record.id}`}
          elementId={`mc-chat-${activeWorkerRun.record.id}`}
          api={api}
          run={activeWorkerRun}
          label={workerLabel(snapshot?.chats ?? [], activeWorkerRun)}
          orchestrated={snapshot?.workers.includes(activeWorkerRun.record.id) ?? false}
          events={transcripts.events[activeWorkerRun.record.id] ?? []}
          active={conversationActive}
          hidden={false}
          selectionPending={selectionPending}
          compact
          request={project.chatRequest}
          loading={
            !snapshot?.liveIds.includes(activeWorkerRun.record.id) &&
            transcripts.events[activeWorkerRun.record.id] === undefined &&
            !transcripts.errors[activeWorkerRun.record.id]
          }
          historyError={transcripts.errors[activeWorkerRun.record.id]}
          onRetry={transcripts.retry}
          onCopied={() => notify("Copied.")}
        />
      ) : (
        <ChatPage
          key={
            activeChat?.kind === "relay"
              ? `mc:${chatDraftKey(activeChat)}`
              : `mc:${database}:${activeChat?.projectId}:${projectChatIdentity(activeChat?.run?.id, activeChat?.directory)}`
          }
          api={api}
          chat={
            activeChat
              ? { ...activeChat, title: conversationTitle(snapshot?.chats ?? [], activeChat) }
              : undefined
          }
          hidden={false}
          selectionPending={selectionPending}
          hideTactics
          compact
          events={activeChat ? (state?.chatEventsByRun[chatEventKey(activeChat)] ?? []) : []}
          request={
            activeChat?.projectId === snapshot?.projectInstanceId ? project.chatRequest : undefined
          }
          database={activeChat?.kind === "relay" ? null : database}
          commands={activeChat?.kind === "relay" ? [] : (snapshot?.commands ?? [])}
          project={
            activeChat?.kind === "relay"
              ? null
              : (snapshot?.openProjects?.find((item) => item.id === activeChat?.projectId)?.path ??
                directory ??
                null)
          }
          runs={snapshot?.runs ?? []}
          reviews={snapshot?.reviews ?? []}
          onReview={(reviewId) => {
            openReview(reviewId);
            onOpenFullChat();
          }}
          onRevisionPreview={(preview) => {
            if (preview.scope.kind !== "relay") {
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
              project.setExplorerOpen(true);
            }
            onOpenFullChat();
          }}
          active={conversationActive}
          onDatabase={() => showPicker("database")}
          onCopied={() => notify("Copied.")}
        />
      )}
    </section>
  );
}
