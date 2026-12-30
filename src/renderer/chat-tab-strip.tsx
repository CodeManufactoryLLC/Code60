import { type KeyboardEvent, useState } from "react";
import { Icon, type IconName } from "./icons.js";
import { useSelectionOrigin } from "./selection-origin.js";
import { useTabStripDrag } from "./tab-drag.js";
import { TabLabel } from "./tab-label.js";

/** A chat's or a page's tab (`chat-tabs.ts`). */
export interface StripTab {
  id: string;
  kind: "chat" | "page";
  label: string;
  kept: boolean;
  working?: boolean | undefined;
  /** Origami figure or Work Owner flag URL; replaces the generic chat icon when present. */
  iconUrl?: string | undefined;
  /** A page tab's icon. */
  icon?: IconName | undefined;
}

export interface StripDocument {
  id: number;
  label: string;
  title: string;
  icon: IconName;
}

/** Which tab fills the work area: a chat or page, a campaign's document, or the New tab. */
export type StripSelection =
  { kind: "tab"; id: string } | { kind: "document"; id: number } | { kind: "blank" };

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
 * One row of tabs over the Main Tab Area: the chats and pages open in this window, then any
 * campaign documents, then the New tab when open. A chat's views are chosen in its own switcher,
 * never here. Presentation only; the owner holds every tab and decides what a choice does.
 * Every tab has a Close, the last one too. Tabs can be dragged or reordered with Alt+Left/Right.
 */
