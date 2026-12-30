import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Action, ApplicationClient } from "../bridge/index.js";
import { Button } from "./carbon/button.js";
import { agentTurnSignatures, ChatAgentAvatar, type ChatAgentIcon } from "./chat-agent-icon.js";
import { type ReadShownImage, ShownImage } from "./chat-image.js";
import { ChatMessage } from "./chat-message.js";
import { ChatNotice } from "./chat-notice.js";
import { ChatPlan } from "./chat-plan.js";
import { ChatStatusRow } from "./chat-status-row.js";
import { ChatSteps } from "./chat-steps.js";
import { type SessionNotice, stepsContaining, type TimelineItem } from "./chat-timeline.js";
import { Icon } from "./icons.js";
import { MessageCopy } from "./message-controls.js";
import { PendingApprovals } from "./pending-approvals.js";
import { trackPinnedPrompt } from "./pinned-prompt.js";
import { keptScrollTop, nearTop } from "./relay-scrollback.js";
import { SavedMessage } from "./saved-message.js";
import { DeliveredTextContext } from "./sent-message.js";
import { createRowSettler, intersectionObserve, resizeObserve } from "./settled-rows.js";
import { useStickToBottom } from "./stick-to-bottom.js";
import type { Block } from "./transcript.js";

type PromptItem = Extract<TimelineItem, { kind: "prompt" }>;

/** Whether a timeline item is a user message that heads a sticky turn. */
function isUserPromptItem(item: TimelineItem): boolean {
  return item.kind === "prompt" || (item.kind === "saved" && item.message.role === "human");
}

export interface TranscriptTurn {
  key: string;
  hasPrompt: boolean;
  items: { item: TimelineItem; position: number }[];
}

/**
 * Groups flat timeline items into turns headed by each user message so CSS `position: sticky`
 * pins the active turn's prompt to the top of the scroll viewport and swaps it cleanly when
 * scrolling past previous or next prompts.
 */
export function groupTranscriptTurns(items: readonly TimelineItem[]): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
  for (let position = 0; position < items.length; position++) {
    const item = items[position];
    if (!item) continue;
    if (isUserPromptItem(item)) {
      turns.push({ key: item.id, hasPrompt: true, items: [{ item, position }] });
    } else {
      const current = turns.at(-1);
      if (current) current.items.push({ item, position });
      else turns.push({ key: `lead:${item.id}`, hasPrompt: false, items: [{ item, position }] });
    }
  }
  return turns;
}

/** Names an inline notice for assistive technology. */
function noteLabel(block: Block): string {
  if (block.type === "notice") return "Agent notice";
  if (block.type === "compaction") return "Context compaction";
  return block.kind === "handoff" ? "Switched provider" : "Session";
}
/** Rows that are the conversation itself, as opposed to its current state. */
const conversation = new Set<TimelineItem["kind"]>([
  "prompt",
  "steps",
  "reply",
  "note",
  "image",
  "revision",
  "saved",
]);

/**
 * Whether a row's content no longer changes, so it may be skipped while off-screen. The newest
 * conversation row may still be streaming, and current state (status, approvals, notices) and
 * rows that load or change later (images, revisions) are never skipped.
 */
export function finishedRow(item: TimelineItem, newest: boolean): boolean {
  if (newest) return false;
  switch (item.kind) {
    case "prompt":
      return !item.pending;
    case "steps":
      return !item.live;
    case "reply":
    case "note":
    case "saved":
      return true;
    default:
      return false;
  }
}

