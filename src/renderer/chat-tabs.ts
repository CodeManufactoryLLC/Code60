import {
  isSettingsSection,
  type PageId,
  type RenderedPageId,
  renderedPages,
  resolvePage,
  type SettingsSectionId,
} from "./navigation.js";
import type { PageTabs } from "./tabs.js";

/**
 * The tabs of the Main Tab Area, in one strip: the chats open in the window and the pages opened
 * beside them. Every opened chat or page stays open in its own tab until it is closed (no preview
 * tab to double-click to keep). Every tab can be closed, the last too. Tabs live in memory only.
 * Campaign documents and the New tab are listed after these, by others.
 */
interface MainTab {
  /** A chat's history id (a conversation's or a worker's), or a page's `pageTabKey`. */
  id: string;
  kind: "chat" | "page";
}

export interface MainTabs {
  entries: readonly MainTab[];
}

export const emptyMainTabs: MainTabs = { entries: [] };

export type MainTabAction =
  /**
   * A chat or page became the one shown. `kind` defaults to a chat.
   */
  | {
      type: "show";
      id: string;
      kind?: MainTab["kind"] | undefined;
      from?: string | undefined;
    }
  | { type: "close"; id: string }
  | { type: "move"; id: string; to: number }
  /**
   * Drops tabs whose chats no longer exist, except the shown one. Page tabs stay, except a
   * Projects tab that `projects` (every project page tab there can be) leaves out, as for a
   * forgotten project, or the bare Projects tab once projects exist. The page on show stays.
   */
  | {
      type: "prune";
      known: ReadonlySet<string>;
      shown?: string | undefined;
      projects?: ReadonlySet<string> | undefined;
      page?: string | undefined;
    };

export function updateMainTabs(state: MainTabs, action: MainTabAction): MainTabs {
  const { entries } = state;
  const index = "id" in action ? entries.findIndex((tab) => tab.id === action.id) : -1;
  switch (action.type) {
    case "show": {
      if (index !== -1) return state;
      const tab = { id: action.id, kind: action.kind ?? "chat" };
      const after = entries.findIndex((entry) => entry.id === action.from);
      const at = after === -1 ? entries.length : after + 1;
      return { entries: [...entries.slice(0, at), tab, ...entries.slice(at)] };
    }
    case "close":
      return index === -1 ? state : { entries: entries.filter((tab) => tab.id !== action.id) };
    case "move": {
      const to = Math.max(0, Math.min(entries.length - 1, action.to));
      if (index === -1 || to === index) return state;
      const next = entries.filter((tab) => tab.id !== action.id);
      next.splice(to, 0, entries[index] as MainTab);
      return { entries: next };
    }
    case "prune": {
      const { projects } = action;
      const keepsPage = (id: string) =>
        !projects ||
        id === action.page ||
        pageTabTarget(id)?.page !== "projects" ||
        projects.has(id);
      const next = entries.filter((tab) =>
        tab.kind === "page"
          ? keepsPage(tab.id)
          : tab.id === action.shown || action.known.has(tab.id),
      );
      return next.length === entries.length ? state : { entries: next };
    }
  }
}

/** The tab to show once `id` closes: the next one, else the one before it. */
export function tabAfterClose(state: MainTabs, id: string): string | undefined {
  const index = state.entries.findIndex((tab) => tab.id === id);
  if (index === -1) return undefined;
  return (state.entries[index + 1] ?? state.entries[index - 1])?.id;
}

const pagePrefix = "page:";
const renderedIds: ReadonlySet<string> = new Set(renderedPages.map((page) => page.id));

/**
 * The tab a page id opens: the page that took it over for a retired id (`resolvePage`), and, on
 * Settings, the section shown, so each Settings section can have a tab of its own. On Projects,
 * the project shown (its stored ID), so each project's page has a tab of its own.
 */
export function pageTabKey(
  id: PageId,
  section?: SettingsSectionId | null,
  project?: string | null,
): string {
  const page = resolvePage(id);
  if (page === "settings" && section) return `${pagePrefix}${page}:${section}`;
  if (page === "projects" && project) return `${pagePrefix}${page}:${project}`;
  return pagePrefix + page;
}

/** What a page tab shows: its page, the Settings section, and on Projects the project. */
export interface PageTabTarget {
  page: RenderedPageId;
  section: SettingsSectionId | null;
  /** The stored ID of the project a Projects tab shows. */
  project?: string;
}

/** The page, Settings section and project a page tab shows, or undefined for a chat's tab. */
export function pageTabTarget(key: string): PageTabTarget | undefined {
  if (!key.startsWith(pagePrefix)) return undefined;
  const rest = key.slice(pagePrefix.length);
  const split = rest.indexOf(":");
  const page = split === -1 ? rest : rest.slice(0, split);
  if (!renderedIds.has(page)) return undefined;
  const target = { page: page as RenderedPageId, section: null };
  if (split === -1) return target;
  // The rest is a project's stored ID, which may hold the separator itself.
  const detail = rest.slice(split + 1);
  if (page === "projects" && detail) return { ...target, project: detail };
  if (page === "settings" && isSettingsSection(detail)) return { ...target, section: detail };
  return undefined;
}

/** The page tab on show, or undefined while Chats fills the area or no tab is open. */
export function displayedPageTab(
  tabs: PageTabs,
  section: SettingsSectionId | null,
  project?: string | null,
): string | undefined {
  if (tabs.empty || tabs.active === "chat") return undefined;
  return pageTabKey(tabs.active, section, project);
}

/**
 * Whether an event is a middle-click on a page entry (marked `data-page-tab-choice`). Middle-click
 * does not fire `click` by itself, so `useMainTabs` activates the entry to open its tab.
 */
export function pageTabChoice(
  event: Pick<MouseEvent, "type" | "button" | "composedPath">,
): boolean {
  if (event.type !== "auxclick" || event.button !== 1) return false;
  return event
    .composedPath()
    .some(
      (node) =>
        typeof (node as Element).getAttribute === "function" &&
        (node as Element).getAttribute("data-page-tab-choice") !== null,
    );
}
