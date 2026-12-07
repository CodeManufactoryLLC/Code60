import type { PageId, SettingsSectionId } from "./navigation.js";
import { NavigationHomePage } from "./navigation-home-page.js";
import { staticChildren } from "./navigation-tree.js";

const tasks: Record<string, string> = {
  "mcp-servers": "Configure servers, credentials and connections",
  automations: "Schedule recurring jobs and investigate executions",
  workflows: "Define multi-step work and review runs",
  tables: "Inspect records and diagnostic logs",
  commands: "Create reusable chat commands",
  prompts: "Edit prompts and preview substitutions",
  memory: "Manage memory capture and retention",
  appearance: "Choose a color theme and focus settings",
  "system-manager": "Check service health and recover jobs",
  "health-check": "Inspect backend, providers, services and disk health",
  heartbeat: "Monitor autonomous health sweeps, stuck recovery and clean worktree hygiene",
  debugger: "See every open problem in one place, what Code60 fixed itself and what needs you",
  usage: "Monitor provider token burn rates and inspect heavy chats and workflows",
  "vector-search": "Inspect indexed repositories, storage size, and test hybrid code queries",
  "polling-settings": "Configure background polling",
  updates: "Check the installed version and update instructions",
};
export function AppsPage({
  database,
  onOpen,
}: {
  database: string | null;
  onOpen(id: PageId | SettingsSectionId): void;
}) {
  return (
    <NavigationHomePage
      page="apps"
      cards={staticChildren("apps", database).map((node) => ({ ...node, task: tasks[node.id] }))}
      onOpen={({ target }) => {
        if (target.kind === "page" || target.kind === "settings") onOpen(target.id);
      }}
    />
  );
}
