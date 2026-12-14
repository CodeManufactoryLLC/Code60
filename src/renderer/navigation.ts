import {
  type Group,
  type ParentPageId,
  type PluginId,
  pages,
  parentPageIds,
  type PageDefinition as SharedPageDefinition,
  SWITCHABLE_PLUGINS,
  settingsSections,
} from "../bridge/index.js";
import { pageCommandId } from "./command-registry.js";
import type { IconName } from "./icons.js";
import type { NavigationIconName } from "./navigation-icons.js";
import type { Command } from "./overlays.js";
import { pageIcon, primaryRows } from "./page-icons.js";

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
 * Pages shown as a tab of another page. Their ids stay valid, because alerts, commands and saved
 * destinations name them: opening one opens its page on that tab.
 */
const pageTabs = {
  workflows: { page: "factory", tab: "templates" },
  automations: { page: "factory", tab: "schedules" },
} as const;
type TabPageId = keyof typeof pageTabs;
type PageTab = (typeof pageTabs)[TabPageId]["tab"];

/** The tab a tab page shows on its page, or undefined for any other page. */
export function tabOfPage(id: PageId | undefined): PageTab | undefined {
  return id !== undefined && Object.hasOwn(pageTabs, id)
    ? pageTabs[id as TabPageId].tab
    : undefined;
}

/** The tab page a page's tab stands for, or undefined when the tab is the page's own. */
export function pageOfTab(page: PageId, tab: string): PageId | undefined {
  return (Object.keys(pageTabs) as TabPageId[]).find(
    (id) => pageTabs[id].page === page && pageTabs[id].tab === tab,
  );
}
/**
 * Pages another page took over. Their ids still open, on the page that took them over, which
 * reads the asked id from `PageTabs.requested`: Files opens Chats with the File Explorer, and
 * Custom Assistants opens Chats on its assistants.
 */
const retiredPages = { files: "chat", "custom-agents": "chat" } as const;
type RetiredPageId = keyof typeof retiredPages;
const isRetired = (id: PageId): id is RetiredPageId => Object.hasOwn(retiredPages, id);
export type RenderedPageId = Exclude<PageId, RetiredPageId | TabPageId>;
export const pageDefinitions = Object.fromEntries(pages.map((page) => [page.id, page])) as Record<
  PageId,
  PageDefinition
>;
export const renderedPages = pages.filter(
  (page) => !isRetired(page.id) && !Object.hasOwn(pageTabs, page.id),
) as readonly (PageDefinition & { id: RenderedPageId })[];
export type SettingsSectionId = (typeof settingsSections)[number]["id"];
export const settingsSectionIds = settingsSections.map((section) => section.id);
export const settingsLabels = Object.fromEntries(
  settingsSections.map((section) => [section.id, section.label]),
) as Record<SettingsSectionId, string>;
export const settingsIcons = Object.fromEntries(
  settingsSections.map((section) => [section.id, section.icon]),
) as Record<SettingsSectionId, NavigationIconName>;
/** Stable section IDs remain adapters; parent metadata owns their visible location. */
export const settingsParents = Object.fromEntries(
  settingsSections.map((section) => [section.id, section.parent]),
) as Record<SettingsSectionId, "apps" | "settings">;
export const groups = {
  tables: { label: pageDefinitions.tables.label, icon: "app-database" },
  advanced: { label: pageDefinitions.advanced.label, icon: "app-analyze" },
  experiments: { label: pageDefinitions.experiments.label, icon: "app-chemical" },
} as const;
export function isSettingsSection(id: string): id is SettingsSectionId {
  return settingsSectionIds.some((section) => section === id);
}
export function pagesInGroup(group: Group): PageId[] {
  return [...pages]
    .filter((page) => page.group === group)
    .sort((a, b) => a.order - b.order)
    .map((page) => page.id);
}
export function pageGroup(id: PageId | SettingsSectionId) {
  if (isSettingsSection(id)) return settingsParents[id];
  if (id === "tables") return "apps";
  if (id === "advanced" || id === "experiments") return "advanced";
  const group = pageDefinitions[id].group;
  return group === "experiments" ? "advanced" : group;
}
let switchedOff: ReadonlySet<PageId> = new Set();
/**
 * Records which plugins are on, from each snapshot (Settings → Plugins). Pages of switched-off
 * plugins leave the sidebar, Home and Commands until they are switched on again; the pages of
 * Projects, Specs and Factory never leave, since those plugins cannot be switched off.
 */
export function showPlugins(states: Partial<Record<PluginId, boolean>> | undefined): void {
  switchedOff = new Set(
    SWITCHABLE_PLUGINS.filter((plugin) => states?.[plugin.id] === false).map(
      (plugin) => plugin.page.id,
    ),
  );
}
/** True for the page of a switched-off plugin. */
export function pageHidden(id: PageId): boolean {
  return switchedOff.has(id);
}
export function pageAvailable(id: PageId, database: string | null) {
  return !pageHidden(id) && (!pageDefinitions[id].database || database !== null);
}
/** Where Code60 starts: the Factory line once a database can show it, Home before that. */
export function startPage(database: string | null): "factory" | "home" {
  return database !== null && pageAvailable("factory", database) ? "factory" : "home";
}
/**
 * The page an id opens. Home has no sidebar row, but saved destinations and alerts may still name
 * it: it opens the Factory once a database is connected, and stays Home before that, since the
 * Factory's Line needs a database. Other ids open themselves.
 */
export function openedPage(id: PageId, database: string | null): PageId {
  return id === "home" ? startPage(database) : id;
}
export function resolvePage(id: PageId): RenderedPageId {
  if (isRetired(id)) return retiredPages[id];
  return Object.hasOwn(pageTabs, id) ? pageTabs[id as TabPageId].page : (id as RenderedPageId);
}
export function pageCommands(
  active: PageId,
  database: string | null,
  navigate: (id: PageId) => void,
): Command[] {
  // Primary pages and their child rows first in the sidebar's conceptual order, then the rest
  // alphabetically (UX-1.2.4).
  const primary: readonly string[] = primaryRows;
  const rank = (id: PageId) => {
    const index = primary.indexOf(id);
    return index < 0 ? primary.length : index;
  };
  const label = (id: PageId) => pageDefinitions[id].paletteLabel ?? pageDefinitions[id].label;
  return pages
    .filter(({ id }) => !pageDefinitions[id].internal && !pageHidden(id))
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
