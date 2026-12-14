import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyUserKeymap, PLUGINS, type UserKeymap } from "../bridge/index.js";
import { commandDefinitions } from "./command-registry.js";
import { buildKeymap, KeymapContext } from "./keymap.js";
import { showPlugins } from "./navigation.js";
import {
  BackendStatus,
  escapeClosesNavigation,
  HeaderSearchButton,
  PageTabBar,
} from "./page-tabs.js";
import { initialTabs, type SettingsSectionId } from "./tabs.js";

afterEach(() => vi.unstubAllGlobals());

/** The header under an explicit keymap, so the shortcut badge never depends on the host. */
function headerWithKeymap(platform: "mac" | "other", user: UserKeymap = emptyUserKeymap) {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  return renderToStaticMarkup(
    <KeymapContext.Provider value={buildKeymap(commandDefinitions, user, platform, false)}>
      <PageTabBar
        connected
        theme="system"
        onThemeChange={() => {}}
        tabs={initialTabs}
        settingsSection={null}
        database={null}
        onSelect={() => {}}
        onOpenChat={() => {}}
        onSettingsSectionSelect={() => {}}
        navigation={{ busy: false }}
      />
    </KeymapContext.Provider>,
  );
}

function navigation(
  database: string | null,
  _directory?: string,
  settingsSection: SettingsSectionId | null = "appearance",
  active = initialTabs.active,
  expanded = true,
  sidebarOpen = true,
  busy = false,
  history = { canGoBack: false, canGoForward: false },
  appVersion?: string,
) {
  vi.stubGlobal("localStorage", {
    getItem: (key: string) =>
      key === "code60.sidebarOpen" ? String(sidebarOpen) : String(expanded),
    setItem: () => {},
  });
  return renderToStaticMarkup(
    <PageTabBar
      appVersion={appVersion}
      theme="system"
      onThemeChange={() => {}}
      {...history}
      tabs={{ ...initialTabs, active }}
      settingsSection={settingsSection}
      database={database}
      onSelect={() => {}}
      onOpenChat={() => {}}
      onSettingsSectionSelect={() => {}}
      navigation={{ busy }}
    />,
  );
}

