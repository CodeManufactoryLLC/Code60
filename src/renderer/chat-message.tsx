import { memo, type ReactNode } from "react";
import type { ApplicationClient } from "../bridge/index.js";
import { BubbleContent } from "./carbon/transcript-content.js";
import { ChatMarkdown } from "./chat-markdown.js";
import { MessageCopy } from "./message-controls.js";
import type { Block } from "./transcript.js";

/**
 * A user prompt or an assistant reply. Steps and notices have their own rows, so
 * every chat surface shows exactly these two message styles.
 */
export const ChatMessage = memo(function ChatMessage({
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
  readSource,
  actions,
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
  readSource?: (() => Promise<string>) | undefined;
  actions?: ReactNode;
}) {
  const reply = block.type === "message";
  return (
    <article
      className={`event ${reply ? "message" : "prompt"}${className ? ` ${className}` : ""}`}
      data-event-index={eventIndex}
      tabIndex={tabIndex}
      aria-label={reply ? "Assistant" : "You"}
    >
      {reply ? (
        <BubbleContent as="div" variant="agent" className="agent-message-bubble">
          <ChatMarkdown text={block.text} openLink={openLink} />
        </BubbleContent>
      ) : (
        <BubbleContent>{prompt ?? block.text}</BubbleContent>
      )}
      {copyable && (
        <MessageCopy
          text={block.text}
          at={at}
          visible={visible}
          onCopied={onCopied}
          readSource={readSource}
          actions={actions}
        />
      )}
    </article>
  );
});
