import { DismissibleTag } from "@carbon/react";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type ApplicationClient,
  asSentence,
  type ChatDelivery,
  type Command,
  chatMailAddresses,
  type DesktopRun,
  isSignInRequired,
  type OrchestrationChat,
  type QueuedMessage,
  type ReviewSummary,
} from "../bridge/index.js";
import type { RunEvent } from "../core/index.js";
import { AskPageBar, sentPage } from "./ask-page-bar.js";
import type { AskPage } from "./ask-store.js";
import { AttachButton } from "./attach-button.js";
import { Button } from "./carbon/button.js";
import type { ChangedFilesStore } from "./changed-files.js";
import { ChangesTag } from "./changes-tag.js";
import { ChatComposer } from "./chat-composer.js";
import {
  attachmentKey,
  attachmentLabel,
  type ChatAttachment,
  chatDraftKey,
  useChatDraft,
} from "./chat-draft.js";
import { readChatFiles } from "./chat-files.js";
import {
  chatFailureReason,
  continueAfterLimitText,
  delegatedActivity,
  latestActivityEvent,
  limitNoticeText,
  limitStop,
  liveStatus,
} from "./chat-presentation.js";
import { ChatTimers } from "./chat-schedule-list.js";
import { chatHistory, chatTail, type SessionNotice } from "./chat-timeline.js";
import { ChatTranscript } from "./chat-transcript.js";
import type { OpenChat } from "./chats.js";
import { CommandMessage, invokedCommand } from "./command-composer.js";
import { useConversationRevisions } from "./conversation-revisions.js";
import { errorMessage } from "./error-message.js";
import { ExportChatButton } from "./export-chat-button.js";
import { MailboxTag } from "./mailbox-tag.js";
import { useOpenPage } from "./open-page.js";
import { useOrchestratorActions } from "./orchestrator-actions.js";
import { usePendingPrompt } from "./pending-prompt.js";
import { QueuedMessages } from "./queued-messages.js";
import { scrollbackItems, useRelayScrollback } from "./relay-scrollback.js";
import type { ReviewPreview } from "./review-actions.js";
import { SessionInfo } from "./session-info.js";
import { showOpened, useShowChat } from "./shown-view.js";
import { transcript } from "./transcript.js";

/** Splits draft attachments into the send request's saved references and attached file text. */
export function attachmentFields(attachments: readonly ChatAttachment[]) {
  const references = attachments.flatMap((item) => (item.kind === "file" ? [] : [item.reference]));
  const files = attachments.flatMap((item) =>
    item.kind === "file" ? [{ name: item.name, text: item.text }] : [],
  );
  return {
    ...(references.length ? { references } : {}),
    ...(files.length ? { files } : {}),
  };
}

function feedbackAt(review: ReviewSummary, chatId: string | undefined, turn: number) {
  return (
    review.chatId === chatId &&
    review.submissions.some(
      (batch) =>
        (batch.deliveredChatId ?? review.originChatId) === chatId && batch.deliveredTurn === turn,
    )
  );
}

/** A chat action's target: the chat's ID, or the open project whose current chat it means. */
function chatTarget(id: string | undefined, chat: OrchestrationChat | undefined) {
  if (id !== undefined || chat?.projectId === undefined) return { id: id ?? null };
  return { id: null, projectId: chat.projectId };
}

