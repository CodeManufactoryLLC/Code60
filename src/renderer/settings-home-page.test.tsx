import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { isSettingsSection, settingsIcons } from "./navigation.js";
import { SettingsHomePage } from "./settings-home-page.js";

// Settings' own sections, its pages, and the pages the retired System page listed, in one
// alphanumeric list.
const labels = [
  "About",
  "Appearance",
  "Archive",
  "Auto-Approve",
  "Auto-Refresh",
  "Codebase Index",
  "Commands",
  "Container Preview",
  "Data Viewer",
  "Debugger",
  "GitHub",
  "Health Check",
  "Keyboard Shortcuts",
  "Maintenance",
  "MCP Servers",
  "Memory",
  "Mission Control",
  "Notifications",
  "Providers",
  "Remote Access (Beta)",
  "Rules",
  "Schedules",
  "Services",
  "System Prompts",
  "Table Defaults",
  "Text",
  "TokenVision",
  "Updates",
  "Usage",
];

describe("Settings home", () => {
  it.each([null, "/database.sqlite"])(
    "lists its sections, its pages and the pages System listed, in one list (%s)",
    (database) => {
      const html = renderToStaticMarkup(<SettingsHomePage database={database} onOpen={() => {}} />);
      expect(html).toContain('aria-labelledby="settings-home-title"');
      expect(html).not.toContain('data-icon="app-cogwheel"');
      expect([...html.matchAll(/aria-label="Open ([^"]+)"/g)].map((match) => match[1])).toEqual(
        labels,
      );
      expect(html.match(/class="navigation-list-row"/g)).toHaveLength(labels.length);
      expect(html).not.toContain("home-card-description");
      expect(html).not.toContain("task-index-label");
      // The former hubs are not listed: their pages are.
      for (const hub of ["advanced", "experiments", "contributor-tools", "system"])
        expect(html).not.toContain(`data-feature="${hub}"`);
      for (const id of Object.keys(settingsIcons).filter(isSettingsSection))
        expect(html).not.toContain(`data-icon="${settingsIcons[id]}"`);
      // Only the pages that need a database are disabled without one.
      const disabled = [...html.matchAll(/<button[^>]*data-feature="([^"]+)"[^>]*>/g)]
        .filter((match) => match[0].includes("disabled"))
        .map((match) => match[1]);
      expect(disabled).toEqual(database ? [] : ["commands", "prompts"]);
    },
  );
  it("opens each destination by its section or page id", () => {
    const onOpen = vi.fn();
    const home = SettingsHomePage({ database: "/db", onOpen });
    const cards = home.props.cards as { id: string; target: { kind: string } }[];
    for (const card of cards) home.props.onOpen(card);
    expect(onOpen.mock.calls.map(([id]) => id)).toEqual(cards.map(({ id }) => id));
    expect(cards.find(({ id }) => id === "appearance")?.target.kind).toBe("settings");
    expect(cards.find(({ id }) => id === "github")?.target.kind).toBe("page");
  });
});
