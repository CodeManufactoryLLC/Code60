import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageTabBar } from "./page-tabs.js";
import { initialTabs, type SettingsSectionId } from "./tabs.js";

afterEach(() => vi.unstubAllGlobals());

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
      showRelayDot={false}
      onShowRelayDotChange={() => {}}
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
      chats={[]}
    />,
  );
}

describe("database connection navigation", () => {
  it("shows Home, Search, Chat and Assistants above the eight navigation groups in order", () => {
    const html = navigation(null);
    const [primary = "", ...groups] = html.split('id="nav-group-');
    const items = (markup: string) =>
      [...markup.matchAll(/data-sidebar-item="([^"]+)"/g)].map((match) => match[1]);
    expect(items(primary)).toEqual(["home", "search", "chat", "custom-agents"]);
    for (const id of ["home", "search", "chat", "custom-agents"])
      expect(html).toContain(`id="tab-${id}"`);
    for (const retired of ["Chat", "Develop", "Customize", "Personalize", "Manage"])
      expect(html).not.toContain(`id="nav-group-${retired}"`);
    expect(html).not.toContain('data-sidebar-item="projects"');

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
      ["automations", "workflows"],
      ["github", "mcp-servers", "providers"],
      ["vector-search", "memory"],
      ["commands", "prompts"],
      ["tables", "health-check", "heartbeat", "system-manager", "usage"],
      ["about", "appearance", "polling-settings", "table-defaults", "text", "updates"],
      ["clone-code60", "episodic-memory", "rag"],
      ["container-preview", "mission-control", "web-server"],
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
    ])
      expect(html).toContain(`>${label}<`);
    for (const retired of ["Custom Assistants", "Vector Search", "Heartbeat", "Polling"])
      expect(html).not.toContain(`>${retired}<`);
    // Every destination has exactly one sidebar row.
    expect(html.match(/aria-controls="panel-mcp-servers"/g)).toHaveLength(1);
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it.each([true, false])(
    "marks the sidebar busy only while navigation is in flight (%s)",
    (busy) => {
      const html = navigation(null, undefined, null, "home", true, true, busy);
      const sidebar = html.match(/<nav[^>]*id="navigation-sidebar"[^>]*>/)?.[0];
      expect(sidebar?.includes('aria-busy="true"')).toBe(busy);
    },
  );
  it("keeps responsive navigation, centered auto-approve checkbox, Commands and Workspace in the header", () => {
    const html = navigation(null);
    expect(html).toContain('aria-label="Open product navigation"');
    expect(html).toContain('aria-controls="navigation-sidebar"');
    expect(html).toContain('class="product-header-center"');
    expect(html).toContain(">auto-approve<");
    expect(html).toContain(">TokenVision<");
    expect(html).toContain('aria-label="Commands"');
    expect(html).toContain(">Workspace</button>");
  });
  it("shows the TokenVision color picker only while the toggle is on", () => {
    const render = (tokenVision: boolean, colors: { light: string | null; dark: string | null }) =>
      renderToStaticMarkup(
        <PageTabBar
          showRelayDot={false}
          onShowRelayDotChange={() => {}}
          theme="system"
          onThemeChange={() => {}}
          tokenVision={tokenVision}
          onTokenVisionChange={() => {}}
          tokenVisionColors={colors}
          onTokenVisionColorChange={() => {}}
          themeColor="#43b3ae"
          tabs={{ ...initialTabs, active: "home" }}
          settingsSection={null}
          database={null}
          onSelect={() => {}}
          onOpenChat={() => {}}
          onSettingsSectionSelect={() => {}}
          navigation={{ busy: false }}
          chats={[]}
        />,
      );
    const none = { light: null, dark: null };
    expect(render(false, none)).not.toContain("TokenVision text color");
    const on = render(true, none);
    expect(on).toContain('aria-label="TokenVision text color in light mode"');
    expect(on).toContain('aria-label="TokenVision text color in dark mode"');
    expect(on).not.toContain("token-vision-reset");
    const custom = render(true, { light: "#ff8800", dark: null });
    expect(custom).toContain('value="#ff8800"');
    expect(custom.match(/token-vision-reset/g)).toHaveLength(1);
    expect(custom).toContain("Reset light mode color");
  });
  it("renders the header Alerts bell with its unread count dot when alerts are supplied", () => {
    const html = renderToStaticMarkup(
      <PageTabBar
        showRelayDot={false}
        onShowRelayDotChange={() => {}}
        theme="system"
        onThemeChange={() => {}}
        tabs={initialTabs}
        settingsSection={null}
        database={null}
        onSelect={() => {}}
        onOpenChat={() => {}}
        onSettingsSectionSelect={() => {}}
        navigation={{ busy: false }}
        chats={[]}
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
