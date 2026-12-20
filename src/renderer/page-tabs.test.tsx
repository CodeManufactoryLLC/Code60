import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyUserKeymap, type HeaderMetrics, PLUGINS, type UserKeymap } from "../bridge/index.js";
import { commandDefinitions } from "./command-registry.js";
import { buildKeymap, KeymapContext } from "./keymap.js";
import { hubChildren } from "./navigation-tree.js";
import { hubPages } from "./page-icons.js";
import {
  BackendStatus,
  escapeClosesNavigation,
  HeaderCounts,
  PageTabBar,
  pollHeaderMetrics,
  ServiceStatus,
  statusDestinations,
  statusOpener,
} from "./page-tabs.js";
import { initialTabs, type SettingsSectionId } from "./tabs.js";

afterEach(() => vi.unstubAllGlobals());

/** The header under an explicit keymap, so the shortcut tooltip never depends on the host. */
function headerWithKeymap(
  platform: "mac" | "other",
  user: UserKeymap = emptyUserKeymap,
  ask?: { open: boolean; onToggle(): void },
  worktreeCount?: number | null,
) {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  return renderToStaticMarkup(
    <KeymapContext.Provider value={buildKeymap(commandDefinitions, user, platform, false)}>
      <PageTabBar
        ask={ask}
        worktreeCount={worktreeCount}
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
  it("shows seven rows: Inbox, Factory, Projects, Chats, Search, System and Settings", () => {
    const html = navigation(null);
    const items = [...html.matchAll(/data-sidebar-item="([^"]+)"/g)].map((match) => match[1]);
    expect(items).toEqual(["inbox", "factory", "projects", "chat", "search", "system", "settings"]);
    expect(html).not.toContain("data-sidebar-child");
    for (const id of items) expect(html).toContain(`id="tab-${id}"`);
    // Home, Workflows, Scheduled Jobs, Custom Assistants (managed in the Chats history) and the
    // pages System and Settings list have no rows of their own, and nothing expands as a group.
    for (const id of [
      "home",
      "workflows",
      "automations",
      "custom-agents",
      ...hubPages.system,
      ...hubPages.settings,
    ])
      expect(html).not.toContain(`id="tab-${id}"`);
    expect(html).not.toContain("tab-settings-");
    expect(html).not.toContain('id="nav-group-');
    expect(html).not.toContain('aria-expanded="true"');
    const labels = [...html.matchAll(/class="page-tab-label">([^<]+)</g)].map((match) => match[1]);
    expect(labels).toEqual([
      "Inbox",
      "Factory",
      "Projects",
      "Chats",
      "Search",
      "System",
      "Settings",
    ]);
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
  it("lists every plugin's page", () => {
    const rows = (html: string) =>
      [...html.matchAll(/data-sidebar-item="([^"]+)"/g)].map((match) => match[1]);
    // A plugin's page is a sidebar row or a destination the System or Settings page lists.
    const destinations = (html: string) => [
      ...rows(html),
      ...hubChildren("system", "/db").map((node) => node.id),
      ...hubChildren("settings", "/db").map((node) => node.id),
    ];
    const pluginPages = PLUGINS.map((plugin) => plugin.page.id);
    expect(destinations(navigation("/db"))).toEqual(expect.arrayContaining(pluginPages));
  });
  it.each([true, false])(
    "marks the sidebar busy only while navigation is in flight (%s)",
    (busy) => {
      const html = navigation(null, undefined, null, "home", true, true, busy);
      const sidebar = html.match(/<nav[^>]*id="navigation-sidebar"[^>]*>/)?.[0];
      expect(sidebar?.includes('aria-busy="true"')).toBe(busy);
    },
  );
  it.each([
    [null, "…"],
    [0, "0"],
    [1, "1"],
    [12, "12"],
  ] as const)("shows the worktree total in the header for %s", (count, value) => {
    const header = headerWithKeymap("other", emptyUserKeymap, undefined, count).split(
      "</header>",
    )[0];
    expect(header).toContain('title="Number of worktrees"');
    expect(header).toContain(`</svg>${value}</span>`);
  });

  it("pauses hidden header reads, recovers after an error and stops on disposal", async () => {
    vi.useFakeTimers();
    const page = Object.assign(new EventTarget(), { hidden: true });
    vi.stubGlobal("document", page);
    const sample = { workingAgents: 2, runningAgents: 4, diskUsedPercent: 71 };
    const readings: (HeaderMetrics | null)[] = [];
    const read = vi.fn(async () => sample).mockRejectedValueOnce(new Error("Disconnected"));
    const stop = pollHeaderMetrics(read, (value) => readings.push(value));
    try {
      expect(read).not.toHaveBeenCalled();
      page.hidden = false;
      page.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
      expect(readings).toEqual([null]);
      await vi.advanceTimersToNextTimerAsync();
      expect(readings).toEqual([null, sample]);
      page.hidden = true;
      page.dispatchEvent(new Event("visibilitychange"));
      expect(vi.getTimerCount()).toBe(0);
      stop();
      page.hidden = false;
      page.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
      expect(readings).toEqual([null, sample]);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it("shows only icons and values, with a tooltip for each reading", () => {
    const html = renderToStaticMarkup(
      <HeaderCounts
        metrics={{ workingAgents: 3, runningAgents: 5, diskUsedPercent: 62.7 }}
        worktrees={12}
        projects={4}
      />,
    );
    expect(html.match(/<svg/g)).toHaveLength(4);
    expect(Array.from(html.matchAll(/<\/svg>([^<]*)<\/span>/g), (match) => match[1])).toEqual([
      "3/5",
      "12",
      "63%",
      "4",
    ]);
    expect(html).toContain('title="Working agents / active agents"');
    expect(html).toContain('title="Disk space used"');
    expect(html).toContain('title="Number of projects in this factory"');
  });

  it("keeps responsive navigation, Commands and Workspace in the header, without auto-approve", () => {
    const html = navigation(null);
    expect(html).toContain('aria-label="Open product navigation"');
    expect(html).toContain('aria-controls="navigation-sidebar"');
    expect(html.split("</header>")[0]).not.toContain("auto-approve");
    expect(html).not.toContain("token-vision-toggle");
    expect(html).toContain('aria-label="Commands"');
    expect(html).toContain('aria-label="Workspace"');
  });
  it("docks the navigation in a desktop-sized window, with Hide sidebar and no menu button", () => {
    const docked = (hidden: boolean) =>
      renderToStaticMarkup(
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
          docked={{ hidden, onToggle: () => {} }}
        />,
      );
    const shown = docked(false);
    expect(shown).not.toContain("product navigation");
    const history = shown.match(/<div class="sidebar-history"[\s\S]*?<\/div>/)?.[0] ?? "";
    // The button comes right after Back and Forward, in their group.
    expect(history.indexOf('aria-label="Forward"')).toBeLessThan(
      history.indexOf('aria-label="Hide sidebar"'),
    );
    const button = shown.match(/<button[^>]*aria-label="Hide sidebar"[^>]*>/)?.[0];
    expect(button).toContain('aria-expanded="true"');
    expect(button).toContain('aria-controls="navigation-sidebar"');
    const sidebar = shown.match(/<nav[^>]*id="navigation-sidebar"[^>]*>/)?.[0];
    expect(sidebar).toContain("cds--side-nav--expanded");
    // Docked, it has no scrim to click away.
    expect(shown).not.toContain("cds--side-nav__overlay");
    const hidden = docked(true);
    expect(hidden).toMatch(/<button[^>]*aria-label="Show sidebar"[^>]*aria-expanded="false"/);
    expect(hidden.match(/<nav[^>]*id="navigation-sidebar"[^>]*>/)?.[0]).not.toContain(
      "cds--side-nav--expanded",
    );
  });
  it("uses the hamburger overlay navigation in a narrow window, starting closed", () => {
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
      [false, "Reconnecting…"],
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
    // In the navigation the dot is a button that leads to Services; the words stay a live region.
    expect(header).toMatch(
      /class="product-navigation-status"><button type="button" class="backend-status" data-tooltip="Backend connected\. Open Services\." data-connected="true">/,
    );
    expect(header).toContain(
      '<span role="status" class="sr-only">Backend connected</span><span class="sr-only">. Open Services</span></button>',
    );
    const reconnecting = renderToStaticMarkup(
      <BackendStatus connected={false} onOpen={() => {}} />,
    );
    expect(reconnecting).toContain('data-tooltip="Reconnecting… Open Services."');
    expect(header.split("</header>")[0]).not.toContain("auto-approve");
    expect(header).toMatch(/>Code<b class="wordmark-badge">60<\/b><\/span><\/a>/);
    expect(header).not.toContain("<kbd");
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
  it("keeps the Commands shortcut in the tooltip and follows keymap changes", () => {
    const mac = headerWithKeymap("mac");
    expect(mac).toContain('title="Commands (⇧⌘P)"');
    expect(mac).not.toContain("<kbd");
    const rebound = headerWithKeymap("mac", {
      version: 1,
      bindings: [{ command: "palette.open", keys: ["Mod+P"] }],
    });
    expect(rebound).toContain('title="Commands (⌘P)"');
    const cleared = headerWithKeymap("mac", {
      version: 1,
      bindings: [{ command: "palette.open", keys: [] }],
    });
    expect(cleared).not.toContain("<kbd");
    expect(cleared).toContain('title="Commands"');
  });
  it("offers Ask in the header with its shortcut, expanded while the drawer is open", () => {
    expect(headerWithKeymap("mac")).not.toContain('aria-label="Ask"');
    const closed = headerWithKeymap("mac", emptyUserKeymap, { open: false, onToggle: () => {} });
    expect(closed).toMatch(/aria-expanded="false"[^>]*title="Ask \(⌘K\)"[^>]*aria-label="Ask"/);
    expect(closed).not.toContain("<kbd");
    expect(closed).not.toContain('aria-controls="ask-drawer"');
    const open = headerWithKeymap("mac", emptyUserKeymap, { open: true, onToggle: () => {} });
    expect(open).toContain('aria-expanded="true" aria-controls="ask-drawer"');
  });
  it("shows each primary page as its label alone, with no icon", () => {
    const html = navigation(null);
    expect(html).not.toContain("page-tab-icon");
    expect(html.match(/<button[^>]*role="tab"[^>]*><span class="page-tab-label">/g)).toHaveLength(
      7,
    );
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
    for (const id of ["projects", "search"])
      expect(html.match(new RegExp(`<button[^>]*id="tab-${id}"[^>]*>`))?.[0]).toContain("disabled");
    // System and Settings stay open without a database; their lists gate their own pages.
    for (const id of ["inbox", "factory", "chat", "system", "settings"]) {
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
      for (const id of ["projects", "search"])
        expect(html.match(new RegExp(`<button[^>]*id="tab-${id}"[^>]*>`))?.[0]).not.toContain(
          "disabled",
        );
    }
  });
  it.each([
    "appearance",
    "about",
    "keyboard-shortcuts",
    "text",
    "polling-settings",
    "auto-approve",
    "rules",
    "updates",
    null,
  ] as const)("selects the Settings row while the %s setting shows", (section) => {
    const html = navigation(null, undefined, section, "settings");
    const selected = [...html.matchAll(/<button[^>]*aria-selected="true"[^>]*>/g)].map(
      (match) => match[0].match(/id="([^"]+)"/)?.[1],
    );
    expect(selected).toEqual(["tab-settings"]);
  });
  it.each(["github", "providers", "prompts", "web-server", "token-vision", "advanced"] as const)(
    "selects the Settings row while %s, a page Settings lists, shows",
    (active) => {
      const html = navigation("/db", undefined, null, active);
      expect(html.match(/<button[^>]*id="tab-settings"[^>]*>/)?.[0]).toContain(
        'aria-selected="true"',
      );
    },
  );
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
