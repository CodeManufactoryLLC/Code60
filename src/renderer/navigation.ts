import {
  type ParentPageId,
  pages,
  parentPageIds,
  type PageDefinition as SharedPageDefinition,
  settingsSections,
} from "../bridge/index.js";
import { pageCommandId } from "./command-registry.js";
import type { IconName } from "./icons.js";
import type { NavigationIconName } from "./navigation-icons.js";
import type { Command } from "./overlays.js";
import { pageIcon, primaryItems } from "./page-icons.js";

export { type ParentPageId, pages, parentPageIds };

// Shared descriptors store icon names as strings; keep renderer icon names compile-time checked.
type PageDefinition = Omit<SharedPageDefinition, "icon" | "commandIcon"> & {
  icon?: NavigationIconName;
  commandIcon?: IconName;
};
void (pages satisfies readonly PageDefinition[]);
void (settingsSections satisfies readonly { icon: NavigationIconName }[]);
export type PageId = (typeof pages)[number]["id"];
/**
 * Pages another page took over. Their ids still open, on the page that took them over, which
 * reads the asked id from `PageTabs.requested`: Files opens Chats with the File Explorer, and
 * Custom Assistants and the Assistants page open Chats on its assistants. The Apps, Advanced,
 * Experiments and Contributor Tools pages listed destinations the Settings page lists now, so
 * they open Settings on that list. Scheduled Jobs opens Schedules, where every timed thing is
 * listed. Clone Code60 was removed, so its id opens Settings, where it was listed. Saved run configurations were
 * removed, so their table's id opens the Data Viewer it was listed in. The Memory Tester was
 * removed, so its id opens the Memories table, where application Memory keeps what it saved.
 * Retrieval Tests were removed, so their id opens Search, which searches the same saved
 * conversations.
 * The Decision Model was removed, so its id opens Settings, where it was listed.
 * The OpenSpec plugin was removed, so its id opens Chats.
 * The System page listed pages the Settings page lists now, so its id opens Settings on that list.
 */
const retiredPages = {
  files: "chat",
  "custom-agents": "chat",
  assistants: "chat",
  apps: "settings",
  advanced: "settings",
  experiments: "settings",
  "contributor-tools": "settings",
  automations: "schedules",
  "clone-code60": "settings",
  configurations: "tables",
  "episodic-memory": "memories",
  rag: "search",
  "decision-model": "settings",
  openspec: "chat",
  system: "settings",
} as const;
type RetiredPageId = keyof typeof retiredPages;
const isRetired = (id: PageId): id is RetiredPageId => Object.hasOwn(retiredPages, id);
export type RenderedPageId = Exclude<PageId, RetiredPageId>;
/**
 * Pages that are Primary Sidebar views now: their ids, and the retired ids that open them, show
 * the view and never fill the Main Tab Area. Search lists its results in the sidebar, as places to
 * go, and opens each in a tab.
 */
const sidebarPages = { search: "search" } as const;
export type SidebarPageView = (typeof sidebarPages)[keyof typeof sidebarPages];
/** The Primary Sidebar view a page id shows, or undefined for a page that fills a tab. */
export function sidebarViewOfPage(id: PageId): SidebarPageView | undefined {
  const page = resolvePage(id);
  return Object.hasOwn(sidebarPages, page)
    ? sidebarPages[page as keyof typeof sidebarPages]
    : undefined;
}
export const pageDefinitions = Object.fromEntries(pages.map((page) => [page.id, page])) as Record<
  PageId,
  PageDefinition
>;
export const renderedPages = pages.filter(
  (page) => !isRetired(page.id),
) as readonly (PageDefinition & { id: RenderedPageId })[];
/** The pages the Main Tab Area shows: every rendered page that is not a Primary Sidebar view. */
export const mainAreaPages = renderedPages.filter(
  (page) => !sidebarViewOfPage(page.id),
) as readonly (PageDefinition & { id: Exclude<RenderedPageId, keyof typeof sidebarPages> })[];
export type SettingsSectionId = (typeof settingsSections)[number]["id"];
export const settingsSectionIds = settingsSections.map((section) => section.id);
export const settingsLabels = Object.fromEntries(
  settingsSections.map((section) => [section.id, section.label]),
) as Record<SettingsSectionId, string>;
export const settingsIcons = Object.fromEntries(
  settingsSections.map((section) => [section.id, section.icon]),
) as Record<SettingsSectionId, NavigationIconName>;
export function isSettingsSection(id: string): id is SettingsSectionId {
  return settingsSectionIds.some((section) => section === id);
}
export function pageAvailable(id: PageId, database: string | null) {
  return !pageDefinitions[id].database || database !== null;
}
/** Where Code60 starts: Chats once a database is connected, Home before that. */
export function startPage(database: string | null): "chat" | "home" {
  return database === null ? "home" : "chat";
}
/**
 * The page an id opens. Home has no sidebar row, but saved destinations and alerts may still name
 * it: it opens Chats once a database is connected. Other ids open themselves.
 */
export function openedPage(id: PageId, database: string | null): PageId {
  return id === "home" ? startPage(database) : id;
}
export function resolvePage(id: PageId): RenderedPageId {
  return isRetired(id) ? retiredPages[id] : (id as RenderedPageId);
}
export function pageCommands(
  active: PageId,
  database: string | null,
  navigate: (id: PageId) => void,
): Command[] {
  // Primary pages first in their conceptual order, then the rest alphabetically (UX-1.2.4).
  const primary: readonly string[] = primaryItems;
  const rank = (id: PageId) => {
    const index = primary.indexOf(id);
    return index < 0 ? primary.length : index;
  };
  const label = (id: PageId) => pageDefinitions[id].paletteLabel ?? pageDefinitions[id].label;
  return pages
    .filter(({ id }) => !pageDefinitions[id].internal)
    .map(({ id }) => id)
    .sort((a, b) => rank(a) - rank(b) || label(a).localeCompare(label(b)))
    .map((id): Command => {
      const page = pageDefinitions[id];
      const disabled = !pageAvailable(id, database);
      return {
        id: pageCommandId(id),
        label: label(id),
        group: "Pages",
        icon: page.commandIcon ?? pageIcon(id),
        checked: active === id,
        disabled,
        ...(disabled ? { reason: "Connect to a database first" } : {}),
        run: () => {
          if (!disabled) navigate(id);
        },
      };
    });
}
