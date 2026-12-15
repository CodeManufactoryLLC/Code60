import { type ReactNode, useEffect, useId, useMemo, useState } from "react";
import {
  type ApplicationClient,
  asSentence,
  type ChatDelivery,
  type DesktopRun,
  isSignInRequired,
} from "../bridge/index.js";
import type { RunEvent } from "../core/index.js";
import { Button } from "./carbon/button.js";
import { ChatComposer } from "./chat-composer.js";
import { useChatDraft } from "./chat-draft.js";
import {
  chatFailureReason,
  latestActivityEvent,
  liveStatus,
  sessionStatus,
} from "./chat-presentation.js";
import { chatHistory, chatTail, type SessionNotice } from "./chat-timeline.js";
import { ChatTranscript } from "./chat-transcript.js";
import type { OpenChat } from "./chats.js";
import { useOpenPage } from "./open-page.js";
import { usePendingPrompt } from "./pending-prompt.js";
import { QueuedMessages } from "./queued-messages.js";
import { continueBlocker } from "./recovery.js";
import { SessionInfo } from "./session-info.js";
import { statusSpec } from "./session-presentation.js";
import { transcript } from "./transcript.js";
import { useWorkerActions } from "./worker-actions.js";

const endedStatuses = new Set(["finished", "failed", "cancelled", "timed_out", "interrupted"]);

