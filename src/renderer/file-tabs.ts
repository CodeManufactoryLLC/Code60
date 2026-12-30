import type { TerminalTarget } from "../bridge/index.js";
import type { IconName } from "./icons.js";
import type { ReviewPreview, ReviewScope } from "./review-actions.js";
import type { ReviewAddress } from "./review-content.js";
import { reviewScopeKey } from "./review-session.js";

/** Primary chat-associated tab types offered on the Sidecar's New Tab page and `+` dropdown. */
export type SidecarChoiceKind =
  "campaign-home" | "explorer" | "workspace" | "terminal" | "changes" | "recall" | "subagents";

export const sidecarChoices: readonly {
  kind: SidecarChoiceKind;
  label: string;
  icon: IconName;
}[] = [
  { kind: "explorer", label: "File Explorer", icon: "folder" },
  { kind: "terminal", label: "Terminal", icon: "terminal" },
  { kind: "changes", label: "Changes", icon: "file--diff" },
  { kind: "recall", label: "Memory Recall", icon: "book" },
  { kind: "subagents", label: "Subagents", icon: "ai-agent" },
];

const campaignHomeChoice = { kind: "campaign-home", label: "Campaign Home", icon: "home" } as const;

/**
 * The Sidecar's choices for one chat. A campaign's Work Owner and assistants also browse the
 * campaign's workspace folder, in a Workspace tab beside the File Explorer. Every chat of a
 * campaign (its Work Owner's, its assistants' and its subagents') is offered Campaign Home first;
 * the other choices keep their labels and order.
 */
export function sidecarChoicesFor(workspace: boolean, campaignHome = false): typeof sidecarChoices {
  const choices = workspace
    ? sidecarChoices.flatMap((choice) =>
        choice.kind === "explorer"
          ? [choice, { kind: "workspace", label: "Workspace", icon: "workspace" } as const]
          : [choice],
      )
    : sidecarChoices;
  return campaignHome ? [campaignHomeChoice, ...choices] : choices;
}

/**
 * A tab open in a chat's Sidecar:
 * - At most one each of `explorer`, `workspace`, `changes`, `recall`, and `campaign-home`.
 * - One or more `terminal` tabs (each owning an independent PTY session).
 * - One or more associated `file`, `revision`, or `application` preview tabs (deduplicated by source).
 * - One or more `workspace-file` tabs: files of the campaign's workspace, by relative path.
 */
export type FileTab =
  /** Campaign Home of the campaign the chat belongs to, which the tab itself does not name. */
  | { id: number; kind: "campaign-home" }
  | { id: number; kind: "explorer" }
  | { id: number; kind: "workspace" }
  | { id: number; kind: "workspace-file"; path: string }
  | { id: number; kind: "changes" }
  | { id: number; kind: "recall" }
  | { id: number; kind: "subagents" }
  | {
      id: number;
      kind: "terminal";
      target: TerminalTarget | null;
      label: string;
      ordinal: number;
    }
  | { id: number; kind: "file"; path: string; source?: ReviewAddress; root?: string; line?: number }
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

/** One chat's open Sidecar tabs and which tab is focused (`active` is null when no tabs are open). */
export interface FileTabs {
  entries: FileTab[];
  active: number | null;
  nextId: number;
  /**
   * This Sidecar has had a Campaign Home tab, also if it was closed since. Kept with the tabs, so
   * in memory only: the Campaign Manager's chat gets the tab by default only while this is unset.
   */
  campaignHomeOpened?: true;
}

export const emptyFileTabs = (): FileTabs => ({
  entries: [],
  active: null,
  nextId: 1,
});

export type FileTabAction =
  /**
   * Opens or focuses the single File Explorer or Workspace tab. With `pair`, a newly opened one
   * brings the other beside it when it is not open: a campaign chat shows both together.
   */
  | { type: "browse" | "workspace"; pair?: true }
  /** Opens or focuses a campaign workspace file's tab. */
  | { type: "workspace-file"; path: string }
  /** Opens or focuses the single Changes, Memory Recall, or Subagents tab. */
  | { type: "changes" | "recall" | "subagents" }
  /** Opens or focuses the chat's single Campaign Home tab. */
  | { type: "campaign-home" }
  /** Opens a new Terminal tab and focuses it. */
  | { type: "terminal"; target: TerminalTarget | null; label: string }
  | { type: "file"; path: string; source?: ReviewAddress; root?: string; line?: number }
  | {
      type: "revision";
      reviewId: string;
      revisionId: string;
      title: string;
      scope?: ReviewScope;
      related?: ReviewPreview["related"];
    }
  | { type: "application"; preview: ReviewPreview }
  | { type: "select" | "close"; id: number }
  | { type: "move"; id: number; to: number };