export function ChatPage({
  api,
  chat,
  startOnSend,
  hidden = false,
  events,
  database,
  active,
  runs,
  reviews = [],
  commands = [],
  providers = [],
  onReview,
  onRevisionPreview,
  onCopied,
  notice,
  questions,
  request,
  selectionPending = false,
  compact = false,
  timerTarget,
  changes,
  page,
  continueTemplate,
}: {
  api: ApplicationClient;
  chat: OrchestrationChat | undefined;
  /** An empty composer can create its conversation on the first explicit send. */
  startOnSend?: { draftKey: string; open(): Promise<string> } | undefined;
  hidden?: boolean;
  selectionPending?: boolean;
  compact?: boolean;
  /** Embedded chats can place their timer button in the surrounding header. */
  timerTarget?: HTMLElement | null;
  events: readonly RunEvent[];
  database: string | null;
  active: boolean;
  runs: readonly DesktopRun[];
  reviews?: ReviewSummary[];
  commands?: readonly Command[];
  providers?: readonly { id: string; name: string; logo: string }[];
  onReview?(id: string): void;
  onRevisionPreview?(preview: ReviewPreview): void;
  onCopied?: (() => void) | undefined;
  /** A project requirement, read with the session's other notices. */
  notice?: ReactNode;
  /** What the agent asks the person, at the end of the chat. */
  questions?: ReactNode;
  request?: OpenChat | undefined;
  /** In the Ask drawer: the page the person is looking at, sent with each Relay message. */
  page?: AskPage | undefined;
  /** The project chat's Changes tab store; its totals show above the composer. */
  /** The shown conversation's changes tag: its own reviews, read through the Changes tab's store. */
  changes?:
    | {
        store: ChangedFilesStore;
        reviews: readonly ReviewSummary[];
        project: string;
        onOpen(): void;
      }
    | undefined;
  /** The effective `task.continue-after-limit` template; the built-in text when absent. */
  continueTemplate?: string | undefined;
}) {
  const openPage = useOpenPage();
  const showChat = useShowChat();
  const id = useId();
  const run = chat?.run;
  const relay = chat?.kind === "relay";
  const available = !!database || relay;
  const key = startOnSend?.draftKey ?? chatDraftKey(chat);
  const draftState = useChatDraft(key, run?.id, chat?.conversationId);
  const { draft } = draftState;
  const {
    pending,
    error: actionError,
    setError,
    action,
  } = useOrchestratorActions(api, database, key, relay);
  const [opening, setOpening] = useState(false);
  const busy = opening || pending !== null;
  const error = actionError || draftState.storageError;
  const [visible, setVisible] = useState(300);
  const [queuedSend, setQueuedSend] = useState<string | null>(null);
  const [composerFocus, setComposerFocus] = useState(0);
  const [planAccepting, setPlanAccepting] = useState(false);
  const [follow, setFollow] = useState(0);
  const [fileNotices, setFileNotices] = useState<readonly string[]>([]);
  // The page the person removed from this chat's messages, until they open another page.
  const [removedPage, setRemovedPage] = useState<string>();
  const shownPage = relay ? sentPage(page, removedPage) : undefined;
  const lastFocusedKey = useRef("");
  const prevAttachments = useRef({ key, count: draftState.attachments.length });
  const shown = active && !hidden;
  const echo = usePendingPrompt(events, key);
  const scrollback = useRelayScrollback(api, relay ? chat : undefined, shown);
  const revisionFlow = useConversationRevisions({
    api,
    chat,
    reviews,
    runs,
    active: shown,
    onPreview: onRevisionPreview,
  });
  const working = (run?.status === "running" || run?.status === "waiting") && run.turns > 0;
  const connecting = run?.status === "queued" || (run?.status === "running" && run.turns === 0);
  const ready =
    available &&
    chat?.checkpoint?.phase !== "undoing" &&
    !!run &&
    (run.status === "idle" ||
      !!chat?.restored ||
      !["queued", "running", "waiting"].includes(run.status)) &&
    !run.stopping &&
    !run.modeChanging;
  const ended = run && !["queued", "running", "waiting", "idle"].includes(run.status);
  // A turn is running: a new message waits in the backend queue or interrupts the turn.
  const turnRunning = !!working && available && !run?.stopping && !chat?.restored;
  const queued = chat?.queued ?? [];
  const schedules = chat?.schedules ?? [];
  const target = request?.id === run?.id ? request : undefined;
  const blocks = useMemo(() => transcript(events), [events]);
  const blockCount = blocks.length;
  const targetBlock =
    target?.eventIndex === undefined
      ? -1
      : blocks.findIndex((block) => block.key === String(target.eventIndex));
  useEffect(() => {
    // A search result outside the rendered window widens it before the reveal.
    if (shown && targetBlock >= 0 && blockCount - targetBlock > visible)
      setVisible(blockCount - targetBlock);
  }, [shown, targetBlock, blockCount, visible]);
  const latestRequest = events.findLastIndex(
    (event) => event.type === "prompt" && event.origin !== "automatic",
  );
  const failed = run && ["failed", "timed_out", "interrupted"].includes(run.status);
  // The run's own failure and a failed action in this chat are separate notices, so a failed
  // save never hides why the session stopped.
  const failure = asSentence(
    chatFailureReason(run?.status, chat?.error || (failed ? run.reason : undefined)) ?? "",
  );
  // Derived from events, so any later prompt withdraws Continue without a flag to clear.
  const limited = run?.status === "idle" ? limitStop(events) : undefined;
  const continuing = useRef(false);
  const draftPlan = !relay ? chat?.plans?.find((plan) => plan.state === "draft") : undefined;
  const undoing = chat?.checkpoint?.phase === "undoing";
  const live = liveStatus({
    run,
    activity: chat?.activity,
    pending,
    latest: latestActivityEvent(events),
    delegated: delegatedActivity(chat?.workers ?? [], runs),
  });
  const notices: SessionNotice[] = [
    ...(notice ? [{ id: "project", tone: "warning" as const, text: "" }] : []),
    ...(questions ? [{ id: "questions", tone: "info" as const, text: "" }] : []),
    ...(failure ? [{ id: "failure", tone: "error" as const, text: failure }] : []),
    ...(error ? [{ id: "action-error", tone: "error" as const, text: error }] : []),
    ...(relay && chat?.historySaving === "unavailable"
      ? [
          {
            id: "history",
            tone: "warning" as const,
            text: "History not saved",
          },
        ]
      : []),
    ...(undoing
      ? [
          {
            id: "undo",
            tone: "error" as const,
            text: "Undo needs recovery",
          },
        ]
      : []),
    ...(limited ? [{ id: "limit", tone: "info" as const, text: limitNoticeText(limited) }] : []),
    ...(draftPlan && run
      ? [
          {
            id: "plan",
            tone: "info" as const,
            text: `Plan ready for review: ${draftPlan.title}`,
          },
        ]
      : []),
  ];
  const cards = revisionFlow.cards;
  const revisionKeys = JSON.stringify(
    cards.map((card) => [card.key, card.at, card.summary.originChatId]),
  );
  const hasRevisionNotes = revisionFlow.footer !== null;
  const status = run?.status ?? "interrupted";
  const chatId = run?.id;
  // The record is only re-read when it changes; current state is appended each render.
  const history = useMemo(
    () =>
      chatHistory({
        events,
        status,
        visible,
        revisions: [
          ...(JSON.parse(revisionKeys) as [string, string, string | null][]).map(
            ([key, at, origin]) => ({ id: key, at, here: origin === chatId }),
          ),
          // Capture failures and partial results follow the cards they describe.
          ...(hasRevisionNotes ? [{ id: "footer", at: "", here: false }] : []),
        ],
      }),
    [events, status, chatId, visible, revisionKeys, hasRevisionNotes],
  );
  const earlier = history.earlier;
  // Saved messages sit above the live conversation once all of it is shown.
  const saved = useMemo(
    () => (relay && earlier === 0 ? scrollbackItems(scrollback.state) : []),
    [relay, earlier, scrollback.state],
  );
  const loadOlder = scrollback.loadOlder;
  const reachTop = useMemo(
    () =>
      relay ? (earlier > 0 ? () => setVisible((count) => count + 300) : loadOlder) : undefined,
    [relay, earlier, loadOlder],
  );
  const items = [
    ...saved,
    ...history.items,
    ...chatTail({
      events,
      live,
      pendingPrompt: echo.pending,
      approvals: run?.pending ?? [],
      sessionApprovals: run?.sessionApprovals,
      notices,
    }),
  ];
  useEffect(() => {
    void key;
    setError("");
    setVisible(300);
    setQueuedSend(null);
    setFileNotices([]);
  }, [setError, key]);
  useEffect(() => {
    if (!shown || selectionPending || !available || !run || ended) return;
    if (typeof document !== "undefined" && document.querySelector('dialog[open], [role="dialog"]'))
      return;
    if (lastFocusedKey.current === key) return;
    lastFocusedKey.current = key;
    setComposerFocus((count) => count + 1);
  }, [shown, selectionPending, available, run, ended, key]);
  useEffect(() => {
    const previous = prevAttachments.current;
    const count = draftState.attachments.length;
    prevAttachments.current = { key, count };
    if (shown && previous.key === key && count > previous.count) {
      setComposerFocus((value) => value + 1);
    }
  }, [shown, key, draftState.attachments.length]);
  async function attachFiles(files: readonly File[]) {
    const { added, refused } = await readChatFiles(files, draftState.room());
    const notices = refused.map((item) => item.message);
    for (const file of added) {
      const result = draftState.attach({ kind: "file", ...file });
      if (!result.ok && result.reason === "limit-reached")
        notices.push(
          `Attachment limit reached (${result.limit} max). ${file.name} was not attached.`,
        );
    }
    setFileNotices(notices);
  }
  async function send(submitted: string, delivery?: ChatDelivery) {
    if (busy || (!run && !startOnSend) || (!submitted.trim() && !draftState.attachments.length))
      return false;
    if (!startOnSend && !ready && !turnRunning) {
      if (connecting && !chat?.restored) setQueuedSend(submitted);
      return false;
    }
    setQueuedSend(null);
    const sent = draftState.sent();
    const text = sent.text.trim() === submitted ? sent.text : submitted;
    const command = relay ? undefined : invokedCommand(commands, text);
    // A queued message is not a prompt yet: it shows in the queue tray, never as a sent bubble.
    const queueing = turnRunning && delivery !== "interrupt";
    if (!queueing) {
      echo.begin(text);
      setFollow((count) => count + 1);
    }
    // Use the returned run, even if a snapshot arrives before the open request resolves.
    // The backend queues the message while the provider connects.
    let targetId = run?.id;
    if (!targetId && startOnSend) {
      setOpening(true);
      setError("");
      try {
        targetId = await startOnSend.open();
      } catch (cause) {
        setError(errorMessage(cause, "Could not start the Work Owner."));
        echo.settle(false);
        return false;
      } finally {
        setOpening(false);
      }
    }
    if (!targetId) return false;
    const accepted = await action({
      type: "send",
      id: targetId,
      text,
      ...attachmentFields(sent.attachments),
      ...(shownPage ? { page: shownPage.page } : {}),
      ...(command ? { command: command.name } : {}),
      ...(turnRunning ? { delivery: delivery ?? "queue" } : {}),
    });
    if (!queueing) echo.settle(accepted);
    if (accepted) {
      draftState.clear(sent);
      setFileNotices([]);
    }
    return accepted;
  }
  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    if (!ready || busy || !queuedSend || !run) return;
    const next = queuedSend;
    setQueuedSend(null);
    void sendRef.current(next);
  }, [ready, busy, queuedSend, run]);
  async function continueAfterLimit() {
    if (!limited || !run || busy || !ready || continuing.current) return;
    continuing.current = true;
    try {
      const text = continueAfterLimitText(limited, continueTemplate);
      echo.begin(text);
      setFollow((count) => count + 1);
      echo.settle(await action({ type: "send", id: run.id, text }));
    } finally {
      continuing.current = false;
    }
  }
  async function acceptDraftPlan() {
    if (!draftPlan || planAccepting) return;
    setPlanAccepting(true);
    setError("");
    try {
      await api.planAction({
        type: "accept",
        chatId: draftPlan.chatId,
        planId: draftPlan.id,
        revision: draftPlan.revision,
      });
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPlanAccepting(false);
    }
  }
  async function undoRequest() {
    const undoId = run?.id ?? (relay ? chat?.conversationId : undefined);
    if (!undoId || !chat?.checkpoint || busy) return;
    const sent = draftState.sent();
    await action(
      {
        type: "undo-request",
        id: undoId,
        checkpointId: chat.checkpoint.id,
        replacesDraft: !!sent.text || sent.attachments.length > 0,
      },
      (result) => {
        if (result.type !== "rewound") return;
        if (!draftState.restore(sent, result.text, result.references, result.files))
          setError("Undo finished, but a newer draft was preserved.");
      },
    );
  }
  function editQueued(item: QueuedMessage) {
    if (!run) return;
    const sent = draftState.sent();
    void action({ type: "edit-queued", id: run.id, itemId: item.id }, (result) => {
      if (result.type !== "queue-edited") return;
      const { text, references, files } = result.item;
      if (!draftState.restore(sent, text, references, files))
        setError(`A newer draft was kept. The queued message you took out was: ${text}`);
    });
  }
  const switchTargetId = run?.id ?? (relay ? chat?.conversationId : undefined);
  const providerEditable =
    !busy && (ready || (relay && !run && !!chat?.conversationId && !undoing));
  const attach = (
    <AttachButton
      disabled={!available || (!run && !startOnSend) || busy}
      onFiles={(files) => void attachFiles(files)}
    />
  );
  const controls = startOnSend ? (
    attach
  ) : (
    <SessionInfo
      leading={
        <>
          {attach}
          <ExportChatButton title={chat?.title ?? (relay ? "Relay" : "Chat")} blocks={blocks} />
        </>
      }
      harness={run?.agent}
      sessionId={switchTargetId ?? ""}
      active={active}
      state={run?.sessionState}
      ended={!!ended}
      connecting={!!connecting}
      editable={ready && !busy}
      changing={!!run?.modeChanging || pending === "set-mode"}
      providers={providers}
      providerEditable={providerEditable}
      switchingProvider={pending === "switch-provider"}
      onSwitchProvider={
        switchTargetId
          ? (provider) => {
              void action({ type: "switch-provider", id: switchTargetId, provider });
            }
          : undefined
      }
      onSaveDefault={() => {
        if (run) void action({ type: "save-model-default", id: run.id });
      }}
      onMode={(change) => {
        if (run) void action({ type: "set-mode", id: run.id, change });
      }}
    />
  );
  // Everything about the draft itself sits with the draft, above the text.
  const tray =
    (relay && page) ||
    queued.length ||
    queuedSend ||
    draftState.attachments.length > 0 ||
    fileNotices.length > 0 ? (
      <>
        {relay && page && (
          <AskPageBar
            page={page}
            included={!!shownPage}
            disabled={busy}
            onRemove={() => setRemovedPage(JSON.stringify(page.page))}
            onInclude={() => setRemovedPage(undefined)}
          />
        )}
        {run && (
          <QueuedMessages
            items={queued}
            held={!!chat?.queueHeld}
            disabled={busy || !available}
            draftDirty={!!draft.trim() || draftState.attachments.length > 0}
            onEdit={editQueued}
            onRemove={(item) => void action({ type: "remove-queued", id: run.id, itemId: item.id })}
            onSendNow={(item) =>
              void action({ type: "send-queued-now", id: run.id, itemId: item.id })
            }
            onClear={() => void action({ type: "clear-queue", id: run.id })}
            onResume={() => void action({ type: "resume-queue", id: run.id })}
          />
        )}
        {queuedSend && (
          <p className="composer-connecting-status" role="status">
            Your message will send once connected.{" "}
            <Button
              variant="quiet"
              type="button"
              className="small"
              onClick={() => setQueuedSend(null)}
            >
              Cancel queued send
            </Button>
          </p>
        )}
        {fileNotices.map((notice) => (
          <p className="chat-attachment-notice" role="status" key={notice}>
            {notice}
          </p>
        ))}
        {!!draftState.attachments.length && (
          <ul className="composer-tags" aria-label="Attachments">
            {draftState.attachments.map((attachment, index) => {
              const label = attachmentLabel(attachment);
              return (
                <li key={attachmentKey(attachment)}>
                  <DismissibleTag
                    size="sm"
                    type="gray"
                    text={label}
                    title={`Remove ${label}`}
                    dismissTooltipLabel={`Remove ${label}`}
                    disabled={busy}
                    onClose={() => draftState.remove(index)}
                  />
                </li>
              );
            })}
          </ul>
        )}
        {!!draftState.attachments.length && !draft.trim() && (
          <Button
            type="button"
            className="chat-attachments-send"
            disabled={!available || busy || (!startOnSend && (!run || (!ready && !turnRunning)))}
            onClick={() => void send("", turnRunning ? "queue" : undefined)}
          >
            {turnRunning ? "Queue attachments" : "Send attachments"}
          </Button>
        )}
      </>
    ) : undefined;
  const session = JSON.stringify([key, chat?.conversationId, chat?.generation]);
  const title = chat?.title ?? (relay ? "Relay" : "Chat");
  const timers =
    shown && !selectionPending && run && schedules.length > 0 ? (
      <ChatTimers
        key={session}
        target={timerTarget}
        busy={busy}
        schedules={schedules}
        disabled={busy || !available}
        onPause={(schedule, paused) =>
          void action({
            type: paused ? "pause-schedule" : "resume-schedule",
            id: run.id,
            scheduleId: schedule.scheduleId,
          })
        }
        onEnd={(schedule) =>
          void action({ type: "end-schedule", id: run.id, scheduleId: schedule.scheduleId })
        }
      />
    ) : null;
  return (
    <main
      className="orchestration-chat-page"
      aria-labelledby={id}
      hidden={hidden}
      inert={selectionPending}
      data-navigation-pending={selectionPending || undefined}
      aria-busy={selectionPending || undefined}
      data-chat-id={run?.id}
    >
      {timers && timerTarget === undefined ? (
        <header className="chat-timer-header">
          <h1 id={id}>{title}</h1>
          {timers}
        </header>
      ) : (
        <>
          <h1 id={id} className="sr-only">
            {title}
          </h1>
          {timers}
        </>
      )}
      <div className="chat-surface" data-compact={compact || undefined}>
        <ChatTranscript
          scrollKey={session}
          active={shown}
          label={title}
          items={items}
          earlier={earlier}
          onShowEarlier={() => setVisible((count) => count + 300)}
          onReachTop={reachTop}
          openLink={api.openWebLink}
          readDelivered={api.deliveredText}
          onCopied={onCopied}
          target={
            target?.eventIndex === undefined
              ? undefined
              : { eventIndex: target.eventIndex, serial: target.serial }
          }
          promptContent={
            relay ? undefined : (text) => <CommandMessage text={text} commands={commands} />
          }
          promptActions={(item) =>
            item.index === latestRequest &&
            chat?.checkpoint && (
              <Button
                variant="quiet"
                className="message-undo"
                type="button"
                disabled={busy}
                onClick={() => void undoRequest()}
              >
                Undo
              </Button>
            )
          }
          promptReplacement={(item) => {
            const turn = item.turn;
            const feedback =
              turn === undefined
                ? undefined
                : revisionFlow.summaries.find((review) => feedbackAt(review, run?.id, turn));
            if (!feedback) return undefined;
            const matched = target?.eventIndex === item.index;
            return (
              <article
                className={`event prompt${matched ? " search-match" : ""}`}
                data-event-index={item.index}
                tabIndex={-1}
                aria-label="Your review feedback"
              >
                <p>Feedback on {feedback.title}</p>
                <Button
                  variant="quiet"
                  type="button"
                  className="small"
                  onClick={() => {
                    const batch = feedback.submissions.find(
                      (batch) =>
                        (batch.deliveredChatId ?? feedback.originChatId) === run?.id &&
                        batch.deliveredTurn === turn,
                    );
                    if (batch && revisionFlow.showFeedback(feedback.id, batch.revisionId)) return;
                    if (!relay) onReview?.(feedback.id);
                  }}
                >
                  View submitted feedback
                </Button>
              </article>
            );
          }}
          revision={(revisionId) =>
            revisionId === "footer"
              ? revisionFlow.footer
              : cards.find((card) => card.key === revisionId)?.content
          }
          noticeContent={(item) =>
            item.id === "project" ? notice : item.id === "questions" ? questions : undefined
          }
          noticeActions={(item) =>
            item.id === "failure" ? (
              <>
                {isSignInRequired(item.text) && openPage && (
                  <Button type="button" className="small" onClick={() => openPage("providers")}>
                    Open Providers
                  </Button>
                )}
                {available && (!run || ended) && (
                  <Button
                    type="button"
                    className="small"
                    disabled={busy}
                    onClick={() =>
                      void action(
                        {
                          type: "restart",
                          ...chatTarget(run?.id ?? chat?.conversationId, chat),
                        },
                        // The restarted chat has a new run; keep showing it.
                        showOpened(showChat),
                      )
                    }
                  >
                    Retry
                  </Button>
                )}
              </>
            ) : item.id === "undo" ? (
              <Button
                type="button"
                className="small"
                disabled={busy}
                onClick={() => void undoRequest()}
              >
                Resume
              </Button>
            ) : item.id === "limit" ? (
              <Button
                type="button"
                className="small"
                disabled={busy || !ready}
                onClick={() => void continueAfterLimit()}
              >
                Continue
              </Button>
            ) : item.id === "plan" ? (
              <Button
                variant="primary"
                type="button"
                className="small"
                disabled={planAccepting || busy}
                onClick={() => void acceptDraftPlan()}
              >
                Accept plan
              </Button>
            ) : null
          }
          onAnswer={
            run
              ? (permissionId, answer) =>
                  api.orchestrationChatAction({
                    type: "permission",
                    id: run.id,
                    permissionId,
                    answer,
                  })
              : undefined
          }
          follow={follow}
        />
        {changes && !relay && (
          <ChangesTag
            store={changes.store}
            reviews={changes.reviews}
            project={changes.project}
            active={shown}
            onOpen={changes.onOpen}
          />
        )}
        {chat && (
          <MailboxTag
            api={api}
            addresses={chatMailAddresses(chat)}
            waiting={chat.mailbox?.waiting}
          />
        )}
        <ChatComposer
          key={session}
          active={shown}
          present={!hidden}
          label="Message"
          draft={draft}
          focus={composerFocus || undefined}
          canSend={
            !!available &&
            !busy &&
            (!!startOnSend ||
              (!!run && (!!ready || turnRunning || (!!connecting && !chat?.restored))))
          }
          busy={turnRunning}
          disabled={!available || (!run && !startOnSend) || pending === "undo-request"}
          commands={relay ? undefined : commands}
          onEdit={draftState.edit}
          onSend={send}
          stop={
            working && available && !busy && !run?.stopping
              ? () => action({ type: "cancel", ...chatTarget(run?.id, chat) })
              : undefined
          }
          controls={controls}
          tray={tray}
        />
      </div>
    </main>
  );
}
