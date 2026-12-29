import { DismissibleTag } from "@carbon/react";
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type ApplicationClient,
  asSentence,
  type ChatDelivery,
  type Command,
  type CustomAgentSummary,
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
import { AssistantChangeCardForm } from "./assistant-change-card.js";
import { AttachButton } from "./attach-button.js";
import { Button } from "./carbon/button.js";
import type { ChangedFilesStore } from "./changed-files.js";
import { ChangesTag } from "./changes-tag.js";
import { resolveChatAgentIcon } from "./chat-agent-icon.js";
import { ChatComposer } from "./chat-composer.js";
import {
  attachmentKey,
  attachmentLabel,
  type ChatAttachment,
  chatDraftKey,
  imageOf,
  useChatDraft,
} from "./chat-draft.js";
import { readChatFiles } from "./chat-files.js";
import { ImagePreview } from "./chat-image.js";
import { planTracker } from "./chat-plan.js";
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
import { CardAnswerMessage, CommandMessage, invokedCommand } from "./command-composer.js";
import { useConversationRevisions } from "./conversation-revisions.js";
import { type DecisionItem, DecisionStack } from "./decision-stack.js";
import { errorMessage } from "./error-message.js";
import { ExportChatButton } from "./export-chat-button.js";
import { MailboxTag } from "./mailbox-tag.js";
import { useOpenPage } from "./open-page.js";
import { OptionCardForm } from "./option-card.js";
import { useOrchestratorActions } from "./orchestrator-actions.js";
import { usePendingPrompt } from "./pending-prompt.js";
import { QueuedMessages } from "./queued-messages.js";
import { scrollbackItems, useRelayScrollback } from "./relay-scrollback.js";
import type { ReviewPreview } from "./review-actions.js";
import { SessionInfo } from "./session-info.js";
import { showOpened, useShowChat } from "./shown-view.js";
import { transcriptBuilder } from "./transcript.js";

/** Keep native images separate from saved references and attached text. */
export function attachmentFields(attachments: readonly ChatAttachment[]) {
  const references = attachments.flatMap((item) => ("reference" in item ? [item.reference] : []));
  const images = attachments.flatMap((item) => (item.kind === "image" ? [imageOf(item)] : []));
  const files = attachments.flatMap((item) =>
    item.kind === "file" ? [{ name: item.name, text: item.text }] : [],
  );
  return {
    ...(images.length ? { images } : {}),
    ...(references.length ? { references } : {}),
    ...(files.length ? { files } : {}),
  };
}

