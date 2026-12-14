import type { IconName } from "./icons.js";
import type { PageId, SettingsSectionId } from "./navigation.js";

// Conceptual order (UX-1.2.3): the Inbox of what waits on the user, the Factory that runs the
// work, the projects it runs on, then the conversational and lookup destinations, and last System,
// the page that lists what shows and maintains Code60 itself. Home leaves the sidebar: its id still
// opens, and opens the Factory once a database is connected (`openedPage`).
export const primaryItems = ["inbox", "factory", "projects", "chat", "search", "system"] as const;

type PrimaryItem = (typeof primaryItems)[number];

/** Rows indented under a primary row. Assistants stays under Chats until phase 6 retires it. */
export const childRows = {
  chat: ["custom-agents"],
} as const satisfies Partial<Record<PrimaryItem, readonly PageId[]>>;
export type ChildItem = (typeof childRows)[keyof typeof childRows][number];

/** The child rows under a primary row. */
export function childrenOf(item: PrimaryItem): readonly ChildItem[] {
  return Object.hasOwn(childRows, item) ? childRows[item as keyof typeof childRows] : [];
}

/** The primary rows with their child rows, in sidebar order. */
export const primaryRows: readonly (PrimaryItem | ChildItem)[] = primaryItems.flatMap((item) => [
  item,
  ...childrenOf(item),
]);

/**
 * The destinations a hub page lists instead of the sidebar. System gathers the pages that show and
 * maintain Code60 itself, with Knowledge; the list is alphanumeric by visible label (UX-1.2.3).
 */
export const hubPages = {
  system: [
    "vector-search",
    "tables",
    "debugger",
    "health-check",
    "heartbeat",
    "memory",
    "openspec",
    "system-manager",
    "specs",
    "usage",
  ],
} as const satisfies Partial<Record<PrimaryItem, readonly (PageId | SettingsSectionId)[]>>;
type Hub = keyof typeof hubPages;

/** The hub whose page lists a destination, or undefined for one the sidebar reaches directly. */
export function hubOf(id: string): Hub | undefined {
  return (Object.keys(hubPages) as Hub[]).find((hub) =>
    (hubPages[hub] as readonly string[]).includes(id),
  );
}

// Settings gathers configuration with Integrations, Prompts, Contributor Tools and Experiments.
// Carbon's side navigation nests one level, so it is a flat list, alphanumeric by visible label
// (UX-1.2.3).
export const sidebarGroups = {
  Settings: [
    "about",
    "appearance",
    "auto-approve",
    "polling-settings",
    "clone-code60",
    "commands",
    "container-preview",
    "decision-model",
    "github",
    "mcp-servers",
    "episodic-memory",
    "mission-control",
    "notifications",
    "plugins",
    "providers",
    "web-server",
    "rag",
    "rules",
    "prompts",
    "table-defaults",
    "text",
    "token-vision",
    "updates",
  ],
} as const satisfies Record<string, readonly (PageId | SettingsSectionId)[]>;

export type NavigationGroup = keyof typeof sidebarGroups;

/** The IBM Carbon icon left of each top-level row: the primary pages and the group headings. */
export const topLevelIcons = {
  inbox: "email",
  factory: "industry",
  projects: "folder",
  chat: "chat",
  search: "search",
  system: "chip",
  Settings: "settings",
} as const satisfies Record<(typeof primaryItems)[number] | NavigationGroup, IconName>;

// Pages the sidebar reaches through a hub rather than a row of their own.
const hubIcons: Partial<Record<PageId, IconName>> = {
  home: "home",
  "custom-agents": "ai-agent",
  workflows: "flow",
  automations: "flow",
  assistants: "ai-agent",
  apps: "grid",
  files: "folder",
  advanced: "development",
  "contributor-tools": "development",
  experiments: "chemistry",
  settings: "settings",
  sessions: "database",
  configurations: "database",
  memories: "database",
  messages: "database",
  events: "database",
  logs: "database",
  worktrees: "database",
  polling: "database",
};

/**
 * The Carbon icon that stands for a page everywhere outside the sidebar (Home rows, the command
 * palette): a primary page's own icon, otherwise the icon of the hub or sidebar group that holds it.
 */
export function pageIcon(id: PageId): IconName {
  if (id in topLevelIcons) return topLevelIcons[id as keyof typeof topLevelIcons];
  const hub = hubOf(id);
  if (hub) return topLevelIcons[hub];
  const group = (Object.keys(sidebarGroups) as NavigationGroup[]).find((name) =>
    (sidebarGroups[name] as readonly string[]).includes(id),
  );
  return group ? topLevelIcons[group] : (hubIcons[id] ?? "document");
}
