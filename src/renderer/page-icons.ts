import type { IconName } from "./icons.js";
import type { PageId, SettingsSectionId } from "./navigation.js";

// Conceptual order (UX-1.2.3): the projects, then the conversations, and last the System page,
// which lists what shows and maintains Code60 itself. Search and Settings open from their icons in
// the header, and the Inbox from View all in its Alerts. Home leaves the sidebar: its id still
// opens, and opens Chats once a database is connected (`openedPage`).
export const primaryItems = ["projects", "chat", "system"] as const;

type PrimaryItem = (typeof primaryItems)[number];

/**
 * The destinations a hub page lists instead of the sidebar, each alphanumeric by visible label
 * (UX-1.2.3). System gathers the pages that show and maintain Code60 itself, with Memory;
 * Settings gathers its own sections with the connections (GitHub, MCP Servers,
 * Providers), Commands, System Prompts, and the contributor and experimental pages.
 */
export const hubPages = {
  system: [
    "vector-search",
    "tables",
    "debugger",
    "health-check",
    "heartbeat",
    "memory",
    "schedules",
    "system-manager",
    "usage",
  ],
  settings: [
    "about",
    "appearance",
    "auto-approve",
    "polling-settings",
    "commands",
    "container-preview",
    "github",
    "keyboard-shortcuts",
    "mcp-servers",
    "mission-control",
    "notifications",
    "providers",
    "web-server",
    "rules",
    "prompts",
    "table-defaults",
    "text",
    "token-vision",
    "updates",
  ],
} as const satisfies Partial<Record<PageId, readonly (PageId | SettingsSectionId)[]>>;
type Hub = keyof typeof hubPages;

/** The hub whose page lists a destination, or undefined for one the sidebar reaches directly. */
export function hubOf(id: string): Hub | undefined {
  return (Object.keys(hubPages) as Hub[]).find((hub) =>
    (hubPages[hub] as readonly string[]).includes(id),
  );
}

/** The IBM Carbon icon of each top-level row and of the Settings page. */
export const topLevelIcons = {
  projects: "folder",
  chat: "chat",
  system: "chip",
  settings: "settings",
} as const satisfies Record<PrimaryItem | "settings", IconName>;

// Pages without a sidebar row of their own.
const hubIcons: Partial<Record<PageId, IconName>> = {
  home: "home",
  inbox: "email",
  search: "search",
  "custom-agents": "ai-agent",
  automations: "flow",
  files: "folder",
  sessions: "database",
  memories: "database",
  messages: "database",
  events: "database",
  logs: "database",
  worktrees: "database",
  polling: "database",
};

/**
 * The Carbon icon that stands for a page everywhere outside the sidebar (Home rows, the command
 * palette): a primary page's own icon, otherwise the icon of the hub that lists it.
 */
export function pageIcon(id: PageId): IconName {
  if (id in topLevelIcons) return topLevelIcons[id as keyof typeof topLevelIcons];
  const hub = hubOf(id);
  return hub ? topLevelIcons[hub] : (hubIcons[id] ?? "document");
}
