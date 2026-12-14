import { describe, expect, it, vi } from "vitest";
import { pageCommandId } from "./command-registry.js";
import {
  groups,
  pageAvailable,
  pageCommands,
  pageDefinitions,
  pageGroup,
  pageHidden,
  pageOfTab,
  pages,
  pagesInGroup,
  renderedPages,
  resolvePage,
  settingsIcons,
  settingsParents,
  settingsSectionIds,
  showPlugins,
  startPage,
  tabOfPage,
} from "./navigation.js";
import { staticChildren } from "./navigation-tree.js";

describe("navigation registry", () => {
  it("uses the supplied artwork for Memory, Providers and Experiments", () => {
    expect(settingsIcons.memory).toBe("app-bookshelf");
    expect(pageDefinitions.providers.icon).toBe("app-helmet");
    expect(groups.experiments.icon).toBe("app-chemical");
    expect(pageDefinitions["episodic-memory"].icon).toBe("brain");
    expect(pageDefinitions.rag.icon).toBe("flask");
  });
  it("uses the supplied artwork for Search, tables, Table defaults and Contributor Tools", () => {
    expect(pageDefinitions.search.icon).toBe("app-search");
    for (const id of pagesInGroup("tables")) expect(pageDefinitions[id].icon).toBe("app-table");
    expect(settingsIcons["table-defaults"]).toBe("app-table");
    expect(pageDefinitions["contributor-tools"].icon).toBe("app-under-construction");
  });
  it("alphabetizes Settings destinations, including the Advanced group", () => {
    expect(staticChildren("settings", "/db").map(({ target }) => target.id)).toEqual([
      "about",
      "advanced",
      "auto-approve",
      "keyboard-shortcuts",
      "notifications",
      "plugins",
      "rules",
      "table-defaults",
      "text",
    ]);
  });
  it("defines every static destination once and routes aliases to rendered pages", () => {
    expect(new Set(pages.map((page) => page.id)).size).toBe(pages.length);
    expect(renderedPages.map((page) => page.id)).toEqual(
      pages
        .filter((page) => !["files", "custom-agents", "workflows", "automations"].includes(page.id))
        .map((page) => page.id),
    );
    expect(resolvePage("files")).toBe("chat");
    // Custom Assistants are managed in the Chats history.
    expect(resolvePage("custom-agents")).toBe("chat");
    // Workflows and Scheduled Jobs are the Factory's Templates and Schedules tabs.
    expect(resolvePage("workflows")).toBe("factory");
    expect(resolvePage("automations")).toBe("factory");
    expect(resolvePage("specs")).toBe("specs");
    expect([tabOfPage("workflows"), tabOfPage("automations")]).toEqual(["templates", "schedules"]);
    expect([tabOfPage("factory"), tabOfPage(undefined)]).toEqual([undefined, undefined]);
    expect(pageOfTab("factory", "schedules")).toBe("automations");
    expect(pageOfTab("factory", "line")).toBeUndefined();
    for (const section of settingsSectionIds)
      expect(pageGroup(section)).toBe(settingsParents[section]);
    expect(pageGroup("episodic-memory")).toBe("advanced");
    expect(pageGroup("rag")).toBe("advanced");
    expect(pagesInGroup("experiments")).toEqual(["episodic-memory", "rag"]);
  });
  it("keeps tables alphabetical and primary navigation in its documented order", () => {
    const labels = pagesInGroup("tables").map((id) => pageDefinitions[id].label);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)));
    expect(pagesInGroup("apps")).toEqual([
      "automations",
      "commands",
      "prompts",
      "system-manager",
      "health-check",
      "heartbeat",
      "debugger",
      "workflows",
      "usage",
      "mcp-servers",
      "vector-search",
      "github",
      "openspec",
      "specs",
      "factory",
    ]);
    expect(pagesInGroup("primary")).toEqual([
      "home",
      "inbox",
      "assistants",
      "custom-agents",
      "providers",
      "apps",
      "search",
      "projects",
      "system",
    ]);
    expect(pageGroup("automations")).toBe("apps");
    expect(pageDefinitions.automations.label).toBe("Scheduled Jobs");
    expect(pageGroup("system-manager")).toBe("apps");
    expect(pageDefinitions["system-manager"].label).toBe("Services");
    expect(pageGroup("health-check")).toBe("apps");
    expect(pageDefinitions["health-check"].label).toBe("Health Check");
  });
  it("uses the same availability for palette and sidebar, including database-free Logs", () => {
    for (const database of [null, "/db"]) {
      const navigate = vi.fn();
      const commands = pageCommands("chat", database, navigate);
      expect(commands.find((command) => command.id === "page.automations")?.label).toBe(
        "Scheduled Jobs",
      );
      for (const command of commands) {
        const id = command.id.slice("page.".length) as keyof typeof pageDefinitions;
        expect(command.disabled).toBe(!pageAvailable(id, database));
        command.run();
        if (command.disabled) expect(navigate).not.toHaveBeenCalledWith(id);
        else expect(navigate).toHaveBeenCalledWith(id);
      }
    }
    // The wordmark opens the Factory line once a database can show it, Home before that.
    expect(startPage(null)).toBe("home");
    expect(startPage("/data/projects.sqlite")).toBe("factory");
    expect(pageAvailable("logs", null)).toBe(true);
    expect(pageAvailable("automations", null)).toBe(true);
    expect(pageAvailable("system-manager", null)).toBe(true);
    expect(pageAvailable("health-check", null)).toBe(true);
    expect(pageAvailable("heartbeat", null)).toBe(true);
    expect(pageAvailable("vector-search", null)).toBe(true);
    expect(pageAvailable("memories", null)).toBe(true);
    expect(pageAvailable("settings", null)).toBe(true);
    expect(pageAvailable("apps", null)).toBe(true);
    expect(pageAvailable("sessions", null)).toBe(false);
  });
  it("lists palette pages conceptually first, then alphabetically, each with its sidebar icon", () => {
    const commands = pageCommands("home", null, () => {});
    const labels = commands.map((command) => command.label);
    // Chat has its own commands, so Chats' row is not a page command here.
    expect(labels.slice(0, 6)).toEqual([
      "Inbox",
      "Factory",
      "Projects",
      "Search",
      "System",
      "Settings",
    ]);
    // Custom Assistants has no row, but its command still opens Chats at its assistants.
    expect(labels).toContain("Custom Assistants");
    const rest = labels.slice(6);
    expect(rest).toEqual([...rest].sort((a, b) => a.localeCompare(b)));
    const icon = (id: string) => commands.find((command) => command.id === pageCommandId(id))?.icon;
    expect(icon("home")).toBe("home");
    expect(icon("factory")).toBe("industry");
    expect(icon("workflows")).toBe("flow");
    expect(icon("mcp-servers")).toBe("settings");
    expect(icon("debugger")).toBe("chip");
    expect(icon("system")).toBe("chip");
    expect(icon("logs")).toBe("database");
    expect(icon("settings")).toBe("settings");
    expect(commands.filter((command) => command.icon === "document")).toEqual([]);
  });
});

describe("switched-off plugins", () => {
  it("hides a switched-off plugin's page from navigation and Commands until it is switched on", () => {
    const ids = () => pageCommands("chat", "/db", () => {}).map(({ id }) => id);
    try {
      showPlugins({ openspec: false });
      expect(pageHidden("openspec")).toBe(true);
      expect(pageAvailable("openspec", "/db")).toBe(false);
      expect(ids()).not.toContain("page.openspec");
      showPlugins({ openspec: true });
      expect(pageAvailable("openspec", "/db")).toBe(true);
      expect(ids()).toContain("page.openspec");
      // Projects, Specs and Factory are part of the core: a stale "off" never hides them.
      showPlugins({ tasks: false, specs: false, factory: false });
      for (const id of ["projects", "specs", "factory"] as const)
        expect(pageHidden(id)).toBe(false);
      showPlugins({ openspec: false });
      // A snapshot without switches (an older backend) shows every plugin again.
      showPlugins(undefined);
      expect(pageHidden("openspec")).toBe(false);
    } finally {
      showPlugins(undefined);
    }
  });
});
