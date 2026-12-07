import { Add } from "@carbon/icons-react";
import { IconButton } from "@carbon/react";

/**
 * Icon-only "New chat" action on a project's chat history group header. Carbon's history
 * panel menu has no slot for header actions, so the caller places this beside the menu.
 */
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
    <span className="chat-history-project-new-chat">
      <IconButton
        kind="ghost"
        size="sm"
        align="top"
        autoAlign
        enterDelayMs={400}
        // Carbon names the button from its tooltip label, so the label carries the project.
        label={`New chat in ${projectName}`}
        disabled={disabled}
        onClick={onNewChat}
      >
        <Add />
      </IconButton>
    </span>
  );
}
