import { memo } from "react";
import type { ApplicationClient, RelayHistoryMessage } from "../bridge/index.js";
import { ChatAgentAvatar, type ChatAgentIcon, sameChatAgentIcon } from "./chat-agent-icon.js";
import { ChatMessage } from "./chat-message.js";
import { ChatNotice } from "./chat-notice.js";

const SUMMARY_CHARACTERS = 160;

/** The first line of automatic activity, short enough to read in passing. */
export function activitySummary(text: string): string {
  const line = text.trim().split("\n", 1)[0] ?? "";
  const characters = [...line];
  return characters.length > SUMMARY_CHARACTERS
    ? `${characters.slice(0, SUMMARY_CHARACTERS - 1).join("")}…`
    : line || "Activity";
}

/**
 * One message saved before the live conversation. Saved messages are read-only evidence, so
 * they carry no Copy or Undo controls; automatic activity folds its full text into a detail.
 */
export const SavedMessage = memo(
  function SavedMessage({
    message,
    openLink,
    agentIcon,
  }: {
    message: RelayHistoryMessage;
    openLink: ApplicationClient["openWebLink"];
    agentIcon?: ChatAgentIcon | undefined;
  }) {
    if (message.role === "activity")
      return (
        <ChatNotice
          tone="info"
          label="Earlier activity"
          text={activitySummary(message.text)}
          detail={message.text}
        />
      );
    const assistant = message.role === "assistant";
    return (
      <div className="saved-message" data-partial={message.partial || undefined}>
        {assistant && agentIcon && (
          <div className="chat-agent-byline">
            <ChatAgentAvatar icon={agentIcon} />
          </div>
        )}
        {message.partial && (
          <p className="saved-message-partial muted">Only the end of this long message is shown.</p>
        )}
        <ChatMessage
          block={{
            type: assistant ? "message" : "prompt",
            text: message.text,
            key: message.id,
          }}
          at={message.at}
          openLink={openLink}
          copyable={false}
        />
      </div>
    );
  },
  (before, after) =>
    Object.is(before.message, after.message) &&
    Object.is(before.openLink, after.openLink) &&
    sameChatAgentIcon(before.agentIcon, after.agentIcon),
);