describe("database connection navigation", () => {
  it("shows Home, Inbox, Projects, Search, Chat and Assistants above the eight navigation groups in order", () => {
    const html = navigation(null);
    const [primary = "", ...groups] = html.split('id="nav-group-');
    const items = (markup: string) =>
      [...markup.matchAll(/data-sidebar-item="([^"]+)"/g)].map((match) => match[1]);
    expect(items(primary)).toEqual([
      "home",
      "inbox",
      "projects",
      "search",
      "chat",
      "custom-agents",
    ]);
    for (const id of ["home", "inbox", "projects", "search", "chat", "custom-agents"])
      expect(html).toContain(`id="tab-${id}"`);
    for (const retired of ["Chat", "Develop", "Customize", "Personalize", "Manage"])
      expect(html).not.toContain(`id="nav-group-${retired}"`);

    expect(groups.map((group) => group.split('"')[0])).toEqual([
      "Automations",
      "Integrations",
      "Knowledge",
      "Prompts",
      "System",
      "Settings",
      "Contributor-Tools",
      "Experiments",
    ]);
    expect(groups.map(items)).toEqual([
      ["factory", "automations", "workflows"],
      ["github", "mcp-servers", "providers"],
      ["vector-search", "memory", "openspec", "specs"],
      ["commands", "prompts"],
      ["tables", "debugger", "health-check", "heartbeat", "system-manager", "usage"],
      [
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
      ["clone-code60", "episodic-memory", "rag"],
      ["container-preview", "decision-model", "mission-control", "web-server", "token-vision"],
    ]);
    // Destinations inside a group are alphanumeric by their visible label (UX-1.2.3).
    for (const group of groups) {
      const labels = [...group.matchAll(/class="page-tab-label">([^<]+)</g)].map(
        (match) => match[1] ?? "",
      );
      expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)));
    }
    for (const label of [
      "Home",
      "Search",
      "Chat",
      "Assistants",
      "Workflows",
      "Codebase Index",
      "Memory",
      "System Prompts",
      "Data Viewer",
      "Maintenance",
      "Services",
      "Auto-Refresh",
      "Table Defaults",
      "Updates",
      "Clone Code60",
      "Memory Tester",
      "Retrieval Tests",
      "Mission Control",
      "Remote Access (Beta)",
      "TokenVision",
    ])
      expect(html).toContain(`>${label}<`);
    for (const retired of ["Custom Assistants", "Vector Search", "Heartbeat", "Polling"])
      expect(html).not.toContain(`>${retired}<`);
    // Every destination has exactly one sidebar row.
    expect(html.match(/aria-controls="panel-mcp-servers"/g)).toHaveLength(1);
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("lists every plugin's page and drops it while the plugin is switched off", () => {
    const rows = (html: string) =>
      [...html.matchAll(/data-sidebar-item="([^"]+)"/g)].map((match) => match[1]);
    const pluginPages = PLUGINS.map((plugin) => plugin.page.id);
    expect(rows(navigation("/db"))).toEqual(expect.arrayContaining(pluginPages));
    try {
      showPlugins(Object.fromEntries(PLUGINS.map((plugin) => [plugin.id, false])));
      const html = navigation("/db");
      for (const page of pluginPages) {
        expect(rows(html)).not.toContain(page);
        expect(html).not.toContain(`aria-controls="panel-${page}"`);
      }
      expect(rows(html)).toContain("plugins");
    } finally {
      showPlugins(undefined);
    }
  });
  it.each([true, false])(
    "marks the sidebar busy only while navigation is in flight (%s)",
    (busy) => {
      const html = navigation(null, undefined, null, "home", true, true, busy);
      const sidebar = html.match(/<nav[^>]*id="navigation-sidebar"[^>]*>/)?.[0];
      expect(sidebar?.includes('aria-busy="true"')).toBe(busy);
    },
  );
  it("keeps responsive navigation, Commands and Workspace in the header, without auto-approve", () => {
    const html = navigation(null);
    expect(html).toContain('aria-label="Open product navigation"');
    expect(html).toContain('aria-controls="navigation-sidebar"');
    expect(html.split("</header>")[0]).not.toContain("auto-approve");
    expect(html).not.toContain("token-vision-toggle");
    const utilities = html.match(/<div class="product-utilities">.*?<\/div>/s)?.[0] ?? "";
    // Icon-only actions, in order: Commands, then Workspace, each named and announcing a dialog.
    const commands = utilities.match(/<button[^>]*aria-label="Commands"[^>]*>/)?.[0];
    const workspace = utilities.match(/<button[^>]*aria-label="Workspace"[^>]*>/)?.[0];
    expect(utilities.indexOf('aria-label="Commands"')).toBeLessThan(
      utilities.indexOf('aria-label="Workspace"'),
    );
    for (const button of [commands, workspace]) {
      expect(button).toContain("header-icon-action");
      expect(button).toContain('aria-haspopup="dialog"');
    }
    expect(workspace).toContain('data-tooltip="Workspace"');
    expect(utilities).not.toMatch(/>(Commands|Workspace)</);
    expect(utilities).not.toContain("<kbd");
  });
  it("puts an icon-only Search action first in the header utilities", () => {
    const utilities = (database: string | null, active = initialTabs.active) =>
      navigation(database, undefined, "appearance", active).match(
        /<div class="product-utilities">.*?<\/div>/s,
      )?.[0] ?? "";
    const ready = utilities("default");
    const first = ready.match(/<button[^>]*>/)?.[0];
    expect(first).toContain('aria-label="Search"');
    expect(first).toContain('data-tooltip="Search"');
    expect(first).toContain("header-icon-action");
    expect(first).not.toContain("aria-disabled");
    expect(first).not.toContain("aria-current");
    expect(ready.indexOf('aria-label="Search"')).toBeLessThan(
      ready.indexOf('aria-label="Commands"'),
    );
    expect(utilities("default", "search").match(/<button[^>]*>/)?.[0]).toContain(
      'aria-current="page"',
    );
    // Without a database the Search page is unavailable; the tooltip says why.
    const offline = utilities(null).match(/<button[^>]*>/)?.[0];
    expect(offline).toContain('aria-disabled="true"');
    expect(offline).toContain('data-tooltip="Search (Connect to a database first)"');
  });
  it("opens Search from the header only while the page is available", () => {
    for (const available of [true, false]) {
      const closeNavigation = vi.fn();
      const onSelect = vi.fn();
      const button = HeaderSearchButton({
        available,
        current: false,
        closeNavigation,
        onSelect,
      }) as { props: { onClick(): void } };
      button.props.onClick();
      expect(closeNavigation).toHaveBeenCalledTimes(available ? 1 : 0);
      expect(onSelect.mock.calls).toEqual(available ? [["search"]] : []);
    }
  });
  it("uses the hamburger overlay navigation at every width, starting closed", () => {
    const html = navigation(null);
    const button = html.match(/<button[^>]*aria-label="Open product navigation"[^>]*>/)?.[0];
    expect(button).toContain('aria-expanded="false"');
    expect(button).not.toContain("cds--header__menu-toggle__hidden");
    const sidebar = html.match(/<nav[^>]*id="navigation-sidebar"[^>]*>/)?.[0];
    expect(sidebar).toContain("cds--side-nav--hidden");
    expect(sidebar).not.toContain("cds--side-nav--expanded");
  });
  it("closes the navigation on an unhandled Escape, leaving blur and opening to their own handlers", () => {
    const escapeKey = (defaultPrevented: boolean) => ({ type: "keydown", defaultPrevented });
    expect(escapeClosesNavigation(escapeKey(false), false)).toBe(true);
    expect(escapeClosesNavigation(escapeKey(true), false)).toBe(false);
    expect(escapeClosesNavigation(escapeKey(false), true)).toBe(false);
    expect(escapeClosesNavigation(escapeKey(false), undefined)).toBe(false);
    expect(escapeClosesNavigation({ type: "blur", defaultPrevented: false }, false)).toBe(false);
    expect(escapeClosesNavigation(false, false)).toBe(false);
    expect(escapeClosesNavigation(null, false)).toBe(false);
  });
  it("shows the backend connection as a quiet dot, and a glyph only while reconnecting", () => {
    for (const [connected, label] of [
      [true, "Backend connected"],
      [false, "Reconnecting to backend…"],
    ] as const) {
      const html = renderToStaticMarkup(<BackendStatus connected={connected} />);
      expect(html).toContain('role="status"');
      expect(html).toContain(`data-connected="${connected}"`);
      expect(html).toContain(`data-tooltip="${label}"`);
      expect(html).toContain(`<span class="sr-only">${label}</span>`);
      expect(html.includes("<svg")).toBe(!connected);
      expect(html.includes('class="backend-status-dot"')).toBe(connected);
    }
    const header = headerWithKeymap("other");
    expect(header).toMatch(
      /class="product-header-center"><span role="status" class="backend-status"/,
    );
    expect(header.split("</header>")[0]).not.toContain("auto-approve");
    // The brand carries the wordmark badge; Commands is icon-only with its shortcut in the tooltip.
    expect(header).toMatch(/>Code<b class="wordmark-badge">60<\/b><\/span><\/a>/);
    expect(header).toContain('data-tooltip="Commands (Ctrl+K)"');
    expect(header).not.toContain("commands-label");
    expect(header).not.toContain("<kbd");
  });
  it("shows the Commands shortcut from the user's keymap in its tooltip, and just the name once cleared", () => {
    const mac = headerWithKeymap("mac");
    expect(mac).toContain('data-tooltip="Commands (⌘K)"');
    expect(mac).toContain('aria-keyshortcuts="Meta+K"');
    const rebound = headerWithKeymap("mac", {
      version: 1,
      bindings: [{ command: "palette.open", keys: ["Mod+P"] }],
    });
    expect(rebound).toContain('data-tooltip="Commands (⌘P)"');
    const cleared = headerWithKeymap("mac", {
      version: 1,
      bindings: [{ command: "palette.open", keys: [] }],
    });
    expect(cleared).toContain('data-tooltip="Commands"');
    expect(cleared.match(/<button[^>]*aria-label="Commands"[^>]*>/)?.[0]).not.toContain(
      "aria-keyshortcuts",
    );
  });
  it("puts a Carbon icon left of each primary page and each group heading", () => {
    const html = navigation(null);
    // Six primary pages plus eight group headings.
    expect(html.match(/page-tab-icon/g)).toHaveLength(14);
    const [primary = ""] = html.split('id="nav-group-');
    expect(primary.match(/page-tab-icon/g)).toHaveLength(6);
  });
  it("renders the header Alerts bell with its unread count dot when alerts are supplied", () => {
    const html = renderToStaticMarkup(
      <PageTabBar
        theme="system"
        onThemeChange={() => {}}
        tabs={initialTabs}
        settingsSection={null}
        database={null}
        onSelect={() => {}}
        onOpenChat={() => {}}
        onSettingsSectionSelect={() => {}}
        navigation={{ busy: false }}
        alerts={{
          items: [],
          unreadCount: 4,
          onOpenAlert: () => {},
          onMarkRead: () => {},
          onMarkUnread: () => {},
          onMarkAllRead: () => {},
          onDismiss: () => {},
          onClearRead: () => {},
        }}
      />,
    );
    expect(html).toContain('aria-label="Alerts (4 unread)"');
    expect(html).toContain('class="alert-bell-badge"');
    expect(html).toContain(">4</span>");
  });
  it("leaves the separate database action to the application footer", () => {
    for (const database of [null, "/database.sqlite"]) {
      const html = navigation(database);
      expect(html).not.toContain('aria-label="Select or create database"');
      expect(html).not.toContain("sidebar-actions");
    }
  });

  it("keeps Chat enabled and disables database-dependent destinations without a database", () => {
    const html = navigation(null, "/old-project");
    expect(html).not.toContain("project-sidebar-open");
    expect(html).not.toContain('aria-label="Add Project"');
    expect(html).not.toContain("old-project");
    for (const id of ["search", "prompts", "commands", "episodic-memory", "rag"]) {
      expect(html.match(new RegExp(`<button[^>]*id="tab-${id}"[^>]*>`))?.[0]).toContain("disabled");
    }
    for (const id of [
      "home",
      "chat",
      "tables",
      "workflows",
      "vector-search",
      "settings-memory",
      "custom-agents",
      "mcp-servers",
      "settings-polling-settings",
      "settings-updates",
    ]) {
      const tab = html.match(new RegExp(`<button[^>]*id="tab-${id}"[^>]*>`))?.[0];
      expect(tab).toBeDefined();
      expect(tab).not.toContain("disabled");
    }
  });
  it("enables database-dependent workspace controls once connected", () => {
    for (const directory of [undefined, "/project"]) {
      const html = navigation("/database.sqlite", directory);
      expect(html).not.toContain("project-sidebar-open");
      expect(html).not.toContain("sidebar-header");
      expect(html).not.toContain("Connect to database");
      expect(html.match(/<button[^>]*id="tab-prompts"[^>]*>/)?.[0]).not.toContain("disabled");
    }
  });
  it.each([
    ["appearance", "Settings"],
    ["about", "Settings"],
    ["memory", "Knowledge"],
    ["text", "Settings"],
    ["polling-settings", "Settings"],
    ["auto-approve", "Settings"],
    ["rules", "Settings"],
    ["updates", "Settings"],
  ] as const)("reveals the group for the selected %s setting", (section, group) => {
    const html = navigation(null, undefined, section, "settings");
    expect(html.split(`id="nav-group-${group}"`)[1]?.match(/<button[^>]*>/)?.[0]).toContain(
      'aria-expanded="true"',
    );
    expect(html.match(new RegExp(`<button[^>]*id="tab-settings-${section}"[^>]*>`))?.[0]).toContain(
      'aria-selected="true"',
    );
  });
  it("renders the app version at the bottom of the left navigation sidebar when provided", () => {
    const withoutVersion = navigation(null);
    expect(withoutVersion).not.toContain("product-navigation-version");

    const withVersion = navigation(
      null,
      undefined,
      "appearance",
      initialTabs.active,
      true,
      true,
      false,
      { canGoBack: false, canGoForward: false },
      "1.0.0-alpha.1",
    );
    expect(withVersion).toContain(
      '<div class="product-navigation-version" role="note" aria-label="Code60 version">v1.0.0-alpha.1</div></nav>',
    );

    const prefixed = navigation(
      null,
      undefined,
      "appearance",
      initialTabs.active,
      true,
      true,
      false,
      { canGoBack: false, canGoForward: false },
      "v1.0.0-alpha.1",
    );
    expect(prefixed).toContain(">v1.0.0-alpha.1</div></nav>");
  });
});
describe("header history", () => {
  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])("preserves Back and Forward availability %s/%s", (canGoBack, canGoForward) => {
    const html = navigation(null, undefined, null, "home", false, false, false, {
      canGoBack,
      canGoForward,
    });
    for (const [label, enabled] of [
      ["Back", canGoBack],
      ["Forward", canGoForward],
    ] as const) {
      const button = html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))?.[0];
      expect(button).toBeDefined();
      expect(button?.includes("disabled")).toBe(!enabled);
    }
  });
});
