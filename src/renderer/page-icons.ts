import type { IconName } from "./icons.js";
import type { PageId, SettingsSectionId } from "./navigation.js";

// Conceptual order (UX-1.2.3): Home first, then the Inbox of what waits on the user, then the
// user's project work, then Search, then the conversational destinations.
export const primaryItems = [
  "home",
  "inbox",
  "projects",
  "search",
  "chat",
  "custom-agents",
] as const;

// Groups run from everyday work to administration, with contributor and experimental
// destinations last. Destinations inside a group are alphanumeric (UX-1.2.3).
export const sidebarGroups = {
  Automations: ["factory", "automations", "workflows"],
  Integrations: ["github", "mcp-servers", "providers"],
  Knowledge: ["vector-search", "memory", "openspec", "specs"],
  Prompts: ["commands", "prompts"],
  System: ["tables", "debugger", "health-check", "heartbeat", "system-manager", "usage"],
  Settings: [
    "about",
    "appearance",
    "auto-approve",
    "polling-settings",
    "notifications",
    "plugins",
    "rules",
    "table-defaults",
    "text",
    "updates",
  ],
  "Contributor Tools": ["clone-code60", "episodic-memory", "rag"],
  Experiments: [
    "container-preview",
    "decision-model",
    "mission-control",
    "web-server",
    "token-vision",
  ],
} as const satisfies Record<string, readonly (PageId | SettingsSectionId)[]>;

export type NavigationGroup = keyof typeof sidebarGroups;

/** The IBM Carbon icon left of each top-level row: the primary pages and the group headings. */
export const topLevelIcons = {
  home: "home",
  inbox: "email",
  projects: "folder",
  search: "search",
  chat: "chat",
  "custom-agents": "ai-agent",
  Automations: "flow",
  Integrations: "plug",
  Knowledge: "book",
  Prompts: "prompt-template",
  System: "chip",
  Settings: "settings",
  "Contributor Tools": "development",
  Experiments: "chemistry",
} as const satisfies Record<(typeof primaryItems)[number] | NavigationGroup, IconName>;

// Pages the sidebar reaches through a hub rather than a row of their own.
const hubIcons: Partial<Record<PageId, IconName>> = {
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
 * palette): a primary page's own icon, otherwise the icon of the sidebar group that holds it.
 */
export function pageIcon(id: PageId): IconName {
  if (id in topLevelIcons) return topLevelIcons[id as keyof typeof topLevelIcons];
  const group = (Object.keys(sidebarGroups) as NavigationGroup[]).find((name) =>
    (sidebarGroups[name] as readonly string[]).includes(id),
  );
  return group ? topLevelIcons[group] : (hubIcons[id] ?? "document");
}
