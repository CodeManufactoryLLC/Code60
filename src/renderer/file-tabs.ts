import type { TerminalTarget } from "../bridge/index.js";
import type { IconName } from "./icons.js";
import type { ReviewPreview, ReviewScope } from "./review-actions.js";
import type { ReviewAddress } from "./review-content.js";
import { reviewScopeKey } from "./review-session.js";
export const fileMainViews = {
  explorer: { label: "File Explorer", icon: "folder" },
  changes: { label: "Changes", icon: "task--tools" },
  recall: { label: "Memory Recall", icon: "document" },
} as const;

export type FileTab =
  | { id: number; kind: "blank" | "explorer" | "recall" }
  | { id: number; kind: "file"; path: string; source?: ReviewAddress }
  | { id: number; kind: "changes" }
  | {
      id: number;
      kind: "revision";
      reviewId: string;
      revisionId: string;
      title: string;
      scope?: ReviewScope;
      related?: ReviewPreview["related"];
    }
  | { id: number; kind: "application"; preview: ReviewPreview }
  | { id: number; kind: "terminal"; target: TerminalTarget; label: string };

export interface FileTabs {
  entries: FileTab[];
  active: number | null;
  nextId: number;
}

export const emptyFileTabs = (): FileTabs => ({
  entries: [],
  active: null,
  nextId: 1,
});

export type FileTabAction =
  | { type: "blank" | "explorer" | "browse" | "recall" }
  | { type: "file"; path: string; source?: ReviewAddress }
  | { type: "changes" | "ensure-changes" }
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

export function updateFileTabs(state: FileTabs, action: FileTabAction): FileTabs {
  if (action.type === "ensure-changes") {
    if (state.entries.some((tab) => tab.kind === "changes")) return state;
    const tab: FileTab = {
      id: state.nextId,
      kind: "changes",
    };
    return {
      ...state,
      entries: [...state.entries, tab],
      active: state.active ?? tab.id,
      nextId: state.nextId + 1,
    };
  }
  if (action.type === "select")
    return state.entries.some((tab) => tab.id === action.id)
      ? { ...state, active: action.id }
      : state;
  if (action.type === "close") {
    const index = state.entries.findIndex((tab) => tab.id === action.id);
    if (index === -1) return state;
    return {
      ...state,
      entries: state.entries.filter((tab) => tab.id !== action.id),
      active:
        state.active === action.id
          ? (state.entries[index + 1]?.id ?? state.entries[index - 1]?.id ?? null)
          : state.active,
    };
  }
  if (action.type === "move") {
    const index = state.entries.findIndex((tab) => tab.id === action.id);
    if (index === -1) return state;
    const entries = [...state.entries];
    const [tab] = entries.splice(index, 1);
    if (!tab) return state;
    entries.splice(Math.max(0, Math.min(entries.length, action.to)), 0, tab);
    return { ...state, entries };
  }
  if (
    action.type === "application" ||
    action.type === "file" ||
    action.type === "browse" ||
    action.type === "recall" ||
    action.type === "changes" ||
    action.type === "revision"
  ) {
    const existing = state.entries.find((tab) =>
      action.type === "application"
        ? tab.kind === "application" &&
          JSON.stringify(tab.preview) === JSON.stringify(action.preview)
        : action.type === "changes"
          ? tab.kind === "changes"
          : action.type === "recall"
            ? tab.kind === "recall"
            : action.type === "revision"
              ? tab.kind === "revision" &&
                tab.reviewId === action.reviewId &&
                tab.revisionId === action.revisionId &&
                JSON.stringify(tab.related) === JSON.stringify(action.related) &&
                (!tab.scope ||
                  !action.scope ||
                  reviewScopeKey(tab.scope) === reviewScopeKey(action.scope))
              : action.type === "file"
                ? tab.kind === "file" &&
                  tab.path === action.path &&
                  tab.source?.reviewId === action.source?.reviewId &&
                  tab.source?.revisionId === action.source?.revisionId &&
                  tab.source?.fileKey === action.source?.fileKey
                : tab.kind === "explorer",
    );
    if (existing)
      return {
        ...state,
        active: existing.id,
      };
  }
  const kind = action.type === "browse" ? "explorer" : action.type;
  const active = state.entries.find((tab) => tab.id === state.active);
  if (action.type === "terminal" && active?.kind === "blank") {
    return {
      ...state,
      entries: state.entries.map((tab) =>
        tab.id === active.id
          ? { id: tab.id, kind: "terminal", target: action.target, label: action.label }
          : tab,
      ),
    };
  }
  if ((kind === "explorer" || kind === "recall") && active?.kind === "blank") {
    return {
      ...state,
      entries: state.entries.map((tab) => (tab.id === active.id ? { id: tab.id, kind } : tab)),
    };
  }
  const tab: FileTab =
    action.type === "terminal"
      ? { id: state.nextId, kind: "terminal", target: action.target, label: action.label }
      : action.type === "application"
        ? { id: state.nextId, kind: "application", preview: action.preview }
        : action.type === "changes"
          ? {
              id: state.nextId,
              kind: "changes",
            }
          : action.type === "revision"
            ? {
                id: state.nextId,
                kind: "revision",
                reviewId: action.reviewId,
                revisionId: action.revisionId,
                title: action.title,
                ...(action.scope ? { scope: action.scope } : {}),
                ...(action.related ? { related: action.related } : {}),
              }
            : action.type === "file"
              ? {
                  id: state.nextId,
                  kind: "file",
                  path: action.path,
                  ...(action.source ? { source: action.source } : {}),
                }
              : {
                  id: state.nextId,
                  kind: kind === "recall" ? "recall" : kind === "blank" ? "blank" : "explorer",
                };
  return {
    ...state,
    entries: [...state.entries, tab],
    active: tab.id,
    nextId: state.nextId + 1,
  };
}