export interface ChatTranscriptProps {
  /** Scopes the remembered reading position and open disclosures. */
  scrollKey: string;
  active: boolean;
  label: string;
  items: readonly TimelineItem[];
  /** Blocks older than the rendered window. */
  earlier?: number;
  onShowEarlier?: (() => void) | undefined;
  /** Called when the reader scrolls to the top, to load older saved messages above. */
  onReachTop?: (() => void) | undefined;
  /** Shown in place of an empty list. */
  empty?: ReactNode;
  openLink: ApplicationClient["openWebLink"];
  /** Reads the exact text a prompt delivered, for "Show the full text". */
  readDelivered?: ApplicationClient["deliveredText"] | undefined;
  /** Reads an image the agent showed, by the hash its event names. */
  readImage?: ReadShownImage | undefined;
  onCopied?: (() => void) | undefined;
  /** A search result to reveal once; a new serial reveals again. */
  target?: { eventIndex: number; serial: number } | undefined;
  /** Rich text for a recorded prompt, such as a highlighted command. */
  promptContent?: ((text: string) => ReactNode) | undefined;
  promptActions?: ((item: PromptItem) => ReactNode) | undefined;
  /** Replaces a recorded prompt entirely, for example with its review feedback link. */
  promptReplacement?: ((item: PromptItem) => ReactNode) | undefined;
  revision?: ((id: string) => ReactNode) | undefined;
  noticeActions?: ((notice: SessionNotice) => ReactNode) | undefined;
  /** A notice that supplies its own row, such as project Git setup. */
  noticeContent?: ((notice: SessionNotice) => ReactNode) | undefined;
  onAnswer?:
    | ((id: string, answer: Extract<Action, { type: "permission" }>["answer"]) => Promise<unknown>)
    | undefined;
  /** Increment to follow the newest content again, as after sending. */
  follow?: number;
  /** Messages without time and Copy controls, for short drafting dialogs. */
  plain?: boolean;
  /** The current agent's permanent icon or handle icon for Carbon AI Chat bylines. */
  agentIcon?: ChatAgentIcon | undefined;
}

/**
 * The whole conversation in one native scroll container. Rows render in the order
 * they are given; nothing is portaled, animated or positioned outside this list.
 */
