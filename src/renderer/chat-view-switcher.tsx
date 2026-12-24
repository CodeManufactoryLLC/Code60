import { Book, Chat, FileDiff, Folder, Terminal } from "@carbon/icons-react";
import { ContentSwitcher, IconSwitch } from "@carbon/react";
import { type ReactNode, useId } from "react";
import { type ChatView, chatViews } from "./file-tabs.js";

const icons: Record<ChatView, ReactNode> = {
  chat: <Chat />,
  changes: <FileDiff />,
  files: <Folder />,
  recall: <Book />,
  terminal: <Terminal />,
};

/**
 * The chat's view switcher: icon-only segments, each named and with a tooltip, as a campaign
 * card's tabs are. Carbon moves between segments with the arrow keys and keeps focus on the
 * chosen one, so focus stays put while the area under it changes.
 */
export function ChatViewSwitcher({
  view,
  label,
  onView,
}: {
  view: ChatView;
  /** The chat's name, which names the switcher. */
  label: string;
  onView(view: ChatView): void;
}) {
  const id = useId();
  return (
    <div className="chat-view-switcher">
      <ContentSwitcher
        aria-label={`${label} views`}
        className="chat-view-tabs"
        size="sm"
        selectedIndex={Math.max(
          0,
          chatViews.findIndex((entry) => entry.id === view),
        )}
        onChange={({ name }) => {
          const next = chatViews.find((entry) => entry.id === name);
          if (next) onView(next.id);
        }}
      >
        {chatViews.map((entry) => (
          <IconSwitch
            key={entry.id}
            id={`${id}-${entry.id}`}
            name={entry.id}
            text={entry.label}
            align="bottom"
            enterDelayMs={400}
          >
            {icons[entry.id]}
          </IconSwitch>
        ))}
      </ContentSwitcher>
    </div>
  );
}
