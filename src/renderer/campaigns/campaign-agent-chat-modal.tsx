import { Maximize } from "@carbon/icons-react";
import { Button } from "@carbon/react";
import { type ComponentProps, useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  ApplicationClient,
  DesktopRun,
  DetailFrame,
  DetailScope,
  OrchestrationChat,
} from "../../bridge/index.js";
import type { RunEvent } from "../../core/index.js";
import type { AppPagesProps } from "../app-page-props.js";
import { chatDraftKey } from "../chat-draft.js";
import { ChatPage } from "../chat-page.js";
import { chatEventKey, conversationId, conversationTitle, workerLabel } from "../chats.js";
import { startDetailStream } from "../detail-stream.js";
import { errorMessage } from "../error-message.js";
import { ErrorNotice } from "../error-notice.js";
import type { FileTabAction } from "../file-tabs.js";
import { handleIconUrl, workOwnerIconUrl } from "../handle-icon.js";
import { Modal } from "../modal.js";
import type { ReviewPreview } from "../review-actions.js";
import { projectChatIdentity } from "../session-panel.js";
import { otherProjectHistory, useTranscripts } from "../transcripts.js";
import { WorkerChat } from "../worker-chat.js";

/** Which agent was clicked on Campaign Home to open in the single-agent chat modal. */
export type CampaignHomeAgentTarget =
  | { kind: "owner"; campaignId: string }
  | {
      kind: "agent";
      campaignId?: string | undefined;
      runId: string;
      label?: string | undefined;
    }
  | { kind: "assistant"; campaignId: string; assistantId: string; label?: string | undefined };

function modalConversationScope(
  chat: OrchestrationChat | undefined,
  databaseEpoch: number | undefined,
): DetailScope | undefined {
  if (!chat || chat.generation === undefined) return undefined;
  if (chat.kind === "relay") {
    return chat.conversationId
      ? {
          kind: "conversation",
          conversationId: chat.conversationId,
          generation: chat.generation,
        }
      : undefined;
  }
  if (!chat.projectId || !chat.run?.id || databaseEpoch === undefined) return undefined;
  return {
    kind: "conversation",
    projectId: chat.projectId,
    databaseEpoch,
    conversationId: chat.run.id,
    generation: chat.generation,
  };
}

/**
 * Watches a single orchestration chat's detail stream while it is open in the modal, so its
 * history and live events stay up to date even when another chat is shown in the main workspace.
 */
function useModalChatDetails(
  api: ApplicationClient,
  chat: OrchestrationChat | undefined,
  databaseEpoch: number | undefined,
  fallbackEvents: readonly RunEvent[],
) {
  const subscriptionId = useId();
  const [frame, setFrame] = useState<DetailFrame | undefined>();
  const kind = chat?.kind;
  const chatConversationId = chat?.conversationId;
  const projectId = chat?.projectId;
  const runId = chat?.run?.id;
  const generation = chat?.generation;
  const scope = useMemo(
    () =>
      modalConversationScope(
        kind === undefined
          ? undefined
          : ({
              kind,
              conversationId: chatConversationId,
              projectId,
              run: runId ? { id: runId } : undefined,
              generation,
            } as OrchestrationChat),
        databaseEpoch,
      ),
    [kind, chatConversationId, projectId, runId, generation, databaseEpoch],
  );

  useEffect(() => {
    setFrame(undefined);
    if (
      !scope ||
      !api.onDetails ||
      !api.subscribeDetails ||
      !api.readDetails ||
      !api.unsubscribeDetails
    ) {
      return;
    }
    return startDetailStream(
      api as Pick<
        ApplicationClient,
        "onDetails" | "subscribeDetails" | "readDetails" | "unsubscribeDetails"
      > &
        Partial<Pick<ApplicationClient, "subscribe">>,
      { subscriptionId: `campaign-modal:${subscriptionId}`, scope },
      setFrame,
      () => {},
    );
  }, [api, scope, subscriptionId]);

  const payload =
    frame && !frame.closed && frame.payload.kind === "conversation" ? frame.payload : undefined;
  const resolvedChat = useMemo(() => {
    if (!chat) return undefined;
    if (payload?.chat.history && !chat.history) {
      return { ...chat, history: payload.chat.history };
    }
    return payload?.chat.history ? { ...chat, history: payload.chat.history } : chat;
  }, [chat, payload]);

  const events = useMemo(() => {
    if (!payload) return fallbackEvents;
    const streamed = payload.chat.events.map((entry) => entry.event);
    return streamed.length > 0 || fallbackEvents.length === 0 ? streamed : fallbackEvents;
  }, [payload, fallbackEvents]);

  return { chat: resolvedChat, events };
}