export function ChatTranscript({
  scrollKey,
  active,
  label,
  items,
  earlier = 0,
  onShowEarlier,
  onReachTop,
  empty,
  openLink,
  readDelivered,
  readImage,
  onCopied,
  target,
  promptContent,
  promptActions,
  promptReplacement,
  revision,
  noticeActions,
  noticeContent,
  onAnswer,
  follow = 0,
  plain = false,
  agentIcon,
}: ChatTranscriptProps) {
  const scroll = useStickToBottom(active, scrollKey);
  // Callers pass a new function on every render; one stable function lets unchanged rows be skipped.
  const copied = useRef(onCopied);
  copied.current = onCopied;
  const notifyCopied = useCallback(() => copied.current?.(), []);
  const list = useRef<HTMLDivElement | null>(null);
  // Off-screen finished rows skip layout and paint, so a streamed chunk costs the same in a long
  // conversation; see settled-rows.ts for why nothing moves.
  const [settler] = useState(() =>
    typeof ResizeObserver === "function"
      ? createRowSettler(
          resizeObserve,
          typeof IntersectionObserver === "function" ? intersectionObserve : undefined,
        )
      : undefined,
  );
  useLayoutEffect(() => {
    settler?.list(list.current);
    settler?.viewport(viewport.current);
    return () => settler?.disconnect();
  }, [settler]);
  useLayoutEffect(() => settler?.update());
  // Hidden conversations stay mounted for their drafts; their rows render on the first active frame.
  const [visited, setVisited] = useState(active);
  if (active && !visited) setVisited(true);
  const shown = visited || active;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const revealed = useRef(-1);
  // Only another conversation closes the disclosures; a paused view that shows again keeps them.
  const expandedFor = useRef(scrollKey);
  useEffect(() => {
    if (expandedFor.current === scrollKey) return;
    expandedFor.current = scrollKey;
    setExpanded(new Set());
  }, [scrollKey]);
  const { pin, unpin, sync } = scroll;
  const viewport = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (active && viewport.current && list.current && typeof ResizeObserver === "function")
      return trackPinnedPrompt(viewport.current, list.current);
  }, [active]);
  const reachTop = useRef(onReachTop);
  reachTop.current = onReachTop;
  // Rows added above the reader keep them on the message they were reading.
  const firstRow = items.find((item) => conversation.has(item.kind))?.id;
  const before = useRef<{ first: string | undefined; top: number; offset: number }>({
    first: firstRow,
    top: 0,
    offset: 0,
  });
  // Measured within the list, so the reading position does not change the answer.
  const offsetOf = (id: string | undefined) => {
    const row =
      id === undefined
        ? null
        : list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`);
    if (!row || !list.current) return undefined;
    return row.getBoundingClientRect().top - list.current.getBoundingClientRect().top;
  };
  // Only a new request follows again; a paused view that shows again keeps its reading position.
  const followed = useRef(0);
  useLayoutEffect(() => {
    if (follow === followed.current) return;
    followed.current = follow;
    if (follow > 0) pin();
  }, [follow, pin]);
  useLayoutEffect(() => {
    const element = viewport.current;
    const previous = before.current;
    if (element && active) {
      if (previous.first !== firstRow) {
        const offset = offsetOf(previous.first);
        if (offset !== undefined && !scroll.pinned) {
          element.scrollTop = keptScrollTop(previous, offset);
          unpin();
        }
        // A short conversation cannot be scrolled, so keep reading until it fills the view. A
        // following reader is about to be moved to the bottom, so that is where they are.
        const top = scroll.pinned
          ? Math.max(0, element.scrollHeight - element.clientHeight)
          : element.scrollTop;
        if (nearTop(top)) reachTop.current?.();
      }
      // Keep pinned readers at the bottom before paint instead of waiting a frame for ResizeObserver.
      sync();
    }
    // Measured only when the first row changes or the reader scrolls, never per streamed render.
    if (previous.first !== firstRow)
      before.current = {
        first: firstRow,
        top: element?.scrollTop ?? 0,
        offset: offsetOf(firstRow) ?? 0,
      };
  });
  useLayoutEffect(() => {
    if (!active || !target || revealed.current === target.serial) return;
    const group = stepsContaining(items, target.eventIndex);
    if (group && !expanded.has(group)) {
      setExpanded((current) => new Set([...current, group]));
      return;
    }
    const node = list.current?.querySelector<HTMLElement>(
      `[data-event-index="${target.eventIndex}"]`,
    );
    if (!node) return;
    revealed.current = target.serial;
    unpin();
    node.scrollIntoView({ block: "center" });
    node.focus({ preventScroll: true });
  }, [active, target, items, expanded, unpin]);
  const toggle = (id: string) => {
    // Reading details is reading history: stop following until asked to resume.
    unpin();
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };
  // Rows from the newest conversation row on may still change.
  const newest = items.findLastIndex((item) => conversation.has(item.kind));
  const signatures = agentIcon ? agentTurnSignatures(items) : undefined;
  const matched = (index: number | undefined) =>
    target !== undefined && index === target.eventIndex;
  const row = (item: TimelineItem): ReactNode => {
    switch (item.kind) {
      case "prompt":
        return (
          (!item.pending && promptReplacement?.(item)) || (
            <ChatMessage
              block={item.block}
              at={item.at}
              eventIndex={item.index === undefined ? undefined : String(item.index)}
              className={matched(item.index) ? "search-match" : ""}
              tabIndex={matched(item.index) ? -1 : undefined}
              prompt={item.pending ? undefined : promptContent?.(item.block.text)}
              openLink={openLink}
              visible={active}
              onCopied={notifyCopied}
              copyable={!item.pending && !plain}
              actions={item.pending ? undefined : promptActions?.(item)}
            />
          )
        );
      case "reply": {
        const hasByline = signatures?.has(item.id) ?? false;
        const signatureCopy = signatures?.get(item.id);
        return (
          <ChatMessage
            block={item.block}
            at={hasByline && signatureCopy ? signatureCopy.at : item.at}
            eventIndex={String(item.index)}
            className={matched(item.index) ? "search-match" : ""}
            tabIndex={matched(item.index) ? -1 : undefined}
            openLink={openLink}
            visible={active}
            onCopied={notifyCopied}
            copyable={!plain && (signatures ? hasByline && Boolean(signatureCopy) : true)}
            copyText={hasByline ? signatureCopy?.text : undefined}
            bylineIcon={hasByline ? agentIcon : undefined}
          />
        );
      }
      case "steps": {
        const hasByline = Boolean(agentIcon && signatures?.has(item.id));
        const signatureCopy = signatures?.get(item.id);
        return (
          <ChatSteps
            id={`${scrollKey}:${item.id}`}
            steps={item.steps}
            timing={item.timing}
            expanded={expanded.has(item.id)}
            onToggle={() => toggle(item.id)}
            target={target?.eventIndex}
            avatar={hasByline && agentIcon ? <ChatAgentAvatar icon={agentIcon} /> : undefined}
            trailing={
              hasByline && !plain && signatureCopy ? (
                <MessageCopy
                  text={signatureCopy.text}
                  at={signatureCopy.at}
                  visible={active}
                  onCopied={notifyCopied}
                />
              ) : undefined
            }
          />
        );
      }
      case "note":
        return item.block.type === "stderr" ? (
          item.block.level === "diagnostic" ? (
            // Routine agent output from a run that did not fail: kept, but neutral and collapsed.
            <ChatNotice
              tone="info"
              label="Diagnostics"
              text="Diagnostics"
              detail={item.block.text}
              detailLabel="Show output"
              detailOpen={matched(item.index)}
              eventIndex={item.index}
              className={matched(item.index) ? "search-match" : ""}
              tabIndex={matched(item.index) ? -1 : undefined}
            />
          ) : (
            <ChatNotice
              tone="error"
              label="Error"
              text={<pre>{item.block.text}</pre>}
              eventIndex={item.index}
              className={matched(item.index) ? "search-match" : ""}
              tabIndex={matched(item.index) ? -1 : undefined}
            />
          )
        ) : (
          <ChatNotice
            tone={item.block.tone ?? "info"}
            label={noteLabel(item.block)}
            text={item.block.text}
            detail={item.block.detail}
            eventIndex={item.index}
            className={matched(item.index) ? "search-match" : ""}
            tabIndex={matched(item.index) ? -1 : undefined}
          />
        );
      case "image":
        return item.block.image ? (
          <ShownImage image={item.block.image} read={readImage} eventIndex={item.index} />
        ) : null;
      case "revision":
        return revision?.(item.id.slice("revision:".length));
      case "saved":
        return <SavedMessage message={item.message} openLink={openLink} agentIcon={agentIcon} />;
      case "approvals":
        return onAnswer ? (
          <PendingApprovals
            requests={item.requests}
            sessionApprovals={item.sessionApprovals}
            onAnswer={onAnswer}
          />
        ) : null;
      case "notice":
        return (
          noticeContent?.(item.notice) ?? (
            <ChatNotice tone={item.notice.tone} text={item.notice.text}>
              {noticeActions?.(item.notice)}
            </ChatNotice>
          )
        );
      case "plan":
        return <ChatPlan id={`${scrollKey}:plan`} plan={item.plan} live={item.live} />;
      case "status":
        return <ChatStatusRow status={item.status} visible={active} />;
    }
  };
  return (
    <DeliveredTextContext.Provider value={readDelivered}>
      <div className="chat-transcript-frame" data-plain={plain || undefined}>
        <div
          className="chat-transcript"
          ref={(node) => {
            viewport.current = node;
            scroll.viewport(node);
          }}
          onScroll={(event) => {
            const element = event.currentTarget;
            before.current = {
              ...before.current,
              top: element.scrollTop,
              offset: offsetOf(before.current.first) ?? 0,
            };
            if (nearTop(element.scrollTop)) reachTop.current?.();
          }}
          role="log"
          aria-label={label}
          aria-live="off"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: native scrollports need keyboard access for Page Up/Down and Home/End.
          tabIndex={0}
        >
          <div
            className="chat-transcript-list"
            ref={(node) => {
              list.current = node;
              scroll.content(node);
            }}
          >
            {earlier > 0 && onShowEarlier && (
              <Button
                variant="quiet"
                type="button"
                className="chat-show-earlier"
                onClick={() => {
                  unpin();
                  onShowEarlier();
                }}
              >
                Show earlier activity
              </Button>
            )}
            {!items.some((item) => conversation.has(item.kind)) && empty}
            {shown &&
              groupTranscriptTurns(items).map((turn) => {
                const rows = turn.items.map(({ item, position }) => {
                  const content = row(item);
                  if (!content) return null;
                  const stickyPrompt = turn.hasPrompt && isUserPromptItem(item);
                  return (
                    <div
                      className="chat-row"
                      key={item.id}
                      ref={settler?.row}
                      data-kind={item.kind}
                      data-row={item.id}
                      data-sticky-prompt={stickyPrompt ? "" : undefined}
                      data-pending={(item.kind === "prompt" && item.pending) || undefined}
                      data-finished={finishedRow(item, position >= newest) || undefined}
                    >
                      {content}
                    </div>
                  );
                });
                const visibleRows = rows.filter(Boolean);
                if (visibleRows.length === 0) return null;
                return (
                  <div className="chat-turn" key={turn.key}>
                    {visibleRows}
                  </div>
                );
              })}
          </div>
        </div>
        {!scroll.pinned && (
          <Button
            type="button"
            className="chat-jump-latest"
            aria-label="Jump to latest"
            data-tooltip="Jump to latest"
            onClick={pin}
          >
            <Icon name="arrow--down" aria-hidden="true" />
          </Button>
        )}
      </div>
    </DeliveredTextContext.Provider>
  );
}
