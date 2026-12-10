import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AppsPage } from "./apps-page.js";
import { pageAvailable, pageDefinitions, pagesInGroup } from "./navigation.js";

describe("Apps home", () => {
  it("lists destinations as named actions without decorative artwork", () => {
    const html = renderToStaticMarkup(<AppsPage database="/db" onOpen={() => {}} />);
    expect(html).toContain('aria-label="Open Scheduled Jobs"');
    expect(html).not.toContain('class="navigation-icon"');
  });
  it("opens the relocated preferences from their database-independent Apps cards", () => {
    const onOpen = vi.fn();
    const home = AppsPage({ database: null, onOpen });
    const labels = home.props.cards.map((card: { label: string }) => card.label);
    expect(labels).toEqual([
      "Appearance",
      "Auto-Refresh",
      "Codebase Index",
      "Commands",
      "Data Viewer",
      "Debugger",
      "Factory",
      "GitHub",
      "Health Check",
      "Maintenance",
      "MCP Servers",
      "Memory",
      "OpenSpec",
      "Scheduled Jobs",
      "Services",
      "Specs",
      "System Prompts",
      "Updates",
      "Usage",
      "Workflows",
    ]);
    for (const card of home.props.cards.filter((card: { id: string }) =>
      ["appearance", "memory", "polling-settings", "updates"].includes(card.id),
    )) {
      expect(card.available).toBe(true);
      home.props.onOpen(card);
    }
    expect(onOpen.mock.calls.map(([id]) => id)).toEqual([
      "appearance",
      "polling-settings",
      "memory",
      "updates",
    ]);
  });

  it.each([null, "/database.sqlite"])(
    "shows a labelled card for every nested app with database gating (%s)",
    (database) => {
      const html = renderToStaticMarkup(<AppsPage database={database} onOpen={() => {}} />);
      expect(html).toContain('id="apps-title" class="content-page-title"');
      expect(html).toContain('<span class="page-title-text">Apps</span>');
      expect(html.match(/class="navigation-list-row"/g)).toHaveLength(
        pagesInGroup("apps").length + 5,
      );
      for (const id of pagesInGroup("apps")) {
        const card = html.match(
          new RegExp(`<button[^>]*data-feature="${id}"[\\s\\S]*?</button>`),
        )?.[0];
        expect(card).toContain(`aria-label="Open ${pageDefinitions[id].label}"`);
        expect(card).not.toContain("home-card-description");
        expect(card).not.toContain(`data-icon="${pageDefinitions[id].icon}"`);
        expect(card?.includes('disabled=""')).toBe(!pageAvailable(id, database));
        expect(card?.includes('title="Connect to a database first"')).toBe(
          !pageAvailable(id, database),
        );
      }
      const studio = html.match(/<button[^>]*data-feature="automations"[\s\S]*?<\/button>/)?.[0];
      expect(studio).toContain('aria-label="Open Scheduled Jobs"');
      expect(studio).not.toContain('data-icon="app-robotic-arm"');
      expect(studio).not.toContain("disabled");
      expect(html.indexOf("Open Scheduled Jobs")).toBeLessThan(html.indexOf("Open System Prompts"));
      const viewer = html.match(/<button[^>]*data-feature="tables"[\s\S]*?<\/button>/)?.[0];
      expect(viewer).toContain('aria-label="Open Data Viewer"');
      expect(viewer).not.toContain('data-icon="app-database"');
      expect(viewer).not.toContain("disabled");
      expect(html.indexOf("Open Commands")).toBeLessThan(html.indexOf("Open Data Viewer"));
      expect(html.indexOf("Open Data Viewer")).toBeLessThan(html.indexOf("Open System Prompts"));
      const manager = html.match(
        /<button[^>]*data-feature="system-manager"[\s\S]*?<\/button>/,
      )?.[0];
      expect(manager).toContain('aria-label="Open Services"');
      expect(manager).not.toContain('data-icon="app-system-manager"');
      expect(manager).not.toContain("disabled");
      expect(html.indexOf("Open Services")).toBeLessThan(html.indexOf("Open System Prompts"));
      expect(html).not.toContain("Open Relay");
    },
  );
});