export interface CampaignAgentChatModalProps {
  target: CampaignHomeAgentTarget;
  api: ApplicationClient;
  state: AppPagesProps["state"];
  runs: readonly DesktopRun[];
  database: string | null;
  providers: NonNullable<ComponentProps<typeof ChatPage>["providers"]>;
  selectionPending: boolean;
  onEnsureOwner(campaignId: string): Promise<void>;
  onOpenFullChat(): void;
  onReview(reviewId: string): void;
  onRevisionPreview(preview: ReviewPreview): void;
  onFileAction(action: FileTabAction): void;
  onCopied(): void;
  onClose(): void;
}

/**
 * Single-agent interactive chat modal opened when clicking an agent from Campaign Home,
 * keeping the main workspace chat and Campaign Home sidecar in place behind it.
 */
export function CampaignAgentChatModal({
  target,
  api,
  state,
  runs,
  database,
  providers,
  selectionPending,
  onEnsureOwner,
  onOpenFullChat,
  onReview,
  onRevisionPreview,
  onFileAction,
  onCopied,
  onClose,
}: CampaignAgentChatModalProps) {
  const snapshot = state?.snapshot;
  const chats = snapshot?.chats ?? [];
  const customAgents = snapshot?.customAgents ?? [];
  const [busy, setBusy] = useState(false);
  const [openError, setOpenError] = useState<string>();
  const ensured = useRef<string>(undefined);

  const workerRun =
    target.kind === "agent" ? runs.find((run) => run.record.id === target.runId) : undefined;

  const matchedChat = useMemo(() => {
    if (workerRun) return undefined;
    if (target.kind === "owner") {
      const own = chats.filter((chat) => chat.campaign?.id === target.campaignId);
      return own.find((chat) => !chat.archived) ?? own[0];
    }
    if (target.kind === "assistant") {
      const own = chats.filter((chat) => chat.customAgentId === target.assistantId);
      return own.find((chat) => !chat.archived) ?? own[0];
    }
    return chats.find((chat) => conversationId(chat) === target.runId);
  }, [chats, target, workerRun]);

  const customAgent =
    target.kind === "assistant"
      ? customAgents.find((agent) => agent.id === target.assistantId)
      : undefined;

  // Start the Work Owner or custom assistant chat on demand when it does not exist yet.
  const ensureKey =
    target.kind === "owner" && !matchedChat
      ? `owner:${target.campaignId}`
      : target.kind === "assistant" && !matchedChat
        ? `assistant:${target.assistantId}`
        : undefined;

  useEffect(() => {
    setOpenError(undefined);
    if (!ensureKey || ensured.current === ensureKey) return;
    ensured.current = ensureKey;
    let active = true;
    const start =
      target.kind === "owner"
        ? onEnsureOwner(target.campaignId)
        : target.kind === "assistant" && api.customAgent
          ? api.customAgent({ type: "open", id: target.assistantId })
          : Promise.reject(new Error("Custom assistants are unavailable."));
    void start.catch((cause) => {
      if (active) setOpenError(errorMessage(cause));
    });
    return () => {
      active = false;
    };
  }, [api, ensureKey, onEnsureOwner, target]);

  // Worker transcripts: merge live events from the shown project and any other loaded project.
  const otherHistory = useMemo(
    () => otherProjectHistory(state, snapshot?.projectId),
    [state, snapshot?.projectId],
  );
  const workerRuns = useMemo(() => (workerRun ? [workerRun] : []), [workerRun]);
  const liveIds = useMemo(
    () => [...(snapshot?.liveIds ?? []), ...otherHistory.liveIds],
    [snapshot?.liveIds, otherHistory.liveIds],
  );
  const streamedEvents = useMemo(
    () => ({ ...otherHistory.events, ...(state?.events ?? {}) }),
    [otherHistory.events, state?.events],
  );
  const workerTranscripts = useTranscripts(
    api,
    workerRun ? `campaign-agent-modal:${workerRun.record.id}` : "campaign-agent-modal:none",
    !!workerRun,
    workerRuns,
    liveIds,
    streamedEvents,
  );

  // Orchestration chat details: subscribe while the modal is open.
  const fallbackChatEvents = useMemo(
    () => (matchedChat ? (state?.chatEventsByRun[chatEventKey(matchedChat)] ?? []) : []),
    [matchedChat, state?.chatEventsByRun],
  );
  const { chat: resolvedChat, events: chatEvents } = useModalChatDetails(
    api,
    matchedChat,
    snapshot?.databaseEpoch,
    fallbackChatEvents,
  );

  const isWorkOwner =
    target.kind === "owner" ||
    (!!resolvedChat &&
      target.campaignId !== undefined &&
      resolvedChat.campaign?.id === target.campaignId &&
      !resolvedChat.customAgentId);

  const targetLabel = target.kind === "owner" ? undefined : target.label;
  const title = workerRun
    ? (targetLabel ?? workerLabel(chats, workerRun))
    : isWorkOwner
      ? "Work Owner"
      : (customAgent?.name ??
        targetLabel ??
        (resolvedChat ? conversationTitle(chats, resolvedChat) : "Agent"));

  const customHandle = customAgent?.handle ?? customAgent?.agentHandle;
  const icon = workerRun
    ? workerRun.record.handle && handleIconUrl(workerRun.record.handle)
    : isWorkOwner
      ? workOwnerIconUrl
      : customHandle
        ? handleIconUrl(customHandle)
        : undefined;

  const titleContent = (
    <span className="campaign-agent-chat-modal-title">
      {icon && <img className="campaign-row-icon" src={icon} alt="" width={16} height={16} />}
      <span>{title}</span>
    </span>
  );

  const loadingText = target.kind === "owner" ? "Opening Work Owner…" : "Opening chat…";

  return (
    <Modal
      title={title}
      titleContent={titleContent}
      headerActions={
        <Button
          type="button"
          kind="ghost"
          size="sm"
          className="campaign-agent-chat-modal-open-full"
          renderIcon={Maximize}
          disabled={busy}
          onClick={() => {
            onOpenFullChat();
            onClose();
          }}
        >
          Open in full Chat
        </Button>
      }
      busy={busy}
      size="lg"
      className="campaign-agent-chat-modal"
      onClose={onClose}
    >
      <div className="campaign-agent-chat-modal-body chat-conversations">
        {openError ? (
          <div className="campaign-agent-chat-modal-status">
            <ErrorNotice message={openError} />
          </div>
        ) : workerRun ? (
          <WorkerChat
            key={`campaign-modal-worker:${workerRun.record.id}`}
            elementId={`campaign-modal-chat-${workerRun.record.id}`}
            api={api}
            run={workerRun}
            label={title}
            orchestrated={snapshot?.workers.includes(workerRun.record.id) ?? false}
            events={workerTranscripts.events[workerRun.record.id] ?? []}
            active={!selectionPending}
            hidden={false}
            selectionPending={selectionPending}
            compact
            request={undefined}
            loading={
              !liveIds.includes(workerRun.record.id) &&
              workerTranscripts.events[workerRun.record.id] === undefined &&
              !workerTranscripts.errors[workerRun.record.id]
            }
            historyError={workerTranscripts.errors[workerRun.record.id]}
            onRetry={workerTranscripts.retry}
            onCopied={onCopied}
            onBusyChange={(_, nextBusy) => setBusy(nextBusy)}
          />
        ) : resolvedChat ? (
          <ChatPage
            key={
              resolvedChat.kind === "relay"
                ? `campaign-modal:${chatDraftKey(resolvedChat)}`
                : `campaign-modal:${database}:${resolvedChat.projectId}:${projectChatIdentity(resolvedChat.run?.id, resolvedChat.directory)}`
            }
            api={api}
            chat={{ ...resolvedChat, title }}
            hidden={false}
            selectionPending={selectionPending}
            compact
            events={chatEvents}
            request={undefined}
            database={resolvedChat.kind === "relay" ? null : database}
            commands={resolvedChat.kind === "relay" ? [] : (snapshot?.commands ?? [])}
            runs={snapshot?.runs ?? []}
            customAgents={customAgents}
            reviews={snapshot?.reviews ?? []}
            providers={providers}
            onBusyChange={setBusy}
            onReview={(reviewId) => {
              onReview(reviewId);
              onClose();
            }}
            onRevisionPreview={(preview) => {
              if (preview.scope.kind === "relay") {
                onRevisionPreview(preview);
              } else {
                onFileAction(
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
              onClose();
            }}
            active={!selectionPending}
            onCopied={onCopied}
          />
        ) : (
          <p className="campaign-agent-chat-modal-status" role="status">
            {loadingText}
          </p>
        )}
      </div>
    </Modal>
  );
}
