import type { IconName } from "./icons.js";
import type { PageId, SettingsSectionId } from "./navigation.js";

// Conceptual order (UX-1.2.3): the projects, then the conversations. There is no navigation
// column: Projects, Search and Settings open from their icons in the header, the chat history is
// the left sidebar, and the Inbox opens from View all in its Alerts. Home has no entry: its id
// still opens, and opens Chats once a database is connected (`openedPage`).
export const primaryItems = ["projects", "chat"] as const;

type PrimaryItem = (typeof primaryItems)[number];

/**
 * The destinations a hub page lists, each alphanumeric by visible label (UX-1.2.3). Settings is
 * the one hub: its own sections, the pages that show and maintain Code60 itself (they were on the
 * retired System page, which opens Settings now), the connections (GitHub, MCP Servers,
 * Providers), Commands, System Prompts, and the contributor and experimental pages.
 */
export const hubPages = {
  settings: [
    "about",
    "appearance",
    "archive",
    "auto-approve",
    "polling-settings",
    "vector-search",
    "commands",
    "container-preview",
    "tables",
    "debugger",
    "github",
    "health-check",
    "keyboard-shortcuts",
    "heartbeat",
    "mcp-servers",
    "memory",
    "mission-control",
    "notifications",
    "providers",
    "web-server",
    "rules",
    "schedules",
    "system-manager",
    "prompts",
    "table-defaults",
    "text",
    "token-vision",
    "updates",
    "usage",
  ],
} as const satisfies Partial<Record<PageId, readonly (PageId | SettingsSectionId)[]>>;
type Hub = keyof typeof hubPages;

/** The hub whose page lists a destination, or undefined for one the header reaches directly. */
export function hubOf(id: string): Hub | undefined {
  return (Object.keys(hubPages) as Hub[]).find((hub) =>
    (hubPages[hub] as readonly string[]).includes(id),
  );
}

/** The IBM Carbon icon of each top-level destination and of the Settings page. */
export const topLevelIcons = {
  projects: "folder",
  chat: "chat",
  settings: "settings",
} as const satisfies Record<PrimaryItem | "settings", IconName>;

// Pages without a header icon of their own.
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
 * The Carbon icon that stands for a page everywhere (Home rows, the command palette): a primary page's own icon, otherwise the icon of the hub that lists it.
 */
export function pageIcon(id: PageId): IconName {
  if (id in topLevelIcons) return topLevelIcons[id as keyof typeof topLevelIcons];
  const hub = hubOf(id);
  return hub ? topLevelIcons[hub] : (hubIcons[id] ?? "document");
}
