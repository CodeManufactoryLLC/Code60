import type { TerminalTarget } from "../bridge/index.js";
import type { IconName } from "./icons.js";
import type { ReviewPreview, ReviewScope } from "./review-actions.js";
import type { ReviewAddress } from "./review-content.js";
import { reviewScopeKey } from "./review-session.js";

/** What fills a chat's area: the conversation, or one of its views. Picked in the chat's switcher. */
export type ChatView = "chat" | "changes" | "files" | "recall" | "terminal";

/** The switcher's segments, in order. */
export const chatViews: readonly { id: ChatView; label: string }[] = [
  { id: "chat", label: "Chat" },
  { id: "changes", label: "Changes" },
  { id: "files", label: "Files" },
  { id: "recall", label: "Memory Recall" },
  { id: "terminal", label: "Terminal" },
];

/** A tab in the Files view's own row, after its Explorer: a file, a revision or a proposal. */
export type FileTab =
  | { id: number; kind: "file"; path: string; source?: ReviewAddress }
  | {
      id: number;
      kind: "revision";
      reviewId: string;
      revisionId: string;
      title: string;
      scope?: ReviewScope;
      related?: ReviewPreview["related"];
    }
  | { id: number; kind: "application"; preview: ReviewPreview };

/**
 * One chat's views: which one is on show, the Files view's open tabs (`active` null shows its
 * Explorer), and the terminal once one has been opened, which then stays until the chat goes.
 */
export interface FileTabs {
  view: ChatView;
  entries: FileTab[];
  active: number | null;
  nextId: number;
  terminal?: { target: TerminalTarget; label: string };
}

/** Ids 1 to 4 name the views when reported; file tabs count on from 5. */
export const viewTabIds = { changes: 1, explorer: 2, recall: 3, terminal: 4 } as const;

export const emptyFileTabs = (): FileTabs => ({
  view: "chat",
  entries: [],
  active: null,
  nextId: 5,
});

export type FileTabAction =
  | { type: "view"; view: ChatView }
  /** Shows the Files view at its Explorer. */
  | { type: "browse" }
  | { type: "changes" | "recall" }
  | { type: "file"; path: string; source?: ReviewAddress }
  | {
      type: "revision";
      reviewId: string;
      revisionId: string;
      title: string;
      scope?: ReviewScope;
      related?: ReviewPreview["related"];
    }
  | { type: "application"; preview: ReviewPreview }
  | { type: "terminal"; target: TerminalTarget; label: string }
  | { type: "select" | "close"; id: number }
  | { type: "move"; id: number; to: number };

function sameTab(tab: FileTab, action: FileTabAction): boolean {
  if (action.type === "application")
    return (
      tab.kind === "application" && JSON.stringify(tab.preview) === JSON.stringify(action.preview)
    );
  if (action.type === "revision")
    return (
      tab.kind === "revision" &&
      tab.reviewId === action.reviewId &&
      tab.revisionId === action.revisionId &&
      JSON.stringify(tab.related) === JSON.stringify(action.related) &&
      (!tab.scope || !action.scope || reviewScopeKey(tab.scope) === reviewScopeKey(action.scope))
    );
  if (action.type === "file")
    return (
      tab.kind === "file" &&
      tab.path === action.path &&
      tab.source?.reviewId === action.source?.reviewId &&
      tab.source?.revisionId === action.source?.revisionId &&
      tab.source?.fileKey === action.source?.fileKey
    );
  return false;
}

function newTab(id: number, action: FileTabAction): FileTab | undefined {
  if (action.type === "application") return { id, kind: "application", preview: action.preview };
  if (action.type === "revision")
    return {
      id,
      kind: "revision",
      reviewId: action.reviewId,
      revisionId: action.revisionId,
      title: action.title,
      ...(action.scope ? { scope: action.scope } : {}),
      ...(action.related ? { related: action.related } : {}),
    };
  if (action.type === "file")
    return {
      id,
      kind: "file",
      path: action.path,
      ...(action.source ? { source: action.source } : {}),
    };
  return undefined;
}

export function updateFileTabs(state: FileTabs, action: FileTabAction): FileTabs {
  const show = (view: ChatView, next: FileTabs = state) =>
    next.view === view ? next : { ...next, view };
  switch (action.type) {
    case "view":
      return show(action.view);
    case "browse":
      return state.view === "files" && state.active === null
        ? state
        : { ...state, view: "files", active: null };
    case "changes":
    case "recall":
      return show(action.type);
    case "terminal":
      return state.terminal
        ? show("terminal")
        : { ...state, view: "terminal", terminal: { target: action.target, label: action.label } };
    case "select":
      if (!state.entries.some((tab) => tab.id === action.id)) return state;
      return state.view === "files" && state.active === action.id
        ? state
        : { ...state, view: "files", active: action.id };
    case "close": {
      const index = state.entries.findIndex((tab) => tab.id === action.id);
      if (index === -1) return state;
      return {
        ...state,
        entries: state.entries.filter((tab) => tab.id !== action.id),
        // Closing the shown tab shows its next neighbour, else the previous, else the Explorer.
        active:
          state.active === action.id
            ? (state.entries[index + 1]?.id ?? state.entries[index - 1]?.id ?? null)
            : state.active,
      };
    }
    case "move": {
      const index = state.entries.findIndex((tab) => tab.id === action.id);
      if (index === -1) return state;
      const entries = [...state.entries];
      const [tab] = entries.splice(index, 1);
      if (!tab) return state;
      entries.splice(Math.max(0, Math.min(entries.length, action.to)), 0, tab);
      return { ...state, entries };
    }
  }
  const existing = state.entries.find((tab) => sameTab(tab, action));
  if (existing) return { ...state, view: "files", active: existing.id };
  const tab = newTab(state.nextId, action);
  if (!tab) return state;
  return {
    ...state,
    view: "files",
    entries: [...state.entries, tab],
    active: tab.id,
    nextId: state.nextId + 1,
  };
}

export function fileTabLabel(tab: FileTab, entries: readonly FileTab[]): string {
  if (tab.kind === "application") return `Application: ${tab.preview.title}`;
  if (tab.kind === "revision") return tab.title;
  if (tab.source) return `${tab.path.split("/").at(-1)} (${tab.source.label})`;
  const name = tab.path.split("/").at(-1) ?? tab.path;
  return entries.some(
    (other) =>
      other.kind === "file" && other.id !== tab.id && other.path.split("/").at(-1) === name,
  )
    ? tab.path
    : name;
}

/** How each open tab is listed in the Files view's row. */
export function fileTabViews(entries: readonly FileTab[]): {
  id: number;
  label: string;
  title: string;
  icon: IconName;
}[] {
  return entries.map((tab) => ({
    id: tab.id,
    label: fileTabLabel(tab, entries),
    title: tab.kind === "file" ? tab.path : fileTabLabel(tab, entries),
    icon: tab.kind === "revision" ? "file--diff" : "document",
  }));
}

/** The label a view's segment and its area carry. */
export function chatViewLabel(view: ChatView): string {
  return chatViews.find((entry) => entry.id === view)?.label ?? "Chat";
}