export function ChatTabStrip({
  tabs: entries,
  documents,
  selected,
  owner,
  onTab,
  onKeepTab,
  onCloseTab,
  onMoveTab,
  onDocument,
  onCloseDocument,
  onMoveDocument,
  blank = false,
  onBlank,
  onCloseBlank,
  onNewTab,
}: {
  tabs: readonly StripTab[];
  documents: readonly StripDocument[];
  selected: StripSelection | undefined;
  /** The chat the listed documents belong to; marked while one of them fills the work area. */
  owner?: string | undefined;
  onTab(id: string): void;
  onKeepTab(id: string): void;
  onCloseTab(id: string): void;
  onMoveTab(id: string, to: number): void;
  onDocument(id: number): void;
  onCloseDocument(id: number): void;
  onMoveDocument(id: number, to: number): void;
  /** The New tab is open. */
  blank?: boolean;
  onBlank?: (() => void) | undefined;
  onCloseBlank?: (() => void) | undefined;
  /** Opens the New tab, which lists chats to open. */
  onNewTab?: (() => void) | undefined;
}) {
  const selection = useSelectionOrigin("horizontal");
  const isSelected = (kind: "tab" | "document", id: string | number) =>
    selected?.kind === kind && selected.id === id;
  const focusedTab = (element: Element) => {
    const key = element.getAttribute("data-chat-tab") ?? element.getAttribute("data-page-tab");
    const tabIndex = entries.findIndex((entry) => entry.id === key);
    if (tabIndex !== -1) return { kind: "tab" as const, id: key as string, index: tabIndex };
    const document = element.getAttribute("data-document-tab");
    const index = documents.findIndex((entry) => String(entry.id) === document);
    const id = documents[index]?.id;
    return id === undefined ? undefined : { kind: "document" as const, id, index };
  };
  const [announcement, setAnnouncement] = useState("");
  const drag = useTabStripDrag({
    tab: {
      keys: entries.map((entry) => entry.id),
      move(id, to, count) {
        onMoveTab(id, to);
        setAnnouncement(`Tab moved to position ${to + 1} of ${count}.`);
      },
    },
    document: {
      keys: documents.map((entry) => String(entry.id)),
      move(key, to, count) {
        onMoveDocument(Number(key), to);
        setAnnouncement(`Tab moved to position ${to + 1} of ${count}.`);
      },
    },
  });
  // Alt+Left/Right reorders a tab among its own kind: chats and pages together, documents apart.
  const move = (tab: NonNullable<ReturnType<typeof focusedTab>>, by: number) => {
    const count = tab.kind === "tab" ? entries.length : documents.length;
    const to = tab.index + by;
    if (to < 0 || to >= count) return;
    if (tab.kind === "tab") onMoveTab(tab.id, to);
    else onMoveDocument(tab.id, to);
    setAnnouncement(`Tab moved to position ${to + 1} of ${count}.`);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const focused = event.target as Element;
    if (focused.getAttribute("role") !== "tab") return;
    const tab = focusedTab(focused);
    if (event.key === "Delete") {
      event.preventDefault();
      if (focused.getAttribute("data-blank-tab") !== null) onCloseBlank?.();
      else if (tab?.kind === "tab") onCloseTab(tab.id);
      else if (tab?.kind === "document") onCloseDocument(tab.id);
      return;
    }
    if (event.altKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      event.stopPropagation();
      if (tab) move(tab, event.key === "ArrowLeft" ? -1 : 1);
      return;
    }
    const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
    const target = stripFocusTarget(event.key, tabs.indexOf(focused as HTMLElement), tabs.length);
    if (target === undefined) return;
    event.preventDefault();
    tabs[target]?.focus();
  };
  return (
    <div className="chat-tab-strip" {...drag.stripProps}>
      <div
        className="chat-tab-list"
        role="tablist"
        aria-label="Open tabs"
        aria-orientation="horizontal"
        onKeyDown={onKeyDown}
      >
        {entries.map((tab, index) => {
          const active = isSelected("tab", tab.id);
          return (
            <div
              key={`${tab.kind}:${tab.id}`}
              ref={active ? selection : undefined}
              className="chat-tab"
              {...drag.itemProps("tab", tab.id, index)}
              data-selected={active || undefined}
              data-owner={(!active && tab.id === owner) || undefined}
              data-preview={!tab.kept || undefined}
            >
              <button
                type="button"
                role="tab"
                className="chat-tab-button"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                {...(tab.kind === "page"
                  ? { "data-page-tab": tab.id }
                  : { "data-chat-tab": tab.id })}
                title={
                  tab.kept ? tab.label : `${tab.label} (preview; double-click to keep this tab)`
                }
                aria-description={tab.working ? "Working" : undefined}
                onClick={() => onTab(tab.id)}
                onDoubleClick={() => onKeepTab(tab.id)}
              >
                {tab.kind === "page" ? (
                  <Icon name={tab.icon ?? "document"} />
                ) : tab.iconUrl ? (
                  <img
                    className="chat-tab-icon"
                    src={tab.iconUrl}
                    alt=""
                    width={16}
                    height={16}
                    draggable={false}
                  />
                ) : (
                  <Icon name="chat" />
                )}
                {/* A working chat shows it on its title, on the tab on show too. */}
                <TabLabel
                  text={tab.label}
                  shown={tab.working ? "own" : undefined}
                  kept={tab.kept}
                />
              </button>
              <button
                type="button"
                className="chat-tab-close"
                aria-label={`Close ${tab.label}`}
                tabIndex={-1}
                onClick={() => onCloseTab(tab.id)}
              >
                <Icon name="close" />
              </button>
            </div>
          );
        })}
        {documents.length > 0 && <span className="chat-tab-divider" aria-hidden="true" />}
        {documents.map((document, index) => {
          const active = isSelected("document", document.id);
          return (
            <div
              key={`document:${document.id}`}
              ref={active ? selection : undefined}
              className="chat-tab"
              {...drag.itemProps("document", String(document.id), index)}
              data-selected={active || undefined}
            >
              <button
                type="button"
                role="tab"
                className="chat-tab-button"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                data-document-tab={document.id}
                title={`${document.title} (Delete to close; Alt+Left/Right to reorder)`}
                onClick={() => onDocument(document.id)}
              >
                <Icon name={document.icon} />
                <TabLabel text={document.label} />
              </button>
              <button
                type="button"
                className="chat-tab-close"
                aria-label={`Close ${document.label}`}
                tabIndex={-1}
                onClick={() => onCloseDocument(document.id)}
              >
                <Icon name="close" />
              </button>
            </div>
          );
        })}
        {blank && (
          <div
            className="chat-tab"
            ref={selected?.kind === "blank" ? selection : undefined}
            data-selected={selected?.kind === "blank" || undefined}
          >
            <button
              type="button"
              role="tab"
              className="chat-tab-button"
              aria-selected={selected?.kind === "blank"}
              tabIndex={selected?.kind === "blank" ? 0 : -1}
              data-blank-tab=""
              title="New tab (Delete to close)"
              onClick={onBlank}
            >
              <Icon name="add" />
              <TabLabel text="New tab" />
            </button>
            <button
              type="button"
              className="chat-tab-close"
              aria-label="Close New tab"
              tabIndex={-1}
              onClick={onCloseBlank}
            >
              <Icon name="close" />
            </button>
          </div>
        )}
      </div>
      {onNewTab && (
        <button
          type="button"
          className="chat-tab-add"
          aria-label="New tab"
          title="New tab: open a chat"
          onClick={onNewTab}
        >
          <Icon name="add" />
        </button>
      )}
      <span className="sr-only" role="status">
        {announcement}
      </span>
    </div>
  );
}
