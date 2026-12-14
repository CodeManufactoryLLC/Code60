import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyUserKeymap, PLUGINS, type UserKeymap } from "../bridge/index.js";
import { commandDefinitions } from "./command-registry.js";
import { buildKeymap, KeymapContext } from "./keymap.js";
import { showPlugins } from "./navigation.js";
import { hubChildren } from "./navigation-tree.js";
import { hubPages } from "./page-icons.js";
import {
  BackendStatus,
  escapeClosesNavigation,
  PageTabBar,
  ServiceStatus,
  statusDestinations,
  statusOpener,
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
  it("shows seven rows: Inbox, Factory, Projects, Chats with Assistants, Search, System and Settings", () => {
    const html = navigation(null);
    const [primary = "", ...groups] = html.split('id="nav-group-');
    const items = (markup: string) =>
      [...markup.matchAll(/data-sidebar-item="([^"]+)"/g)].map((match) => match[1]);
    expect(items(primary)).toEqual([
      "inbox",
      "factory",
      "projects",
      "chat",
      "custom-agents",
      "search",
      "system",
    ]);
    // Assistants is a child row of Chats, the only one.
    expect([...primary.matchAll(/data-sidebar-item="([^"]+)" data-sidebar-child="true"/g)]).toEqual(
      [expect.arrayContaining(["custom-agents"])],
    );
    for (const id of ["inbox", "factory", "projects", "chat", "custom-agents", "search", "system"])
      expect(html).toContain(`id="tab-${id}"`);
    // Home, Workflows, Scheduled Jobs and the pages System lists have no rows of their own.
    for (const id of ["home", "workflows", "automations", ...hubPages.system])
      expect(html).not.toContain(`id="tab-${id}"`);
    expect(html).not.toContain("tab-settings-memory");
    for (const retired of [
      "Automations",
      "Integrations",
      "Knowledge",
      "Prompts",
      "Contributor-Tools",
      "Experiments",
      "System",
    ])
      expect(html).not.toContain(`id="nav-group-${retired}"`);

    expect(groups.map((group) => group.split('"')[0])).toEqual(["Settings"]);
    expect(groups.map(items)).toEqual([
      [
        "about",
        "appearance",
        "auto-approve",
        "polling-settings",
        "clone-code60",
        "commands",
        "container-preview",
        "decision-model",
        "github",
        "mcp-servers",
        "episodic-memory",
        "mission-control",
        "notifications",
        "plugins",
        "providers",
        "web-server",
        "rag",
        "rules",
        "prompts",
        "table-defaults",
        "text",
        "token-vision",
        "updates",
      ],
    ]);
    // Destinations inside a group are alphanumeric by their visible label (UX-1.2.3).
    for (const group of groups) {
      const labels = [...group.matchAll(/class="page-tab-label">([^<]+)</g)].map(
        (match) => match[1] ?? "",
      );
      expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)));
    }
    const primaryLabels = [...primary.matchAll(/class="page-tab-label">([^<]+)</g)].map(
      (match) => match[1],
    );
    expect(primaryLabels).toEqual([
      "Inbox",
      "Factory",
      "Projects",
      "Chats",
      "Assistants",
      "Search",
      "System",
    ]);
    for (const label of [
      "System Prompts",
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
    for (const retired of [
      "Home",
      "Chat",
      "Custom Assistants",
      "Vector Search",
      "Heartbeat",
      "Polling",
    ])
      expect(html).not.toContain(`>${retired}<`);
    // Every destination has exactly one sidebar row.
    expect(html.match(/aria-controls="panel-mcp-servers"/g)).toHaveLength(1);
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("selects the Factory row for its Templates and Schedules tabs", () => {
    for (const requested of ["workflows", "automations"] as const) {
      const html = renderToStaticMarkup(
        <PageTabBar
          theme="system"
          onThemeChange={() => {}}
          tabs={{ ...initialTabs, active: "factory", requested }}
          settingsSection={null}
          database="/db"
          onSelect={() => {}}
          onOpenChat={() => {}}
          onSettingsSectionSelect={() => {}}
          navigation={{ busy: false }}
        />,
      );
      expect(html.match(/<button[^>]*id="tab-factory"[^>]*>/)?.[0]).toContain(
        'aria-selected="true"',
      );
    }
  });
  it.each([
    ["system", null],
    ["usage", null],
    ["tables", null],
    ["sessions", null],
    ["settings", "memory"],
  ] as const)("selects the System row while %s (%s) shows", (active, section) => {
    const html = navigation("/db", undefined, section, active);
    const selected = [...html.matchAll(/<button[^>]*aria-selected="true"[^>]*>/g)].map(
      (match) => match[0].match(/id="([^"]+)"/)?.[1],
    );
    expect(selected).toEqual(["tab-system"]);
  });
  it("lists every plugin's page and drops an optional plugin's page while it is switched off", () => {
    const rows = (html: string) =>
      [...html.matchAll(/data-sidebar-item="([^"]+)"/g)].map((match) => match[1]);
    // A plugin's page is a sidebar row or a destination the System page lists.
    const destinations = (html: string) => [
      ...rows(html),
      ...hubChildren("system", "/db").map((node) => node.id),
    ];
    const pluginPages = PLUGINS.map((plugin) => plugin.page.id);
    expect(destinations(navigation("/db"))).toEqual(expect.arrayContaining(pluginPages));
    try {
      showPlugins(Object.fromEntries(PLUGINS.map((plugin) => [plugin.id, false])));
      const html = navigation("/db");
      for (const plugin of PLUGINS) {
        const page = plugin.page.id;
        if (plugin.switchable) {
          expect(destinations(html)).not.toContain(page);
          expect(html).not.toContain(`aria-controls="panel-${page}"`);
        } else expect(destinations(html)).toContain(page);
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
    expect(html).toContain('aria-label="Commands"');
    expect(html).toContain(">Workspace</button>");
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
    // In the header the dot is a button that leads to Services; the words stay a live region.
    expect(header).toMatch(
      /class="product-header-center"><button type="button" class="backend-status" data-tooltip="Backend connected\. Open Services\." data-connected="true">/,
    );
    expect(header).toContain(
      '<span role="status" class="sr-only">Backend connected</span><span class="sr-only">. Open Services</span></button>',
    );
    const reconnecting = renderToStaticMarkup(
      <BackendStatus connected={false} onOpen={() => {}} />,
    );
    expect(reconnecting).toContain('data-tooltip="Reconnecting to backend… Open Services."');
    expect(header.split("</header>")[0]).not.toContain("auto-approve");
    // The brand carries the wordmark badge, and Commands shows its shortcut beside the label.
    expect(header).toMatch(/>Code<b class="wordmark-badge">60<\/b><\/span><\/a>/);
    expect(header).toMatch(
      /<span class="commands-label">Commands<\/span><kbd class="commands-kbd">Ctrl\+K<\/kbd>/,
    );
  });
  it("shows each background service as a dot, and a glyph only once it is down", () => {
    for (const state of ["up", "degraded", "down", "idle", "unknown"] as const) {
      const html = renderToStaticMarkup(
        <ServiceStatus
          dot={{ id: "scheduler", label: "Scheduler", state, summary: "Running v1." }}
        />,
      );
      expect(html).toContain('role="status"');
      expect(html).toContain('data-service="scheduler"');
      expect(html).toContain(`data-state="${state}"`);
      expect(html).toContain('data-tooltip="Scheduler: Running v1."');
      expect(html).toContain('<span class="sr-only">Scheduler: Running v1.</span>');
      expect(html.includes("<svg")).toBe(state === "down");
      expect(html.includes('class="service-status-dot"')).toBe(state !== "down");
    }
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
    const header = renderToStaticMarkup(
      <PageTabBar
        connected
        services={[
          { id: "scheduler", label: "Scheduler", state: "up", summary: "Running." },
          { id: "heartbeat", label: "Heartbeat", state: "idle", summary: "Off." },
        ]}
        theme="system"
        onThemeChange={() => {}}
        tabs={initialTabs}
        settingsSection={null}
        database={null}
        onSelect={() => {}}
        onOpenChat={() => {}}
        onSettingsSectionSelect={() => {}}
        navigation={{ busy: false }}
      />,
    );
    // The backend dot stays first and alone in its class, so existing selectors still find one.
    expect(header.match(/class="backend-status"/g)).toHaveLength(1);
    expect(header).toMatch(
      /class="backend-status".*data-service="scheduler" data-state="up".*data-service="heartbeat" data-state="idle"/,
    );
    expect(header).toContain(
      '<button type="button" class="service-status" data-tooltip="Scheduler: Running. Open Services."',
    );
    expect(header).toContain('data-tooltip="Heartbeat: Off. Open Maintenance."');
    const memory = renderToStaticMarkup(
      <ServiceStatus
        dot={{ id: "memory", label: "Memory", state: "up", summary: "Memory is On" }}
        onOpen={() => {}}
      />,
    );
    expect(memory).toContain('data-tooltip="Memory: Memory is On. Open Memory settings."');
    expect(memory).toContain('<span class="sr-only">. Open Memory settings</span>');
  });
  it("opens each status dot's page, through Settings for a settings section", () => {
    const calls: string[] = [];
    const actions = {
      close: () => calls.push("close"),
      onSelect: (id: string) => calls.push(`page:${id}`),
      onSettingsSectionSelect: (id: string | null) => calls.push(`section:${id}`),
    };
    statusOpener(statusDestinations.backend, null, actions)?.();
    statusOpener(statusDestinations.scheduler, null, actions)?.();
    statusOpener(statusDestinations.heartbeat, null, actions)?.();
    statusOpener(statusDestinations.memory, null, actions)?.();
    expect(calls).toEqual([
      "close",
      "page:system-manager",
      "close",
      "page:system-manager",
      "close",
      "page:heartbeat",
      "close",
      "section:memory",
      "page:settings",
    ]);
  });
  it("shows the Commands shortcut from the user's keymap, and no badge once it is cleared", () => {
    const mac = headerWithKeymap("mac");
    expect(mac).toContain('title="Commands (⌘K)"');
    expect(mac).toContain('<kbd class="commands-kbd">⌘K</kbd>');
    const rebound = headerWithKeymap("mac", {
      version: 1,
      bindings: [{ command: "palette.open", keys: ["Mod+P"] }],
    });
    expect(rebound).toContain('<kbd class="commands-kbd">⌘P</kbd>');
    const cleared = headerWithKeymap("mac", {
      version: 1,
      bindings: [{ command: "palette.open", keys: [] }],
    });
    expect(cleared).not.toContain("commands-kbd");
    expect(cleared).toContain('title="Commands"');
  });
  it("puts a Carbon icon left of each primary page and each group heading", () => {
    const html = navigation(null);
    // Six primary pages plus the Settings group heading; the Assistants child row has none.
    expect(html.match(/page-tab-icon/g)).toHaveLength(7);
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
      "chat",
      "system",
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
