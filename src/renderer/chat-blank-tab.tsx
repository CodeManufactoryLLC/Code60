import { Button as AppButton } from "./carbon/button.js";
import type { Conversation } from "./chats.js";

/** The chats a New tab offers: every one not already open in a tab, at most `limit`. */
export function blankTabChoices(
  list: readonly Conversation[],
  open: ReadonlySet<string>,
  limit = 12,
): Conversation[] {
  return list.filter((chat) => !open.has(chat.id)).slice(0, limit);
}

/**
 * The New tab: only what is about chats. Choosing one opens it in this tab, kept. A chat's
 * changes, files, memory recall and terminal are in its own view switcher instead.
 */
export function ChatBlankTab({
  choices,
  onOpen,
}: {
  choices: readonly Conversation[];
  onOpen(id: string): void;
}) {
  return (
    <section className="file-panel chat-blank-tab" aria-label="New tab">
      <div className="file-panel-empty">
        <div className="file-panel-empty-actions">
          {choices.length ? (
            <>
              <h2 className="chat-blank-tab-title">Open a chat</h2>
              {choices.map((chat) => (
                <AppButton
                  key={chat.id}
                  type="button"
                  className="file-open-link"
                  onClick={() => onOpen(chat.id)}
                >
                  {chat.label}
                </AppButton>
              ))}
            </>
          ) : (
            <p role="status">Every chat is already open in a tab.</p>
          )}
        </div>
      </div>
    </section>
  );
}
