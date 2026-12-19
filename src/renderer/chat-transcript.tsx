import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Action, ApplicationClient } from "../bridge/index.js";
import { Button } from "./carbon/button.js";
import { ChatMessage } from "./chat-message.js";
import { ChatNotice } from "./chat-notice.js";
import { ChatStatusRow } from "./chat-status-row.js";
import { ChatSteps } from "./chat-steps.js";
import { type SessionNotice, stepsContaining, type TimelineItem } from "./chat-timeline.js";
import { Icon } from "./icons.js";
import { useOpenWorkflow } from "./open-page.js";
import { PendingApprovals } from "./pending-approvals.js";
import { keptScrollTop, nearTop } from "./relay-scrollback.js";
import { SavedMessage } from "./saved-message.js";
import { DeliveredTextContext } from "./sent-message.js";
import { useStickToBottom } from "./stick-to-bottom.js";
import type { Block } from "./transcript.js";

type PromptItem = Extract<TimelineItem, { kind: "prompt" }>;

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
  "revision",
  "saved",
]);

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
}: ChatTranscriptProps) {
  const scroll = useStickToBottom(active, scrollKey);
  // Callers pass a new function on every render; one stable function lets unchanged rows be skipped.
  const copied = useRef(onCopied);
  copied.current = onCopied;
  const notifyCopied = useCallback(() => copied.current?.(), []);
  const list = useRef<HTMLDivElement | null>(null);
  // Hidden conversations stay mounted for their drafts; their rows wait for a first visit.
  const [visited, setVisited] = useState(active);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const revealed = useRef(-1);
  useEffect(() => {
    if (active) setVisited(true);
  }, [active]);
  useEffect(() => {
    void scrollKey;
    setExpanded(new Set());
  }, [scrollKey]);
  const { pin, unpin } = scroll;
  const viewport = useRef<HTMLDivElement | null>(null);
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
  useLayoutEffect(() => {
    const element = viewport.current;
    const previous = before.current;
    if (element && active && previous.first !== firstRow) {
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
    // Measured only when the first row changes or the reader scrolls, never per streamed render.
    if (previous.first !== firstRow)
      before.current = {
        first: firstRow,
        top: element?.scrollTop ?? 0,
        offset: offsetOf(firstRow) ?? 0,
      };
  });
  useEffect(() => {
    if (follow > 0) pin();
  }, [follow, pin]);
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
      case "reply":
        return (
          <ChatMessage
            block={item.block}
            at={item.at}
            eventIndex={String(item.index)}
            className={matched(item.index) ? "search-match" : ""}
            tabIndex={matched(item.index) ? -1 : undefined}
            openLink={openLink}
            visible={active}
            onCopied={notifyCopied}
            copyable={!plain}
          />
        );
      case "steps":
        return (
          <ChatSteps
            id={`${scrollKey}:${item.id}`}
            steps={item.steps}
            timing={item.timing}
            expanded={expanded.has(item.id)}
            onToggle={() => toggle(item.id)}
            target={target?.eventIndex}
          />
        );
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
        ) : item.block.kind === "workflow" ? (
          <WorkflowNotice
            name={item.block.text}
            target={item.block.workflow}
            eventIndex={item.index}
            className={matched(item.index) ? "search-match" : ""}
            tabIndex={matched(item.index) ? -1 : undefined}
          />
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
      case "revision":
        return revision?.(item.id.slice("revision:".length));
      case "saved":
        return <SavedMessage message={item.message} openLink={openLink} />;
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
      case "status":
        return <ChatStatusRow status={item.status} visible={active} />;
    }
  };
  return (
    <DeliveredTextContext.Provider value={readDelivered}>
      <div className="chat-transcript-frame">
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
            {visited &&
              items.map((item) => {
                const content = row(item);
                return content ? (
                  <div
                    className="chat-row"
                    key={item.id}
                    data-kind={item.kind}
                    data-row={item.id}
                    data-pending={(item.kind === "prompt" && item.pending) || undefined}
                  >
                    {content}
                  </div>
                ) : null;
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

/**
 * The Workflow or draft a chat's Workflow tool acted on, with a way to open a workflow on the
 * Building tab of the spec it builds (REQ-7.2). Failed calls write no note, so nothing shows for
 * them.
 */
export function WorkflowNotice({
  name,
  target,
  eventIndex,
  className,
  tabIndex,
}: {
  name: string;
  target: { workflowId?: string; draftId?: string } | undefined;
  eventIndex?: number;
  className?: string;
  tabIndex?: number | undefined;
}) {
  const openWorkflow = useOpenWorkflow();
  const workflowId = target?.workflowId;
  return (
    <ChatNotice
      tone="info"
      label={target?.draftId ? "Workflow draft" : "Workflow"}
      text={`${target?.draftId ? "Workflow draft" : "Workflow"}: ${name}`}
      eventIndex={eventIndex}
      className={className ?? ""}
      tabIndex={tabIndex}
    >
      {openWorkflow && workflowId && (
        <Button type="button" onClick={() => openWorkflow({ workflowId })}>
          Open workflow
        </Button>
      )}
    </ChatNotice>
  );
}
