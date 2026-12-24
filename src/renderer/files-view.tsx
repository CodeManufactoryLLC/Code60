import { type KeyboardEvent, type ReactNode, useState } from "react";
import { stripFocusTarget } from "./chat-tab-strip.js";
import { type FileTabAction, type FileTabs, fileTabViews } from "./file-tabs.js";
import { Icon } from "./icons.js";

/**
 * What a key on a focused tab in the Files row does: Delete closes a file tab, Alt+Left/Right
 * moves it among the file tabs (the Explorer stays first). Undefined leaves the key alone.
 */
export function filesRowKey(
  key: string,
  altKey: boolean,
  tab: number | null,
  entries: readonly { id: number }[],
): FileTabAction | { type: "none" } | undefined {
  if (tab === null) return key === "Delete" ? { type: "none" } : undefined;
  if (key === "Delete") return { type: "close", id: tab };
  if (!altKey || (key !== "ArrowLeft" && key !== "ArrowRight")) return undefined;
  const index = entries.findIndex((entry) => entry.id === tab);
  const to = index + (key === "ArrowLeft" ? -1 : 1);
  return to < 0 || to >= entries.length ? { type: "none" } : { type: "move", id: tab, to };
}

/**
 * The Files view: its own row of tabs, the Explorer first and then each open file, revision or
 * proposal, over whichever is shown. Opening, closing and reordering work as the chat's tabs do.
 */
export function FilesView({
  tabs,
  onAction,
  children,
}: {
  tabs: FileTabs;
  onAction(action: FileTabAction): void;
  children: ReactNode;
}) {
  const files = fileTabViews(tabs.entries);
  const [announcement, setAnnouncement] = useState("");
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const focused = event.target as HTMLElement;
    if (focused.getAttribute("role") !== "tab") return;
    const raw = focused.getAttribute("data-file-tab");
    const tab = raw === null || raw === "explorer" ? null : Number(raw);
    const action = filesRowKey(event.key, event.altKey, tab, tabs.entries);
    if (action) {
      event.preventDefault();
      event.stopPropagation();
      if (action.type === "none") return;
      onAction(action);
      if (action.type === "move")
        setAnnouncement(`Tab moved to position ${action.to + 1} of ${tabs.entries.length}.`);
      return;
    }
    const all = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
    const target = stripFocusTarget(event.key, all.indexOf(focused), all.length);
    if (target === undefined) return;
    event.preventDefault();
    all[target]?.focus();
  };
  const explorer = tabs.active === null;
  return (
    <div className="files-view">
      <div className="chat-tab-strip files-tab-row">
        <div
          className="chat-tab-list"
          role="tablist"
          aria-label="Open files"
          aria-orientation="horizontal"
          onKeyDown={onKeyDown}
        >
          <div className="chat-tab" data-selected={explorer || undefined}>
            <button
              type="button"
              role="tab"
              className="chat-tab-button"
              aria-selected={explorer}
              tabIndex={explorer ? 0 : -1}
              data-file-tab="explorer"
              title="File Explorer"
              onClick={() => onAction({ type: "browse" })}
            >
              <Icon name="folder" />
              <span className="chat-tab-label">Explorer</span>
            </button>
          </div>
          {files.map((file) => {
            const selected = tabs.active === file.id;
            return (
              <div key={file.id} className="chat-tab" data-selected={selected || undefined}>
                <button
                  type="button"
                  role="tab"
                  className="chat-tab-button"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  data-file-tab={file.id}
                  title={`${file.title} (Delete to close; Alt+Left/Right to reorder)`}
                  onClick={() => onAction({ type: "select", id: file.id })}
                >
                  <Icon name={file.icon} />
                  <span className="chat-tab-label">{file.label}</span>
                </button>
                <button
                  type="button"
                  className="chat-tab-close"
                  aria-label={`Close ${file.label}`}
                  tabIndex={-1}
                  onClick={() => onAction({ type: "close", id: file.id })}
                >
                  <Icon name="close" />
                </button>
              </div>
            );
          })}
        </div>
        <span className="sr-only" role="status">
          {announcement}
        </span>
      </div>
      <div className="files-view-content">{children}</div>
    </div>
  );
}
