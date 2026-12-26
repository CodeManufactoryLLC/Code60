import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { isSettingsSection, settingsIcons } from "./navigation.js";
import {
  SettingsSidebar,
  SettingsSidebarList,
  settingsEntryOf,
  settingsOpening,
} from "./settings-sidebar.js";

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

describe("the Settings view of the Primary Sidebar", () => {
  it.each([null, "/database.sqlite"])(
    "lists its sections, its pages and the pages System listed, in one list (%s)",
    (database) => {
      const html = renderToStaticMarkup(
        <SettingsSidebar database={database} shown={undefined} onOpen={() => {}} />,
      );
      expect(html).toContain('aria-label="Settings"');
      expect(html).toMatch(/<h2[^>]*>Settings<\/h2>/);
      expect([...html.matchAll(/aria-label="Open ([^"]+)"/g)].map((match) => match[1])).toEqual(
        labels,
      );
      expect(html.match(/class="navigation-list-row"/g)).toHaveLength(labels.length);
      // Each entry opens as a tab: a plain click previews, a double-click keeps, a modified or
      // middle click opens a new tab.
      expect(html.match(/data-page-tab-choice=""/g)).toHaveLength(labels.length);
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
      expect(html).not.toContain("aria-current");
    },
  );

  it("shows why an entry is disabled as visible text the entry is described by", () => {
    const html = renderToStaticMarkup(
      <SettingsSidebar database={null} shown={undefined} onOpen={() => {}} />,
    );
    for (const id of ["commands", "prompts"]) {
      const button = html.match(new RegExp(`<button[^>]*data-feature="${id}"[^>]*>`))?.[0] ?? "";
      expect(button).toContain(`aria-describedby="settings-sidebar-reason-${id}"`);
      expect(button).not.toContain("title=");
      expect(html).toMatch(
        new RegExp(
          `<p[^>]*id="settings-sidebar-reason-${id}"[^>]*>Connect to a database first</p>`,
        ),
      );
    }
    // An entry that can open has no reason.
    expect(html).not.toContain('aria-describedby="settings-sidebar-reason-about"');
    const connected = renderToStaticMarkup(
      <SettingsSidebar database="/database.sqlite" shown={undefined} onOpen={() => {}} />,
    );
    expect(connected).not.toContain("settings-sidebar-reason");
  });

  it("marks the entry whose page shows", () => {
    const html = renderToStaticMarkup(
      <SettingsSidebar database="/db" shown="appearance" onOpen={() => {}} />,
    );
    const current = [...html.matchAll(/<button[^>]*aria-current="page"[^>]*>/g)];
    expect(current).toHaveLength(1);
    expect(current[0]?.[0]).toContain('data-feature="appearance"');
  });

  it("opens each destination by its section or page target", () => {
    const onOpen = vi.fn();
    const view = SettingsSidebarList({ database: "/db", shown: undefined, onOpen });
    type Button = { props: { onClick(): void; "data-feature": string } };
    type Row = { props: { children: [Button, unknown] } };
    const [, list] = view.props.children as [unknown, { props: { children: Row[] } }];
    const rows = list.props.children;
    for (const row of rows) row.props.children[0].props.onClick();
    expect(onOpen).toHaveBeenCalledTimes(rows.length);
    expect(onOpen).toHaveBeenCalledWith({ kind: "settings", id: "appearance" });
    expect(onOpen).toHaveBeenCalledWith({ kind: "page", id: "github" });
  });

  it("renders again only when what it shows changes", () => {
    expect((SettingsSidebar as unknown as { $$typeof: symbol }).$$typeof).toBe(
      Symbol.for("react.memo"),
    );
  });
});

describe("the Settings entry a tab stands for", () => {
  it.each([
    ["settings", "appearance", "appearance"],
    ["settings", null, undefined],
    ["github", null, "github"],
    ["providers", "appearance", "providers"],
    // A table the Data Viewer lists stands for the Data Viewer.
    ["sessions", null, "tables"],
    // Retired ids resolve to the page that took them over.
    ["system", null, undefined],
    ["chat", null, undefined],
    ["projects", null, undefined],
    ["search", null, undefined],
  ] as const)("%s (%s) is %s", (active, section, entry) => {
    expect(settingsEntryOf(active, section)).toBe(entry);
  });
});

describe("what a shown tab asks of the Settings view", () => {
  it.each([
    ["settings", null, "settings"],
    ["system", null, "settings"],
    ["settings", "text", "text"],
    ["usage", null, "usage"],
    ["chat", null, undefined],
  ] as const)("%s (%s) asks for %s", (active, section, opening) => {
    expect(settingsOpening(active, section)).toBe(opening);
  });
});
