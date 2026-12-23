import type { KeyboardEvent } from "react";
import { Icon, type IconName } from "./icons.js";

export interface StripChat {
  id: string;
  label: string;
  kept: boolean;
}

export interface StripDocument {
  id: number;
  label: string;
  title: string;
  icon: IconName;
  closeButton?: boolean;
}

/** Which tab fills the work area: a chat, or one of the shown chat's documents. */
export type StripSelection = { kind: "chat"; id: string } | { kind: "document"; id: number };

/** The tab an arrow, Home or End key moves focus to, or undefined for any other key. */
export function stripFocusTarget(key: string, index: number, count: number): number | undefined {
  if (count === 0) return undefined;
  if (key === "ArrowRight") return (index + 1) % count;
  if (key === "ArrowLeft") return (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return undefined;
}

/**
 * One row of tabs over the work area: the chats open in this window, then the shown chat's
 * documents. Presentation only; the owner holds every tab and decides what a choice does.
 */
export function ChatTabStrip({
  chats,
  documents,
  selected,
  besideChat,
  onChat,
  onKeepChat,
  onCloseChat,
  onDocument,
  onCloseDocument,
  onOpenFiles,
}: {
  chats: readonly StripChat[];
  documents: readonly StripDocument[];
  selected: StripSelection | undefined;
  /** The document open beside the chat, when one is; it is marked but not selected. */
  besideChat?: number | undefined;
  onChat(id: string): void;
  onKeepChat(id: string): void;
  onCloseChat(id: string): void;
  onDocument(id: number): void;
  onCloseDocument(id: number): void;
  /** Opens the shown chat's File Explorer as a document; absent when it has no files. */
  onOpenFiles?: (() => void) | undefined;
}) {
  const isSelected = (kind: StripSelection["kind"], id: string | number) =>
    selected?.kind === kind && selected.id === id;
  const closeFocused = (element: Element) => {
    const chat = element.getAttribute("data-chat-tab");
    const document = element.getAttribute("data-document-tab");
    if (chat !== null && chats.length > 1) onCloseChat(chat);
    else if (document !== null) {
      const tab = documents.find((entry) => String(entry.id) === document);
      if (tab && tab.closeButton !== false) onCloseDocument(tab.id);
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const focused = event.target as Element;
    if (focused.getAttribute("role") !== "tab") return;
    if (event.key === "Delete") {
      event.preventDefault();
      closeFocused(focused);
      return;
    }
    const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
    const target = stripFocusTarget(event.key, tabs.indexOf(focused as HTMLElement), tabs.length);
    if (target === undefined) return;
    event.preventDefault();
    tabs[target]?.focus();
  };
  return (
    <div className="chat-tab-strip">
      <div
        className="chat-tab-list"
        role="tablist"
        aria-label="Open tabs"
        aria-orientation="horizontal"
        onKeyDown={onKeyDown}
      >
        {chats.map((chat) => {
          const active = isSelected("chat", chat.id);
          return (
            <div
              key={`chat:${chat.id}`}
              className="chat-tab"
              data-selected={active || undefined}
              data-preview={!chat.kept || undefined}
            >
              <button
                type="button"
                role="tab"
                className="chat-tab-button"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                data-chat-tab={chat.id}
                title={
                  chat.kept ? chat.label : `${chat.label} (preview; double-click to keep this tab)`
                }
                onClick={() => onChat(chat.id)}
                onDoubleClick={() => onKeepChat(chat.id)}
              >
                <Icon name="chat" />
                <span className="chat-tab-label">{chat.label}</span>
              </button>
              {chats.length > 1 && (
                <button
                  type="button"
                  className="chat-tab-close"
                  aria-label={`Close ${chat.label}`}
                  tabIndex={-1}
                  onClick={() => onCloseChat(chat.id)}
                >
                  <Icon name="close" />
                </button>
              )}
            </div>
          );
        })}
        {documents.length > 0 && <span className="chat-tab-divider" aria-hidden="true" />}
        {documents.map((document) => {
          const active = isSelected("document", document.id);
          return (
            <div
              key={`document:${document.id}`}
              className="chat-tab"
              data-selected={active || undefined}
              data-beside-chat={(!active && besideChat === document.id) || undefined}
            >
              <button
                type="button"
                role="tab"
                className="chat-tab-button"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                data-document-tab={document.id}
                title={document.title}
                onClick={() => onDocument(document.id)}
              >
                <Icon name={document.icon} />
                <span className="chat-tab-label">{document.label}</span>
              </button>
              {document.closeButton !== false && (
                <button
                  type="button"
                  className="chat-tab-close"
                  aria-label={`Close ${document.label}`}
                  tabIndex={-1}
                  onClick={() => onCloseDocument(document.id)}
                >
                  <Icon name="close" />
                </button>
              )}
            </div>
          );
        })}
      </div>
      {onOpenFiles && (
        <button
          type="button"
          className="chat-tab-add"
          aria-label="Open File Explorer in a tab"
          title="Open File Explorer in a tab"
          onClick={onOpenFiles}
        >
          <Icon name="add" />
        </button>
      )}
    </div>
  );
}
