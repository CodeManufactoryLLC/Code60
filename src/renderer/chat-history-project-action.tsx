import { Add } from "@carbon/icons-react";
import { IconButton } from "@carbon/react";

/**
 * Icon-only add action on a chat history group header. Carbon's history panel menu has no slot
 * for header actions, so the caller places this beside the menu.
 */
function HistoryGroupAddButton({
  id,
  label,
  disabled,
  onClick,
}: {
  id?: string | undefined;
  label: string;
  disabled: boolean;
  onClick(): void;
}) {
  return (
    <span className="chat-history-project-new-chat">
      <IconButton
        id={id}
        kind="ghost"
        size="sm"
        align="top"
        autoAlign
        enterDelayMs={400}
        // Carbon names the button from its tooltip label.
        label={label}
        disabled={disabled}
        onClick={onClick}
      >
        <Add />
      </IconButton>
    </span>
  );
}

/** "New chat" on a project's chat history group header. */
export function ProjectNewChatButton({
  projectName,
  disabled,
  onNewChat,
}: {
  projectName: string;
  disabled: boolean;
  onNewChat(): void;
}) {
  return (
    <HistoryGroupAddButton
      label={`New chat in ${projectName}`}
      disabled={disabled}
      onClick={onNewChat}
    />
  );
}

/** "New Assistant" on the Custom Assistants group header. */
export function NewAssistantButton({
  id,
  disabled,
  onCreate,
}: {
  id: string;
  disabled: boolean;
  onCreate(): void;
}) {
  return (
    <HistoryGroupAddButton id={id} label="New Assistant" disabled={disabled} onClick={onCreate} />
  );
}
