import type { DesktopRun, OpenProject, OrchestrationChat } from "../bridge/index.js";
import { conversationId, conversations } from "./chats.js";
import {
  isSettingsSection,
  type PageId,
  type ParentPageId,
  pageAvailable,
  pageDefinitions,
  pageHidden,
  pages,
  parentPageIds,
  type SettingsSectionId,
  settingsIcons,
  settingsLabels,
  settingsParents,
  settingsSectionIds,
} from "./navigation.js";
import type { NavigationIconName } from "./navigation-icons.js";
import { hubOf, hubPages } from "./page-icons.js";

export type NavigationTarget =
  | { kind: "custom-agent"; id: string }
  | { kind: "page"; id: PageId }
  | { kind: "settings"; id: SettingsSectionId }
  | { kind: "conversation"; id: string };

export interface NavigationNode {
  id: string;
  label: string;
  icon?: NavigationIconName | undefined;
  available: boolean;
  reason?: string;
  title?: string;
  target: NavigationTarget;
}

export function navigationParent(id: PageId): ParentPageId | undefined {
  const page = pageDefinitions[id];
  if (page.parent) return page.parent;
  switch (page.group) {
    case "apps":
    case "tables":
    case "advanced":
    case "experiments":
      return page.group;
    default:
      return undefined;
  }
}

/**
 * The sidebar row selected while a page or settings section shows: the hub page itself, the hub
 * that lists it, or the first such hub above it (a Data Viewer table selects System), else its own
 * row.
 */
export function sidebarRowOf(id: PageId | SettingsSectionId): string {
  if (isSettingsSection(id)) return hubOf(id) ?? id;
  for (let page: PageId | undefined = id; page; page = navigationParent(page)) {
    const hub = Object.hasOwn(hubPages, page) ? page : hubOf(page);
    if (hub) return hub;
  }
  return id;
}

export function staticChildren(parent: ParentPageId, database: string | null): NavigationNode[] {
  const nodes: NavigationNode[] = pages
    .filter(
      ({ id }) =>
        !pageDefinitions[id].internal && !pageHidden(id) && navigationParent(id) === parent,
    )
    .map(({ id }) => ({
      id,
      label: pageDefinitions[id].label,
      icon: pageDefinitions[id].icon,
      available: pageAvailable(id, database),
      ...(!pageAvailable(id, database) ? { reason: "Connect to a database first" } : {}),
      target: { kind: "page", id },
    }));
  for (const id of settingsSectionIds)
    if (settingsParents[id] === parent)
      nodes.push({
        id,
        label: settingsLabels[id],
        icon: settingsIcons[id],
        available: true,
        target: { kind: "settings", id },
      });
  return nodes.sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * The destinations a hub page lists (`hubPages`), alphanumeric by label (UX-1.2.3). A switched-off
 * plugin's page leaves the list, as it leaves the sidebar.
 */
export function hubChildren(hub: keyof typeof hubPages, database: string | null): NavigationNode[] {
  return hubPages[hub]
    .filter((id) => isSettingsSection(id) || !pageHidden(id))
    .map((id): NavigationNode => {
      if (isSettingsSection(id))
        return { id, label: settingsLabels[id], available: true, target: { kind: "settings", id } };
      const available = pageAvailable(id, database);
      return {
        id,
        label: pageDefinitions[id].label,
        available,
        ...(available ? {} : { reason: "Connect to a database first" }),
        target: { kind: "page", id },
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

export function projectConversations(
  project: OpenProject,
  chats: readonly OrchestrationChat[],
  runs: readonly DesktopRun[],
  selectedId?: string,
) {
  const workers = new Set(project.workerIds);
  return conversations(
    chats.filter((chat) => chat.projectId === project.id),
    runs.filter((run) => !run.relay && workers.has(run.record.id)),
    selectedId,
  );
}

export function conversationProject(
  id: string | undefined,
  projects: readonly OpenProject[],
  chats: readonly OrchestrationChat[],
  runs: readonly DesktopRun[],
): string | undefined {
  if (!id) return;
  const chat = chats.find((chat) => conversationId(chat) === id);
  if (chat?.kind === "relay" || runs.some((run) => run.record.id === id && run.relay)) return;
  return chat?.projectId ?? projects.find((project) => project.workerIds.includes(id))?.id;
}

export function isNavigationHome(id: PageId) {
  return (
    id === "home" ||
    id === "providers" ||
    Object.hasOwn(hubPages, id) ||
    parentPageIds.some((parent) => parent === id)
  );
}

export function sidebarPageElementId(id: PageId) {
  if (id === "advanced" || id === "experiments") return `${id}-toggle`;
  return `tab-${id}`;
}
