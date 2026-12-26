import { describe, expect, it } from "vitest";
import { pageCommandId } from "./command-registry.js";
import {
  isSettingsSection,
  openedPage,
  pageCommands,
  pages,
  renderedPages,
  resolvePage,
  sidebarViewOfPage,
  startPage,
} from "./navigation.js";
import { hubChildren, sidebarRowOf } from "./navigation-tree.js";
import { hubPages, primaryItems } from "./page-icons.js";
import { readResume, resumeFallback } from "./resume-destination.js";
import { besideSidebar, initialTabs, openedTabs, shownPage, updateTabs } from "./tabs.js";

const rendered = new Set<string>(renderedPages.map((page) => page.id));
const databases = [null, "/data/projects.sqlite"] as const;

// The redirect table: saved destinations, alerts and commands may name any page id, including
// those that lost their sidebar row, so every one must still open a rendered page.
describe("page redirects", () => {
  it.each(databases.flatMap((database) => pages.map((page) => [page.id, database] as const)))(
    "opens %s on a rendered page (database %s)",
    (id, database) => {
      const page = resolvePage(openedPage(id, database));
      expect(rendered.has(page)).toBe(true);
      const tabs = openedTabs(updateTabs(initialTabs, { type: "open", id }), database);
      expect(tabs.active).toBe(page);
      if (id !== "files") expect(shownPage(tabs)).toBe(openedPage(id, database));
    },
  );

  it("opens Home on Chats once a database is connected, and Home before that", () => {
    expect(openedPage("home", null)).toBe("home");
    expect(openedPage("home", "/db")).toBe("chat");
    expect(openedTabs({ ...initialTabs, active: "home" }, null).active).toBe("home");
    expect(openedTabs({ ...initialTabs, active: "home" }, "/db").active).toBe("chat");
    for (const id of ["inbox", "projects", "chat"] as const) expect(openedPage(id, "/db")).toBe(id);
  });

  it("opens Scheduled Jobs on Schedules, and Files on Chats", () => {
    expect(resolvePage("automations")).toBe("schedules");
    expect(resolvePage("files")).toBe("chat");
  });

  it("opens Settings for the removed Clone Code60 page", () => {
    expect(resolvePage("clone-code60")).toBe("settings");
  });

  it("opens the Data Viewer for the removed saved run configurations table", () => {
    expect(resolvePage("configurations")).toBe("tables");
  });

  it("opens the Memories table for the removed Memory Tester", () => {
    expect(resolvePage("episodic-memory")).toBe("memories");
  });

  it("opens Search for the removed Retrieval Tests", () => {
    expect(resolvePage("rag")).toBe("search");
  });

  // Search is a Primary Sidebar view: its id, and the retired ids that open it, show the view and
  // leave the Main Tab Area as it was. Every other page fills the area as before.
  it.each(["search", "rag"] as const)("opens %s in the Primary Sidebar's Search view", (id) => {
    expect(sidebarViewOfPage(id)).toBe("search");
    const before = updateTabs(initialTabs, { type: "open", id: "inbox" });
    const asked = updateTabs(before, { type: "open", id });
    expect(besideSidebar(asked, before)).toEqual({ tabs: before, view: "search" });
  });

  it("fills the Main Tab Area with every page that is not a Primary Sidebar view", () => {
    for (const { id } of pages.filter((page) => resolvePage(page.id) !== "search")) {
      expect(sidebarViewOfPage(id)).toBeUndefined();
      const asked = updateTabs(initialTabs, { type: "open", id });
      expect(besideSidebar(asked, initialTabs)).toEqual({ tabs: asked, view: undefined });
    }
  });

  it("opens Settings for the removed Decision Model", () => {
    expect(resolvePage("decision-model")).toBe("settings");
  });

  it("opens Chats for the removed OpenSpec plugin", () => {
    expect(resolvePage("openspec")).toBe("chat");
  });

  it("opens Custom Assistants on Chats, at its assistants, with no row of its own", () => {
    expect(resolvePage("custom-agents")).toBe("chat");
    expect(rendered.has("custom-agents")).toBe(false);
    for (const database of databases) {
      const tabs = openedTabs(
        updateTabs(initialTabs, { type: "open", id: "custom-agents" }),
        database,
      );
      expect(tabs.active).toBe("chat");
      // Chats reads the asked id to open its history at the assistants.
      expect(shownPage(tabs)).toBe("custom-agents");
    }
    const rows: string[] = [...primaryItems, ...Object.values(hubPages).flat()];
    expect(rows).not.toContain("custom-agents");
    // Choosing another chat leaves the assistants.
    const shown = updateTabs(initialTabs, { type: "open", id: "custom-agents" });
    expect(shownPage(updateTabs(shown, { type: "select", id: "chat" }))).toBe("chat");
  });

  const hubs = Object.keys(hubPages) as (keyof typeof hubPages)[];
  it.each(
    databases.flatMap((database) =>
      hubs.flatMap((hub) => hubPages[hub].map((id) => [hub, id, database] as const)),
    ),
  )(
    "opens %s's %s on its own page or Settings section with the hub's row selected (database %s)",
    (hub, id, database) => {
      expect(sidebarRowOf(id)).toBe(hub);
      expect(hubChildren(hub, database).map((node) => node.id)).toContain(id);
      // A settings section opens inside the Settings page, the others on their own page.
      if (isSettingsSection(id)) return;
      const tabs = openedTabs(updateTabs(initialTabs, { type: "open", id }), database);
      expect([tabs.active, shownPage(tabs)]).toEqual([id, id]);
    },
  );

  it("keeps the former Contributor Tools and Experiments hubs under the Settings row", () => {
    for (const id of ["advanced", "experiments", "contributor-tools", "settings"] as const)
      expect(sidebarRowOf(id)).toBe("settings");
  });

  // Phase 7 retired these pages: no view, row or command of their own is left, but alerts, saved
  // destinations, history and keymaps may still name them.
  it.each(
    databases.flatMap((database) =>
      (
        [
          ["apps", "settings"],
          ["advanced", "settings"],
          ["experiments", "settings"],
          ["contributor-tools", "settings"],
          ["assistants", "chat"],
        ] as const
      ).map(([id, page]) => [id, page, database] as const),
    ),
  )("opens the retired %s page on %s (database %s)", (id, page, database) => {
    expect(rendered.has(id)).toBe(false);
    expect(resolvePage(id)).toBe(page);
    const tabs = openedTabs(updateTabs(initialTabs, { type: "open", id }), database);
    expect(tabs.active).toBe(page);
    expect(tabs.open).not.toContain(id);
    // The page that took it over reads the asked id: Chats opens its assistants.
    expect(shownPage(tabs)).toBe(id);
    expect(sidebarRowOf(page)).toBe(page);
    const rows: string[] = [...primaryItems, ...Object.values(hubPages).flat()];
    expect(rows).not.toContain(id);
    expect(pageCommands("chat", database, () => {}).map((command) => command.id)).not.toContain(
      pageCommandId(id),
    );
    // Choosing another page leaves it.
    expect(shownPage(updateTabs(tabs, { type: "select", id: page }))).toBe(page);
  });

  it("gives every sidebar row and hub destination a page or settings section, each once", () => {
    const rows: string[] = [...primaryItems, ...Object.values(hubPages).flat()];
    expect(new Set(rows).size).toBe(rows.length);
    // Every destination of the former groups keeps a row.
    for (const id of [
      "github",
      "mcp-servers",
      "providers",
      "vector-search",
      "memory",
      "commands",
      "prompts",
      "tables",
      "debugger",
      "health-check",
      "heartbeat",
      "system-manager",
      "usage",
      "container-preview",
      "mission-control",
      "web-server",
      "token-vision",
      "keyboard-shortcuts",
    ])
      expect(rows).toContain(id);
  });
});

describe("pages that no longer exist", () => {
  it("have no view, row, tab or command, and a saved window on one opens the start page", () => {
    const known: string[] = pages.map((page) => page.id);
    const rows: string[] = [...primaryItems, ...Object.values(hubPages).flat()];
    for (const id of ["specs", "factory", "workflows"]) {
      expect(known).not.toContain(id);
      expect(rows).not.toContain(id);
      expect(initialTabs.open).not.toContain(id);
      const storage = { getItem: () => JSON.stringify({ page: id }) } as unknown as Storage;
      expect(readResume(storage, "/db")).toBeUndefined();
    }
    expect(resumeFallback("relay-1")).toEqual({ page: "chat", chat: "relay-1" });
    expect(startPage("/db")).toBe("chat");
  });
});

describe("resume fallback", () => {
  it("starts on Relay's chat, and nowhere before Relay is listed", () => {
    expect(resumeFallback("relay-1")).toEqual({ page: "chat", chat: "relay-1" });
    expect(resumeFallback(undefined)).toBeUndefined();
  });
});