/** The feedback submission a review delivered to this chat at this turn, if any. */
function feedbackAt(review: ReviewSummary, chatId: string | undefined, turn: number) {
  return review.chatId === chatId
    ? review.submissions.find(
        (batch) =>
          (batch.deliveredChatId ?? review.originChatId) === chatId && batch.deliveredTurn === turn,
      )
    : undefined;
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
  customAgents = [],
  reviews = [],
  commands = [],
  providers = [],
  onReview,
  onRevisionPreview,
  onCopied,
  notice,
  questions,
  decisions,
  request,
  selectionPending = false,
  compact = false,
  timerTarget,
  changes,
  page,
  continueTemplate,
  onBusyChange,
}: {
  api: ApplicationClient;
  chat: OrchestrationChat | undefined;
  /** An empty composer can create its conversation on the first explicit send. */
  startOnSend?: { draftKey: string; open(): Promise<string> } | undefined;
  hidden?: boolean;
  selectionPending?: boolean;
  compact?: boolean;
  /** Embedded chats can place their timer button in the surrounding header. */
  timerTarget?: HTMLElement | null | undefined;
  events: readonly RunEvent[];
  database: string | null;
  active: boolean;
  runs: readonly DesktopRun[];
  customAgents?: readonly CustomAgentSummary[] | undefined;
  reviews?: ReviewSummary[];
  commands?: readonly Command[];
  providers?: readonly { id: string; name: string; logo: string }[];
  onReview?(id: string): void;
  onRevisionPreview?(preview: ReviewPreview): void;
  onCopied?: (() => void) | undefined;
  /** A project requirement, read with the session's other notices. */
  notice?: ReactNode;
  /** What the agent asks the person, at the end of the chat. */
  /** Said above the cards that wait for the person, such as an answer that was not delivered. */
  questions?: ReactNode;
  /** What else waits for the person in this chat: its campaign's questions and proposals. */
  decisions?: readonly DecisionItem[] | undefined;
  request?: OpenChat | undefined;
  /** In the Relay view: the page the person is looking at, sent with each Relay message. */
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
  /** Reports work this view must stay running to finish: a send, an action or a file read. */
  onBusyChange?: ((busy: boolean) => void) | undefined;
}) {
  const openPage = useOpenPage();
  const showChat = useShowChat();
  const id = useId();
  const run = chat?.run;
  const relay = chat?.kind === "relay";
  const agentIcon = useMemo(() => resolveChatAgentIcon(chat, customAgents), [chat, customAgents]);
  const available = !!database || relay;
  const key = startOnSend?.draftKey ?? chatDraftKey(chat);
  const draftState = useChatDraft(key, run?.id, chat?.conversationId);
  const { draft } = draftState;
  const {
    pending,
    error: actionError,
    setError,
    action,
    outcome,
  } = useOrchestratorActions(api, database, key, relay);
  const [opening, setOpening] = useState(false);
  // Reading is tracked on the shared draft, so a screenshot still decoding in Ask holds
  // Send in Chats too, and never joins a message sent without it.
  const busy = opening || pending !== null || draftState.reading;
  const hasImages = draftState.attachments.some((item) => item.kind === "image");
  const error = actionError || draftState.storageError;
  const [visible, setVisible] = useState(300);
  const [queuedSend, setQueuedSend] = useState<{
    text: string;
    revision: number;
    targetId: string;
  } | null>(null);
  // The latest callback, so a new function from the owner never re-reports the same state.
  const busyChange = useRef(onBusyChange);
  busyChange.current = onBusyChange;
  const unfinished = busy || queuedSend !== null;
  useEffect(() => {
    busyChange.current?.(unfinished);
  }, [unfinished]);
  useEffect(() => () => busyChange.current?.(false), []);
  const [composerFocus, setComposerFocus] = useState(0);
  const [follow, setFollow] = useState(0);
  const [fileNotices, setFileNotices] = useState<readonly string[]>([]);
  // The page the person removed from this chat's messages, until they open another page.
  const [removedPage, setRemovedPage] = useState<string>();
  const shownPage = relay ? sentPage(page, removedPage) : undefined;
  const lastFocusedKey = useRef("");
  const prevAttachments = useRef({ key, count: draftState.attachments.length });
  const shown = active && !hidden;
  const echo = usePendingPrompt(events, key, run?.status);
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
  // Kept across renders: a streamed event reads only itself, not the whole conversation again.
  const [buildTranscript] = useState(transcriptBuilder);
  const [trackPlan] = useState(planTracker);
  const blocks = useMemo(() => buildTranscript(events), [buildTranscript, events]);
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
  const undoing = chat?.checkpoint?.phase === "undoing";
  const live = liveStatus({
    run,
    activity: chat?.activity,
    pending: pending ?? (echo.sending ? "send" : null),
    latest: latestActivityEvent(events),
    delegated: delegatedActivity(chat?.workers ?? [], runs),
  });
  const notices: SessionNotice[] = [
    ...(notice ? [{ id: "project", tone: "warning" as const, text: "" }] : []),
    ...(questions ? [{ id: "questions", tone: "info" as const, text: "" }] : []),
    ...(chat?.optionCards?.length || chat?.assistantCards?.length || decisions?.length
      ? [{ id: "options", tone: "info" as const, text: "" }]
      : []),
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
        blocks,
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
    [events, blocks, status, chatId, visible, revisionKeys, hasRevisionNotes],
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
      plan: trackPlan(events),
    }),
  ];
  const resetKey = useRef(key);
  useEffect(() => {
    // Only another chat resets these; a paused view that shows again keeps them.
    if (resetKey.current === key) return;
    resetKey.current = key;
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
    if (busy) {
      setError("Could not attach images. Wait for the current action to finish and try again.");
      return;
    }
    const read = draftState.beginRead();
    const { added, refused } = await readChatFiles(files, draftState.room()).finally(read.finish);
    if (read.orphaned()) {
      draftState.notify(
        added.map(
          (file) =>
            `${file.name} was not attached because its message was sent while it was still being read. Attach it again if needed.`,
        ),
      );
      return;
    }
    if (!read.current()) return;
    const notices = refused.map((item) => item.message);
    for (const file of added) {
      const result = draftState.attach(
        "data" in file ? { kind: "image", ...file } : { kind: "file", ...file },
      );
      if (!result.ok && result.reason === "too-large")
        notices.push(
          `Could not attach ${file.name}. Keep images within 672 KiB combined or remove another attachment.`,
        );
      if (result.ok && result.duplicate && "data" in file)
        notices.push(`${file.name} is already attached.`);
      if (!result.ok && result.reason === "limit-reached")
        notices.push(
          `Attachment limit reached (${result.limit} max). ${file.name} was not attached.`,
        );
    }
    setFileNotices([...new Set(notices)]);
  }
  async function send(submitted: string, delivery?: ChatDelivery) {
    if (busy || (!run && !startOnSend) || (!submitted.trim() && !draftState.attachments.length))
      return false;
    if (!startOnSend && !ready && !turnRunning) {
      if (connecting && run && !chat?.restored)
        setQueuedSend({ text: submitted, revision: draftState.sent().revision, targetId: run.id });
      return false;
    }
    setQueuedSend(null);
    const sent = draftState.sent();
    const text = sent.text.trim() === submitted ? sent.text : submitted;
    const command = relay ? undefined : invokedCommand(commands, text);
    // A queued message is not a prompt yet: it shows in the queue tray, never as a sent bubble.
    const queueing = turnRunning && delivery !== "interrupt";
    let echoId: number | undefined;
    if (!queueing) {
      echoId = echo.begin(text || sent.attachments.map(attachmentLabel).join(", "));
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
        // A newly opened Work Owner cannot advertise image support until ACP connects.
        if (hasImages) {
          echo.settle(false, echoId);
          if (sent.current()) setQueuedSend({ text: submitted, revision: sent.revision, targetId });
          return false;
        }
      } catch (cause) {
        setError(errorMessage(cause, "Could not start the Work Owner."));
        echo.settle(false, echoId);
        return false;
      } finally {
        setOpening(false);
      }
    }
    if (!targetId) return false;
    const finishImages = hasImages ? draftState.submitImages(sent) : undefined;
    const result = await outcome({
      type: "send",
      id: targetId,
      text,
      ...attachmentFields(sent.attachments),
      ...(shownPage ? { page: shownPage.page } : {}),
      ...(command ? { command: command.name } : {}),
      ...(turnRunning ? { delivery: delivery ?? "queue" } : {}),
    });
    const accepted = result === "accepted";
    if (!queueing) echo.settle(accepted, echoId);
    // An unconfirmed image send may have been delivered: it is offered for manual recovery,
    // never put back in the draft for an easy resend.
    finishImages?.(result === "unknown" ? "unknown" : accepted);
    if (accepted) {
      if (!finishImages) draftState.clear(sent);
      setFileNotices([]);
      draftState.dismissNotices();
    }
    return accepted;
  }
  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    if (!ready || busy || queuedSend === null || !run) return;
    const next = queuedSend;
    setQueuedSend(null);
    if (next.targetId !== run.id || next.revision !== draftState.sent().revision) {
      setError(
        "The draft or chat changed while connecting. Review your message and send it again.",
      );
      return;
    }
    void sendRef.current(next.text);
  }, [ready, busy, queuedSend, run, draftState.sent, setError]);
  async function continueAfterLimit() {
    if (!limited || !run || busy || !ready || continuing.current) return;
    continuing.current = true;
    try {
      const text = continueAfterLimitText(limited, continueTemplate);
      echo.begin(text);
      setFollow((count) => count + 1);
      // Code60 writes the words from the limit named here and sends them for the person.
      echo.settle(
        await action({ type: "send", id: run.id, text, continueAfter: limited.stopReason }),
      );
    } finally {
      continuing.current = false;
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
        if (!draftState.restore(sent, result.text, result.references, result.files, result.images))
          setError("Undo finished, but a newer draft was preserved.");
      },
    );
  }
  const undoRef = useRef(undoRequest);
  undoRef.current = undoRequest;
  const handleUndo = useCallback(() => {
    void undoRef.current();
  }, []);
  // Snapshots clone `commands` on every update; keep a stable reference while names stay identical.
  const stableCommandsRef = useRef(commands);
  if (
    stableCommandsRef.current.length !== commands.length ||
    stableCommandsRef.current.some(
      (entry, index) =>
        entry.id !== commands[index]?.id ||
        entry.name !== commands[index]?.name ||
        entry.title !== commands[index]?.title,
    )
  ) {
    stableCommandsRef.current = commands;
  }
  const stableCommands = stableCommandsRef.current;
  function editQueued(item: QueuedMessage) {
    if (!run) return;
    const sent = draftState.sent();
    void action({ type: "edit-queued", id: run.id, itemId: item.id }, (result) => {
      if (result.type !== "queue-edited") return;
      const { text, references, files } = result.item;
      if (!draftState.restore(sent, text, references, files, result.item.images))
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
    draftState.unsent?.length ||
    queued.length ||
    queuedSend !== null ||
    draftState.attachments.length > 0 ||
    draftState.notices.length > 0 ||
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
              void action(
                { type: "send-queued-now", id: run.id, itemId: item.id },
                undefined,
                !!item.images?.length,
              )
            }
            onClear={() => void action({ type: "clear-queue", id: run.id })}
            onResume={() => void action({ type: "resume-queue", id: run.id })}
          />
        )}
        {queuedSend !== null && (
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
        {draftState.unsent?.map((sent) => (
          <div className="chat-attachment-notice" key={sent.revision}>
            Check delivery before retrying {sent.attachments.map(attachmentLabel).join(", ")}.
            <Button
              type="button"
              variant="quiet"
              disabled={busy || !!draft || draftState.attachments.length > 0}
              onClick={() => draftState.recoverImages(sent)}
            >
              Restore draft
            </Button>
            <Button
              type="button"
              variant="quiet"
              onClick={() => draftState.recoverImages(sent, true)}
            >
              Discard
            </Button>
          </div>
        ))}
        {[...new Set([...draftState.notices, ...fileNotices])].map((notice) => (
          <p className="chat-attachment-notice" role="status" key={notice}>
            {notice}
          </p>
        ))}
        {!!draftState.attachments.length && (
          <ul className="composer-tags" aria-label="Attachments">
            {draftState.attachments.map((attachment, index) => {
              const label = attachmentLabel(attachment);
              return (
                <li
                  key={
                    attachment.kind === "image"
                      ? `image-${index}-${label}`
                      : attachmentKey(attachment)
                  }
                >
                  {attachment.kind === "image" && <ImagePreview image={attachment} />}
                  <DismissibleTag
                    size="sm"
                    type="gray"
                    text={
                      attachment.kind === "image" && attachment.resized
                        ? `Resized: ${label}`
                        : label
                    }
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
        {!hasImages && !!draftState.attachments.length && !draft.trim() && (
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
        onRun={(schedule) =>
          void action({ type: "run-schedule", id: run.id, scheduleId: schedule.scheduleId })
        }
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
  // Who asks on this chat's own cards: the agent the chat belongs to.
  const asker = relay ? title : chat?.campaign ? "Work Owner" : "This chat's agent";
  // Every kind of decision that waits here goes in one list, which orders it by when it was
  // asked: a campaign's questions and proposals, question cards and assistant changes.
  const waiting: DecisionItem[] = [
    ...(decisions ?? []),
    ...((run &&
      chat?.optionCards?.map(
        (card): DecisionItem => ({
          id: card.id,
          kind: "options",
          title: card.title,
          askedAt: card.askedAt,
          asker,
          sending: card.sending,
          node: (
            <OptionCardForm
              card={card}
              busy={busy || !available}
              onAnswer={(answers) =>
                action({
                  type: "answer-options",
                  id: run.id,
                  cardId: card.id,
                  ...(answers ? { answers } : {}),
                })
              }
              // Taking the answer out of the queue leaves the card to be answered again. An
              // answer the agent is already being handed cannot be taken back.
              {...(queued.some((each) => each.decision?.id === card.id)
                ? {
                    onTakeBack: () => {
                      const item = queued.find((each) => each.decision?.id === card.id);
                      if (item) void action({ type: "remove-queued", id: run.id, itemId: item.id });
                    },
                  }
                : {})}
            />
          ),
        }),
      )) ||
      []),
    ...((run &&
      chat?.assistantCards?.map(
        (card): DecisionItem => ({
          id: card.id,
          kind: "assistant-change",
          title: card.title,
          askedAt: card.askedAt,
          asker,
          node: (
            <AssistantChangeCardForm
              card={card}
              busy={busy || !available}
              onAnswer={(confirmed) =>
                action({
                  type: "answer-assistant-change",
                  id: run.id,
                  cardId: card.id,
                  confirmed,
                })
              }
            />
          ),
        }),
      )) ||
      []),
  ];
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
          agentIcon={agentIcon}
          earlier={earlier}
          onShowEarlier={() => setVisible((count) => count + 300)}
          onReachTop={reachTop}
          openLink={api.openWebLink}
          readDelivered={api.deliveredText}
          readImage={api.readShownImage}
          onCopied={onCopied}
          target={
            target?.eventIndex === undefined
              ? undefined
              : { eventIndex: target.eventIndex, serial: target.serial }
          }
          promptContent={(text) =>
            relay ? (
              <CardAnswerMessage text={text} />
            ) : (
              <CommandMessage text={text} commands={stableCommands} />
            )
          }
          promptActions={(item) =>
            item.index === latestRequest &&
            chat?.checkpoint && (
              <Button
                variant="quiet"
                className="message-undo"
                type="button"
                disabled={busy}
                onClick={handleUndo}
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
            // A conflict request is Code60's own: it is never shown as the person's feedback.
            const delivered = feedbackAt(feedback, run?.id, turn as number);
            const conflict = !!delivered && !!feedback.conflictRequests?.includes(delivered.id);
            return (
              <article
                className={`event prompt${matched ? " search-match" : ""}`}
                data-event-index={item.index}
                tabIndex={-1}
                aria-label={conflict ? "Merge conflict, sent by Code60" : "Your review feedback"}
              >
                <p>
                  {conflict
                    ? `Code60 asked for a revision: ${feedback.title} conflicts with the project`
                    : `Feedback on ${feedback.title}`}
                </p>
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
                  {conflict ? "View the conflict request" : "View submitted feedback"}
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
            item.id === "project" ? (
              notice
            ) : item.id === "questions" ? (
              questions
            ) : item.id === "options" ? (
              <DecisionStack items={waiting} />
            ) : undefined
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
          commands={relay ? undefined : stableCommands}
          agentCommands={run?.sessionState?.availableCommands}
          hasImages={hasImages}
          onImages={attachFiles}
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
