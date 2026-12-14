import { describe, expect, it } from "vitest";
import {
  isSettingsSection,
  openedPage,
  pageOfTab,
  pages,
  renderedPages,
  resolvePage,
  tabOfPage,
} from "./navigation.js";
import { hubChildren, sidebarRowOf } from "./navigation-tree.js";
import { childRows, hubPages, primaryItems, sidebarGroups } from "./page-icons.js";
import { resumeFallback } from "./resume-destination.js";
import { initialTabs, openedTabs, shownPage, updateTabs } from "./tabs.js";

const rendered = new Set<string>(renderedPages.map((page) => page.id));
const databases = [null, "/data/projects.sqlite"] as const;

// The redirect table: saved destinations, alerts and commands may name any page id, including
// those that lost their sidebar row, so every one must still open a rendered page.
describe("page redirects", () => {
  it.each(databases.flatMap((database) => pages.map((page) => [page.id, database] as const)))(
    "opens %s on a rendered page or a tab of one (database %s)",
    (id, database) => {
      const page = resolvePage(openedPage(id, database));
      expect(rendered.has(page)).toBe(true);
      const tabs = openedTabs(updateTabs(initialTabs, { type: "open", id }), database);
      expect(tabs.active).toBe(page);
      const tab = tabOfPage(id);
      if (tab) {
        expect(pageOfTab(page, tab)).toBe(id);
        expect(shownPage(tabs)).toBe(id);
      } else if (id !== "files") expect(shownPage(tabs)).toBe(openedPage(id, database));
    },
  );

  it("opens Home on the Factory once a database is connected, and Home before that", () => {
    expect(openedPage("home", null)).toBe("home");
    expect(openedPage("home", "/db")).toBe("factory");
    expect(openedTabs({ ...initialTabs, active: "home" }, null).active).toBe("home");
    expect(openedTabs({ ...initialTabs, active: "home" }, "/db").active).toBe("factory");
    // A Factory tab asked for while Home stands for the Factory still shows.
    expect(
      shownPage(openedTabs({ ...initialTabs, active: "home", requested: "workflows" }, "/db")),
    ).toBe("workflows");
    for (const id of ["inbox", "factory", "chat", "workflows"] as const)
      expect(openedPage(id, "/db")).toBe(id);
  });

  it("keeps Workflows, Scheduled Jobs and Files on the pages that show them", () => {
    expect(resolvePage("workflows")).toBe("factory");
    expect(tabOfPage("workflows")).toBe("templates");
    expect(resolvePage("automations")).toBe("factory");
    expect(tabOfPage("automations")).toBe("schedules");
    expect(resolvePage("files")).toBe("chat");
  });

  it.each(databases.flatMap((database) => hubPages.system.map((id) => [id, database] as const)))(
    "opens System's %s on its own page with the System row selected (database %s)",
    (id, database) => {
      expect(sidebarRowOf(id)).toBe("system");
      expect(hubChildren("system", database).map((node) => node.id)).toContain(id);
      if (isSettingsSection(id)) return;
      const tabs = openedTabs(updateTabs(initialTabs, { type: "open", id }), database);
      expect([tabs.active, shownPage(tabs)]).toEqual([id, id]);
    },
  );

  it("gives every sidebar row and System destination a page or settings section, each once", () => {
    const rows: string[] = [
      ...primaryItems,
      ...Object.values(childRows).flat(),
      ...Object.values(sidebarGroups).flat(),
      ...Object.values(hubPages).flat(),
    ];
    expect(new Set(rows).size).toBe(rows.length);
    // Every destination of the former groups keeps a row.
    for (const id of [
      "factory",
      "github",
      "mcp-servers",
      "providers",
      "vector-search",
      "memory",
      "openspec",
      "specs",
      "commands",
      "prompts",
      "tables",
      "debugger",
      "health-check",
      "heartbeat",
      "system-manager",
      "usage",
      "clone-code60",
      "episodic-memory",
      "rag",
      "container-preview",
      "decision-model",
      "mission-control",
      "web-server",
      "token-vision",
      "custom-agents",
    ])
      expect(rows).toContain(id);
  });
});

describe("resume fallback", () => {
  it("starts on the Factory once a database is connected, and on Relay before that", () => {
    expect(resumeFallback("/db", "relay-1")).toEqual({ page: "factory" });
    expect(resumeFallback("/db", undefined)).toEqual({ page: "factory" });
    expect(resumeFallback(null, "relay-1")).toEqual({ page: "chat", chat: "relay-1" });
    expect(resumeFallback(null, undefined)).toBeUndefined();
  });
});