function sameTab(tab: FileTab, action: FileTabAction): boolean {
  if (action.type === "browse") return tab.kind === "explorer";
  if (action.type === "workspace") return tab.kind === "workspace";
  if (action.type === "workspace-file")
    return tab.kind === "workspace-file" && tab.path === action.path;
  if (action.type === "changes") return tab.kind === "changes";
  if (action.type === "recall") return tab.kind === "recall";
  if (action.type === "subagents") return tab.kind === "subagents";
  if (action.type === "campaign-home") return tab.kind === "campaign-home";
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
      tab.root === action.root &&
      tab.source?.reviewId === action.source?.reviewId &&
      tab.source?.revisionId === action.source?.revisionId &&
      tab.source?.fileKey === action.source?.fileKey
    );
  return false;
}

function nextTerminalOrdinal(entries: readonly FileTab[]): number {
  const used = new Set(
    entries
      .filter((tab): tab is Extract<FileTab, { kind: "terminal" }> => tab.kind === "terminal")
      .map((tab) => tab.ordinal),
  );
  let ordinal = 1;
  while (used.has(ordinal)) ordinal += 1;
  return ordinal;
}

function newTab(
  id: number,
  entries: readonly FileTab[],
  action: FileTabAction,
): FileTab | undefined {
  switch (action.type) {
    case "browse":
      return { id, kind: "explorer" };
    case "workspace":
      return { id, kind: "workspace" };
    case "workspace-file":
      return { id, kind: "workspace-file", path: action.path };
    case "changes":
      return { id, kind: "changes" };
    case "recall":
      return { id, kind: "recall" };
    case "subagents":
      return { id, kind: "subagents" };
    case "campaign-home":
      return { id, kind: "campaign-home" };
    case "terminal":
      return {
        id,
        kind: "terminal",
        target: action.target,
        label: action.label,
        ordinal: nextTerminalOrdinal(entries),
      };
    case "application":
      return { id, kind: "application", preview: action.preview };
    case "revision":
      return {
        id,
        kind: "revision",
        reviewId: action.reviewId,
        revisionId: action.revisionId,
        title: action.title,
        ...(action.scope ? { scope: action.scope } : {}),
        ...(action.related ? { related: action.related } : {}),
      };
    case "file":
      return {
        id,
        kind: "file",
        path: action.path,
        ...(action.source ? { source: action.source } : {}),
        ...(action.root ? { root: action.root } : {}),
        ...(action.line ? { line: action.line } : {}),
      };
    default:
      return undefined;
  }
}