export function fileTabLabel(tab: FileTab, entries: FileTab[]): string {
  if (tab.kind === "terminal") {
    const sameLabel = entries.filter(
      (entry): entry is Extract<FileTab, { kind: "terminal" }> =>
        entry.kind === "terminal" && entry.label === tab.label,
    );
    const base = tab.label ? `Terminal: ${tab.label}` : "Terminal";
    if (sameLabel.length <= 1) return base;
    const index = sameLabel.findIndex((entry) => entry.id === tab.id);
    return `${base} (${index + 1})`;
  }
  if (tab.kind === "application") return `Application: ${tab.preview.title}`;
  if (tab.kind === "changes" || tab.kind === "recall" || tab.kind === "explorer")
    return fileMainViews[tab.kind].label;
  if (tab.kind === "revision") return tab.title;
  if (tab.kind !== "file") return "New tab";
  if (tab.source) return `${tab.path.split("/").at(-1)} (${tab.source.label})`;
  const name = tab.path.split("/").at(-1) ?? tab.path;
  return entries.some(
    (other) =>
      other.kind === "file" && other.id !== tab.id && other.path.split("/").at(-1) === name,
  )
    ? tab.path
    : name;
}

/** How each open tab is listed wherever tabs are chosen: the panel's selector and the tab strip. */
export function fileTabViews(entries: FileTab[]): {
  id: number;
  label: string;
  title: string;
  icon: IconName;
  closeButton: boolean;
}[] {
  return entries.map((tab) => ({
    id: tab.id,
    label: fileTabLabel(tab, entries),
    title: tab.kind === "file" ? tab.path : fileTabLabel(tab, entries),
    closeButton:
      tab.kind === "file" ||
      tab.kind === "revision" ||
      tab.kind === "application" ||
      tab.kind === "terminal",
    icon:
      tab.kind === "changes" || tab.kind === "explorer" || tab.kind === "recall"
        ? fileMainViews[tab.kind].icon
        : tab.kind === "terminal"
          ? "terminal"
          : tab.kind === "revision"
            ? "file--diff"
            : "document",
  }));
}