export function WorkerChat({
  api,
  run,
  label,
  orchestrated,
  events,
  active,
  hidden = !active,
  selectionPending = false,
  request,
  loading,
  historyError,
  onRetry,
  onCopied,
  notice,
  elementId,
  compact = false,
}: {
  api: ApplicationClient;
  run: DesktopRun;
  /** Defaults to the provider and short run ID. */
  label?: string;
  orchestrated: boolean;
  events: readonly RunEvent[];
  active: boolean;
  hidden?: boolean;
  selectionPending?: boolean;
  request: OpenChat | undefined;
  loading: boolean;
  historyError: string | undefined;
  onRetry(): void;
  onCopied?: (() => void) | undefined;
  notice?: ReactNode;
  elementId?: string | undefined;
  compact?: boolean;
}) {
  const id = run.record.id;
  const titleId = useId();
  const draftKey = `code60.workerDraft:${id}`;
  const draftState = useChatDraft(draftKey);
  const { draft } = draftState;
  const { error, busy, act } = useWorkerActions(api, id);
  const openPage = useOpenPage();
  const [visible, setVisible] = useState(300);
  const [follow, setFollow] = useState(0);
  const [editNotice, setNotice] = useState("");
  // What this view asked for, so the status names it instead of guessing from "busy".
  const [requested, setRequest] = useState<"continue" | "reply" | "cancel" | null>(null);
  const echo = usePendingPrompt(events, id);
  const status = run.view?.status ?? run.record.status;
  const ended = endedStatuses.has(status);
  const blocker = run.relay
    ? ended
      ? "This Relay worker has ended. Ask Relay to dispatch a new worker explicitly."
      : undefined
    : run.record.base === null
      ? "No baseline was captured for this run. Start a new isolated worker after setting up Git."
      : ended
        ? continueBlocker(run)
        : undefined;
  const inactive = ended && run.record.discardedAt !== undefined;
  const editable = run.view?.status === "idle" && !run.view.stopping && !run.view.modeChanging;
  const resumable = ended && blocker === undefined;
  const working = ["running", "waiting"].includes(status);
  // While a turn runs the field stays editable: a reply waits in the queue or interrupts the turn.
  const turnRunning = working && !!run.view && !run.view.stopping && !blocker && !inactive;
  const sendable = !blocker && (editable || resumable || turnRunning);
  const queued = run.queued ?? [];
  const blocks = useMemo(() => transcript(events), [events]);
  const presentation = run.view ? sessionStatus(run.view) : statusSpec[status];
  const runPending = run.view?.pending ?? [];
  // Each failure keeps its own notice and its own way out, so a failed action never hides why
  // the subagent stopped.
  const failure = ["failed", "timed_out", "interrupted"].includes(status)
    ? asSentence(chatFailureReason(status, run.record.reason) ?? "")
    : "";
  const actionError = error || editNotice || draftState.storageError;
  const target = request?.id === id ? request : undefined;

  const blockCount = blocks.length;
  const targetBlock =
    target?.eventIndex === undefined
      ? -1
      : blocks.findIndex((block) => block.key === String(target.eventIndex));
  useEffect(() => {
    // A search result outside the rendered window widens it before the reveal.
    if (active && !loading && targetBlock >= 0 && blockCount - targetBlock > visible)
      setVisible(blockCount - targetBlock);
  }, [active, loading, targetBlock, blockCount, visible]);
  async function send(text: string, delivery?: ChatDelivery) {
    if (!sendable || busy || !text.trim()) return false;
    const sent = draftState.sent();
    if (sent.text.trim() === text) text = sent.text;
    // A queued reply is not a prompt yet: it shows in the queue tray, never as a sent bubble.
    const queueing = turnRunning && delivery !== "interrupt";
    if (!queueing) {
      echo.begin(text);
      setFollow((count) => count + 1);
      setRequest(resumable ? "continue" : "reply");
    }
    const accepted = await act(
      resumable
        ? { type: "continue", id, text }
        : { type: "reply", id, text, ...(turnRunning ? { delivery: delivery ?? "queue" } : {}) },
    );
    setRequest(null);
    if (!queueing) echo.settle(accepted);
    if (accepted) draftState.clear(sent);
    return accepted;
  }
  const live = active
    ? liveStatus({
        run: run.view,
        pending: busy ? requested : null,
        latest: latestActivityEvent(events),
      })
    : null;
  const notices: SessionNotice[] = [
    ...(notice ? [{ id: "project", tone: "warning" as const, text: "" }] : []),
    ...(failure ? [{ id: "failure", tone: "error" as const, text: failure }] : []),
    ...(historyError ? [{ id: "history-error", tone: "error" as const, text: historyError }] : []),
    ...(actionError ? [{ id: "action-error", tone: "error" as const, text: actionError }] : []),
    ...(run.record.branch === null
      ? [
          {
            id: "direct",
            tone: "warning" as const,
            text: "This agent works directly in your folder. Changes are not isolated; diff and discard are unavailable.",
          },
        ]
      : []),
  ];
  // The record is only re-read when it changes; current state is appended each render.
  const history = useMemo(
    () => chatHistory({ events, status, visible }),
    [events, status, visible],
  );
  const earlier = history.earlier;
  const items = [
    ...history.items,
    ...chatTail({ events, live, pendingPrompt: echo.pending, approvals: runPending, notices }),
  ];
  const promptControls = (
    <SessionInfo
      harness={run.record.agent}
      state={run.view?.sessionState ?? run.record.sessionState}
      sessionId={id}
      active={active}
      ended={ended}
      editable={!inactive && editable && !busy}
      changing={!!run.view?.modeChanging}
      onSaveDefault={
        inactive
          ? undefined
          : () => {
              void act({ type: "save-model-default", id });
            }
      }
      onMode={(change) => {
        void act({ type: "set-mode", id, change });
      }}
    />
  );
  const relayDetail = run.relay
    ? `${
        run.relay.workspaceMode === "direct"
          ? "Undo in Relay also rewinds manual edits since the checkpoint. "
          : ""
      }${
        run.relay.exploratory
          ? "Exploratory worker: its changes stay in its worktree and are never merged automatically. "
          : ""
      }Showing a bounded live transcript; original source remains on disk.${
        run.historyIncomplete ? " Earlier activity is omitted from this view." : ""
      }`
    : undefined;
  return (
    <main
      className="orchestration-chat-page worker-chat-page"
      id={elementId ?? `chat-${id}`}
      aria-labelledby={titleId}
      hidden={hidden}
      inert={selectionPending}
      data-navigation-pending={selectionPending || undefined}
      aria-busy={selectionPending || undefined}
    >
      <header className="orchestration-chat-heading worker-chat-heading">
        <div className="worker-chat-identity">
          <h2 id={titleId} className="sr-only">
            {label ?? `${run.record.agent} / ${id.slice(-6)}`}
          </h2>
          <div className="status-label worker-chat-subtitle" data-status={status}>
            {run.view?.stopping
              ? "Stopping agent…"
              : busy && resumable
                ? "Resuming session…"
                : presentation.label}
          </div>
          {run.relay && (
            <span
              className="status-label worker-chat-location"
              data-tooltip={relayDetail}
              aria-description={relayDetail}
            >
              {run.relay.cwd} ({run.relay.workspaceMode})
            </span>
          )}
        </div>
        {orchestrated && (
          <span className="status-label chat-worker-label" title="Dispatched by an orchestrator.">
            Orchestrator worker
          </span>
        )}
      </header>
      <div className="chat-surface" data-compact={compact || undefined}>
        <ChatTranscript
          scrollKey={id}
          active={active}
          label={label ?? "Worker conversation"}
          items={items}
          earlier={earlier}
          onShowEarlier={() => setVisible((count) => count + 300)}
          empty={
            loading ? (
              <p className="chat-empty muted">Loading…</p>
            ) : (
              <p className="chat-empty muted">
                {sendable
                  ? "Send a prompt below to start this agent's first turn."
                  : "Agent activity will appear here."}
              </p>
            )
          }
          openLink={api.openWebLink}
          onCopied={onCopied}
          target={
            target?.eventIndex === undefined || loading
              ? undefined
              : { eventIndex: target.eventIndex, serial: target.serial }
          }
          noticeContent={(item) => (item.id === "project" ? notice : undefined)}
          noticeActions={(item) =>
            item.id === "history-error" ? (
              <Button type="button" className="small" onClick={onRetry}>
                Retry reads
              </Button>
            ) : item.id === "failure" && isSignInRequired(item.text) && openPage ? (
              <Button type="button" className="small" onClick={() => openPage("providers")}>
                Open Providers
              </Button>
            ) : null
          }
          onAnswer={(permissionId, answer) =>
            api.action({ type: "permission", id: permissionId, answer })
          }
          follow={follow}
        />
        <ChatComposer
          active={active}
          present={!hidden}
          label="Message"
          draft={draft}
          onEdit={draftState.edit}
          onSend={send}
          canSend={sendable && !busy}
          disabled={!sendable || busy}
          busy={turnRunning}
          hideInput={inactive}
          stop={
            working && run.view && !run.view.stopping && !busy
              ? async () => {
                  setRequest("cancel");
                  await act({ type: "cancel", id });
                  setRequest(null);
                }
              : undefined
          }
          focus={target?.compose ? target.serial : undefined}
          controls={promptControls}
          tray={
            inactive ? (
              <p role="status">Agent is inactive. Its worktree was deleted.</p>
            ) : blocker ? (
              <p role="status">{blocker}</p>
            ) : queued.length ? (
              <QueuedMessages
                items={queued}
                held={!!run.queueHeld}
                disabled={busy}
                draftDirty={!!draft.trim()}
                onEdit={(item) => {
                  const sent = draftState.sent();
                  void act({ type: "edit-queued", id, itemId: item.id }, (result) => {
                    if (typeof result !== "object" || Array.isArray(result)) return;
                    if (result.type !== "queue-edited") return;
                    if (!draftState.restore(sent, result.item.text))
                      setNotice(
                        `A newer draft was kept. The queued reply you took out was: ${result.item.text}`,
                      );
                  });
                }}
                onRemove={(item) => void act({ type: "remove-queued", id, itemId: item.id })}
                onSendNow={(item) => void act({ type: "send-queued-now", id, itemId: item.id })}
                onClear={() => void act({ type: "clear-queue", id })}
                onResume={() => void act({ type: "resume-queue", id })}
              />
            ) : undefined
          }
        />
      </div>
    </main>
  );
}