export function updateFileTabs(state: FileTabs, action: FileTabAction): FileTabs {
  switch (action.type) {
    case "select":
      if (!state.entries.some((tab) => tab.id === action.id)) return state;
      return state.active === action.id ? state : { ...state, active: action.id };
    case "close": {
      const index = state.entries.findIndex((tab) => tab.id === action.id);
      if (index === -1) return state;
      const entries = state.entries.filter((tab) => tab.id !== action.id);
      return {
        ...state,
        entries,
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
      const targetIndex = Math.max(0, Math.min(entries.length, action.to));
      if (targetIndex === index) return state;
      entries.splice(targetIndex, 0, tab);
      return { ...state, entries };
    }
  }
  if (action.type !== "terminal") {
    const existing = state.entries.find((tab) => sameTab(tab, action));
    if (existing) {
      if (action.type === "file" && existing.kind === "file" && action.line) {
        const target = { ...existing, line: action.line };
        return {
          ...state,
          active: existing.id,
          entries: state.entries.map((tab) => (tab === existing ? target : tab)),
        };
      }
      return state.active === existing.id ? state : { ...state, active: existing.id };
    }
  }
  const tab = newTab(state.nextId, state.entries, action);
  if (!tab) return state;
  if ((action.type === "browse" || action.type === "workspace") && action.pair)
    return paired(state, tab);
  return {
    ...state,
    entries: [...state.entries, tab],
    active: tab.id,
    nextId: state.nextId + 1,
    ...(tab.kind === "campaign-home" ? { campaignHomeOpened: true as const } : {}),
  };
}

/** A new Explorer or Workspace tab beside the other, which opens too if it is not open. */
function paired(state: FileTabs, tab: FileTab): FileTabs {
  const kind = tab.kind === "explorer" ? "workspace" : "explorer";
  const partner = state.entries.find((entry) => entry.kind === kind);
  const other: FileTab = partner ?? { id: state.nextId + 1, kind };
  const pair = tab.kind === "explorer" ? [tab, other] : [other, tab];
  const at = partner ? state.entries.indexOf(partner) : state.entries.length;
  const rest = state.entries.filter((entry) => entry !== partner);
  return {
    ...state,
    entries: [...rest.slice(0, at), ...pair, ...rest.slice(at)],
    active: tab.id,
    nextId: state.nextId + (partner ? 1 : 2),
  };
}

/** A Sidecar action of a campaign's Work Owner or assistant: Explorer and Workspace come as a pair. */
export function workspacePairAction(action: FileTabAction): FileTabAction {
  return action.type === "browse" || action.type === "workspace"
    ? { ...action, pair: true }
    : action;
}

/** The chat's Campaign Home tab, if it has one. */
export function campaignHomeTab(state: FileTabs): FileTab | undefined {
  return state.entries.find((tab) => tab.kind === "campaign-home");
}

export function activeSidecarTab(state: FileTabs): FileTab | undefined {
  if (state.active === null) return undefined;
  return state.entries.find((tab) => tab.id === state.active);
}

/** True when the active Sidecar tab needs live filesystem directory/file polling. */
export function showsSidecarFiles(state: FileTabs): boolean {
  const active = activeSidecarTab(state);
  return active?.kind === "explorer" || (active?.kind === "file" && !active.source);
}

export function fileTabLabel(
  tab: FileTab,
  entries: readonly FileTab[],
  projectFiles = true,
): string {
  switch (tab.kind) {
    case "explorer":
      return projectFiles ? "Files: Repo" : "Explorer";
    case "workspace":
      return "Files: Workspace";
    case "changes":
      return "Changes";
    case "recall":
      return "Memory Recall";
    case "subagents":
      return "Subagents";
    case "campaign-home":
      return "Campaign Home";
    case "terminal":
      return tab.ordinal === 1 ? "Terminal" : `Terminal ${tab.ordinal}`;
    case "application":
      return `Application: ${tab.preview.title}`;
    case "revision":
      return tab.title;
    case "file": {
      if (tab.source) return `${tab.path.split("/").at(-1)} (${tab.source.label})`;
      const name = tab.path.split("/").at(-1) ?? tab.path;
      return entries.some(
        (other) =>
          other.kind === "file" && other.id !== tab.id && other.path.split("/").at(-1) === name,
      )
        ? tab.path
        : name;
    }
    case "workspace-file": {
      const name = tab.path.split("/").at(-1) ?? tab.path;
      return entries.some(
        (other) =>
          other.kind === "workspace-file" &&
          other.id !== tab.id &&
          other.path.split("/").at(-1) === name,
      )
        ? tab.path
        : name;
    }
  }
}

/** How each open tab is listed in the Chat Sidecar tab strip. */
export function fileTabViews(
  entries: readonly FileTab[],
  projectFiles = true,
): {
  id: number;
  label: string;
  title: string;
  icon: IconName;
}[] {
  return entries.map((tab) => {
    const label = fileTabLabel(tab, entries, projectFiles);
    switch (tab.kind) {
      case "explorer":
        return { id: tab.id, label, title: "File Explorer", icon: "folder" };
      case "workspace":
        return { id: tab.id, label, title: "Workspace", icon: "workspace" };
      case "workspace-file":
        return { id: tab.id, label, title: `Workspace: ${tab.path}`, icon: "document" };
      case "changes":
        return { id: tab.id, label, title: "Changes", icon: "file--diff" };
      case "recall":
        return { id: tab.id, label, title: "Memory Recall", icon: "book" };
      case "subagents":
        return { id: tab.id, label, title: "Subagents", icon: "ai-agent" };
      case "campaign-home":
        return { id: tab.id, label, title: "Campaign Home", icon: "home" };
      case "terminal":
        return {
          id: tab.id,
          label,
          title: tab.label ? `${label} (${tab.label})` : label,
          icon: "terminal",
        };
      case "revision":
        return { id: tab.id, label, title: label, icon: "file--diff" };
      case "application":
        return { id: tab.id, label, title: label, icon: "document" };
      case "file":
        break;
    }
    return { id: tab.id, label, title: tab.path, icon: "document" };
  });
}

/** Accessible region name for `PanelShell` given the currently active Sidecar tab. */
export function sidecarPanelLabel(tabs: FileTabs): {
  name: string;
  emptyLabel: string;
  fileTitle?: string | undefined;
} {
  const active = activeSidecarTab(tabs);
  if (!active) return { name: "New Tab", emptyLabel: "New Tab" };
  switch (active.kind) {
    case "explorer":
      return { name: "Files", emptyLabel: "Files" };
    case "workspace":
      return { name: "Workspace", emptyLabel: "Workspace" };
    case "workspace-file": {
      const fileTitle = fileTabViews(tabs.entries).find((entry) => entry.id === active.id)?.title;
      return { name: "Workspace", emptyLabel: "Workspace", fileTitle };
    }
    case "changes":
      return { name: "Changes", emptyLabel: "Changes" };
    case "recall":
      return { name: "Memory Recall", emptyLabel: "Memory Recall" };
    case "subagents":
      return { name: "Subagents", emptyLabel: "Subagents" };
    case "campaign-home":
      return { name: "Campaign Home", emptyLabel: "Campaign Home" };
    case "terminal": {
      const label = fileTabLabel(active, tabs.entries);
      return { name: label, emptyLabel: label };
    }
    case "file":
    case "revision":
    case "application": {
      const fileTitle = fileTabViews(tabs.entries).find((entry) => entry.id === active.id)?.title;
      return { name: "Files", emptyLabel: "Files", fileTitle };
    }
  }
}
