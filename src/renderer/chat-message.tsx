import { ChevronDown, ChevronUp } from "@carbon/icons-react";
import { isValidElement, memo, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { ApplicationClient } from "../bridge/index.js";
import { BubbleContent } from "./carbon/transcript-content.js";
import { ChatAgentAvatar, type ChatAgentIcon, sameChatAgentIcon } from "./chat-agent-icon.js";
import { ChatMarkdown } from "./chat-markdown.js";
import { MessageCopy } from "./message-controls.js";
import { SentMessage, senderLine } from "./sent-message.js";
import type { Block } from "./transcript.js";

/**
 * A user prompt or an assistant reply. Steps and notices have their own rows, so
 * every chat surface shows exactly these two message styles.
 */
type ChatMessageProps = Parameters<typeof ChatMessageRow>[0];

function sameNode(before: ReactNode, after: ReactNode): boolean {
  if (Object.is(before, after)) return true;
  if (!isValidElement(before) || !isValidElement(after)) return false;
  if (before.type !== after.type || before.key !== after.key) return false;
  const beforeProps = before.props as Record<string, unknown>;
  const afterProps = after.props as Record<string, unknown>;
  const beforeKeys = Object.keys(beforeProps);
  const afterKeys = Object.keys(afterProps);
  if (beforeKeys.length !== afterKeys.length) return false;
  for (const key of beforeKeys) {
    if (!Object.is(beforeProps[key], afterProps[key])) return false;
  }
  return true;
}

/**
 * An unchanged message keeps its block while a reply streams, but a rebuilt transcript (after a
 * rewind or older history loaded above) hands every row a new one. Compare what the row shows, so
 * those rows do not render again either.
 */
export function sameMessage(before: ChatMessageProps, after: ChatMessageProps): boolean {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]) as Set<
    keyof ChatMessageProps
  >;
  for (const key of keys) {
    if (key === "block") continue;
    if (key === "bylineIcon") {
      if (!sameChatAgentIcon(before.bylineIcon, after.bylineIcon)) return false;
      continue;
    }
    if (key === "prompt" || key === "actions") {
      if (!sameNode(before[key], after[key])) return false;
      continue;
    }
    if (!Object.is(before[key], after[key])) return false;
  }
  return (
    before.block.type === after.block.type &&
    before.block.text === after.block.text &&
    before.block.key === after.block.key &&
    before.block.message?.id === after.block.message?.id
  );
}

export const ChatMessage = memo(ChatMessageRow, sameMessage);

/**
 * Limits user messages to 3 lines when collapsed, revealing an expand/collapse chevron whenever
 * the rendered content exceeds 3 lines (both in-stream and when pinned to the top).
 */
function PromptBubble({ text, content }: { text: string; content: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const bodyRef = useRef<HTMLPreElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when text changes.
  useLayoutEffect(() => {
    const node = bodyRef.current;
    if (!node || expanded) return;
    const measure = () => {
      setOverflows(node.scrollHeight > node.clientHeight + 1);
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text, expanded]);

  const showToggle = overflows || expanded;
  return (
    <>
      <BubbleContent
        ref={bodyRef}
        className="user-prompt-text"
        data-clamped={!expanded || undefined}
        data-has-toggle={showToggle ? "" : undefined}
      >
        {content}
      </BubbleContent>
      {showToggle && (
        <button
          type="button"
          className="user-prompt-toggle"
          aria-expanded={expanded}
          aria-label={expanded ? "Collapse message" : "Expand message"}
          data-tooltip={expanded ? "Collapse" : "Expand"}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? (
            <ChevronUp size={16} aria-hidden="true" />
          ) : (
            <ChevronDown size={16} aria-hidden="true" />
          )}
        </button>
      )}
    </>
  );
}

function ChatMessageRow({
  block,
  at,
  prompt,
  className = "",
  eventIndex,
  tabIndex,
  openLink,
  visible = true,
  onCopied,
  copyable = true,
  copyText,
  readSource,
  actions,
  bylineIcon,
}: {
  block: Block;
  at?: string | undefined;
  /** Rich rendering of a prompt's text, such as a highlighted command. */
  prompt?: ReactNode;
  className?: string | undefined;
  eventIndex?: string | undefined;
  tabIndex?: number | undefined;
  openLink: ApplicationClient["openWebLink"];
  visible?: boolean;
  onCopied?: (() => void) | undefined;
  copyable?: boolean;
  /** Full turn text to copy when a standalone byline represents multiple reply blocks. */
  copyText?: string | undefined;
  readSource?: (() => Promise<string>) | undefined;
  actions?: ReactNode;
  /** Agent icon rendered on a top-left Carbon byline row when no steps row precedes this reply. */
  bylineIcon?: ChatAgentIcon | undefined;
}) {
  const reply = block.type === "message";
  // A worker's prompt may be its orchestrator's, not the person's: say whose it is.
  const sender = block.message && block.message.from.kind !== "person" ? block.message : undefined;
  const copyControls = copyable ? (
    <MessageCopy
      text={copyText ?? block.text}
      at={at}
      visible={visible}
      onCopied={onCopied}
      readSource={readSource}
      actions={actions}
    />
  ) : null;
  const byline = Boolean(reply && bylineIcon);
  return (
    <article
      className={`event ${reply ? "message" : "prompt"}${className ? ` ${className}` : ""}`}
      data-event-index={eventIndex}
      tabIndex={tabIndex}
      aria-label={reply ? "Assistant" : sender ? senderLine(sender) : "You"}
    >
      {reply && bylineIcon && (
        <div className="chat-agent-byline">
          <ChatAgentAvatar icon={bylineIcon} />
          {copyControls}
        </div>
      )}
      {reply ? (
        <BubbleContent as="div" variant="agent" className="agent-message-bubble">
          <ChatMarkdown text={block.text} openLink={openLink} />
        </BubbleContent>
      ) : (
        <PromptBubble text={block.text} content={prompt ?? block.text} />
      )}
      {!reply && block.message && <SentMessage message={block.message} />}
      {!byline && copyControls}
    </article>
  );
}
