import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyUserKeymap, type HeaderMetrics, type UserKeymap } from "../bridge/index.js";
import { commandDefinitions } from "./command-registry.js";
import { buildKeymap, KeymapContext } from "./keymap.js";
import { hubPages } from "./page-icons.js";
import {
  BackendStatus,
  HeaderCounts,
  PageTabBar,
  pollHeaderMetrics,
  ServiceStatus,
  showRelay,
  statusDestinations,
  statusOpener,
} from "./page-tabs.js";
import { initialTabs, type SettingsSectionId } from "./tabs.js";

afterEach(() => vi.unstubAllGlobals());

/** The header under an explicit keymap, so the shortcut tooltip never depends on the host. */
function headerWithKeymap(
  platform: "mac" | "other",
  user: UserKeymap = emptyUserKeymap,
  ask?: { onShow(): void },
  worktreeCount?: number | null,
  sidebarView?: "chats" | "relay",
  sidebar?: { hidden: boolean; shown?: boolean; onToggle(): void },
) {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  return renderToStaticMarkup(
    <KeymapContext.Provider value={buildKeymap(commandDefinitions, user, platform, false)}>
      <PageTabBar
        ask={ask}
        worktreeCount={worktreeCount}
        sidebarView={sidebarView}
        sidebar={sidebar}
        theme="system"
        onThemeChange={() => {}}
        tabs={initialTabs}
        settingsSection={null}
        database={null}
        onSelect={() => {}}
        onSettingsSectionSelect={() => {}}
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
  historySection: "chats" | "campaigns" | "projects" | "search" | "settings" = "chats",
) {
  void expanded;
  void busy;
  return renderToStaticMarkup(
    <PageTabBar
      theme="system"
      onThemeChange={() => {}}
      {...history}
      tabs={{ ...initialTabs, active }}
      settingsSection={settingsSection}
      sidebarView={historySection}
      database={database}
      onSelect={() => {}}
      onSettingsSectionSelect={() => {}}
      sidebar={{ hidden: !sidebarOpen, onToggle: () => {} }}
    />,
  );
}

describe("database connection navigation", () => {
  it("renders the activity bar with Relay (Code60 logo), Chats, Campaigns, Projects, Search at top and Workspace above Settings at bottom, keeping Commands in the header", () => {
    const html = navigation(null);
    expect(html).not.toContain("data-sidebar-item");
    expect(html).not.toContain('role="tablist"');
    expect(html).not.toContain("product navigation");
    expect(html).not.toContain('id="tab-chat"');
    expect(html).not.toContain('id="tab-system"');
    // Home, Scheduled Jobs, Custom Assistants (managed in the Chats history) and the pages
    // Settings lists have no activity bar or header icons of their own.
    for (const id of ["home", "inbox", "automations", "custom-agents", ...hubPages.settings])
      expect(html).not.toContain(`id="tab-${id}"`);
    const header = html.split("</header>")[0] ?? "";
    const utilities = header.split('class="product-utilities"')[1] ?? "";
    const headerLabels = [...utilities.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(headerLabels).toEqual(["Commands"]);
    const bar = html.match(/<nav[^>]*id="activity-bar"[\s\S]*?<\/nav>/)?.[0] ?? "";
    expect(bar).toContain('aria-label="Activity bar"');
    const top = bar.match(/<div class="product-activity-bar-top">[\s\S]*?<\/div>/)?.[0] ?? "";
    const bottom = bar.match(/<div class="product-activity-bar-bottom">[\s\S]*?<\/div>/)?.[0] ?? "";
    expect([...top.matchAll(/data-activity-item="([^"]+)"/g)].map((m) => m[1])).toEqual([
      "relay",
      "chats",
      "campaigns",
      "projects",
      "search",
    ]);
    expect(top).toContain('class="activity-bar-logo"');
    // From bottom: Settings at the very bottom, Workspace directly above it.
    expect([...bottom.matchAll(/data-activity-item="([^"]+)"/g)].map((m) => m[1])).toEqual([
      "workspace",
      "settings",
    ]);
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("marks Chats or Campaigns in the activity bar according to the active sidebar history on Chats, and disables Campaigns without a database", () => {
    const chatsButton = (html: string) => html.match(/<button[^>]*id="activity-chats"[^>]*>/)?.[0];
    const campaignsButton = (html: string) =>
      html.match(/<button[^>]*id="activity-campaigns"[^>]*>/)?.[0];

    const noDb = navigation(
      null,
      undefined,
      null,
      "chat",
      true,
      true,
      false,
      undefined,
      "campaigns",
    );
    expect(chatsButton(noDb)).toContain('aria-current="page"');
    expect(chatsButton(noDb)).not.toContain("disabled");
    expect(campaignsButton(noDb)).toContain("disabled");
    expect(campaignsButton(noDb)).not.toContain("aria-current");

    const onChats = navigation(
      "/db",
      undefined,
      null,
      "chat",
      true,
      true,
      false,
      undefined,
      "chats",
    );
    expect(chatsButton(onChats)).toContain('aria-current="page"');
    expect(campaignsButton(onChats)).not.toContain("disabled");
    expect(campaignsButton(onChats)).not.toContain("aria-current");

    const onCampaigns = navigation(
      "/db",
      undefined,
      null,
      "chat",
      true,
      true,
      false,
      undefined,
      "campaigns",
    );
    expect(chatsButton(onCampaigns)).not.toContain("aria-current");
    expect(campaignsButton(onCampaigns)).toContain('aria-current="page"');

    const onProjects = navigation(
      "/db",
      undefined,
      null,
      "projects",
      true,
      true,
      false,
      undefined,
      "campaigns",
    );
    expect(chatsButton(onProjects)).not.toContain("aria-current");
    expect(campaignsButton(onProjects)).not.toContain("aria-current");
  });
  it("shows the Projects view from its Activity Bar icon, which marks it while the view shows", () => {
    const button = (html: string) => html.match(/<button[^>]*id="tab-projects"[^>]*>/)?.[0];
    const shown = navigation(
      "/db",
      undefined,
      null,
      "chat",
      true,
      true,
      false,
      undefined,
      "projects",
    );
    expect(button(shown)).toContain('aria-label="Projects"');
    expect(button(shown)).toContain('title="Projects"');
    expect(button(shown)).toContain("cds--btn--ghost");
    expect(button(shown)).toContain('aria-current="page"');
    // It only changes the sidebar, so it is no page entry that opens a tab.
    expect(button(shown)).not.toContain("data-page-tab-choice");
    // The Projects page on show without the view (no sidebar) marks nothing.
    expect(button(navigation("/db", undefined, null, "projects"))).not.toContain("aria-current");
    expect(button(navigation("/db"))).not.toContain("aria-current");
    expect(button(navigation(null))).toContain("disabled");
  });
  it("shows Search in the Primary Sidebar from the Activity Bar, which marks it while the view shows", () => {
    const button = (html: string) => html.match(/<button[^>]*id="tab-search"[^>]*>/)?.[0];
    const shown = navigation(
      "/db",
      undefined,
      null,
      "chat",
      true,
      true,
      false,
      undefined,
      "search",
    );
    expect(shown.indexOf('id="tab-projects"')).toBeLessThan(shown.indexOf('id="tab-search"'));
    expect(button(shown)).toContain('aria-label="Search"');
    expect(button(shown)).toContain('aria-current="page"');
    expect(shown).not.toContain('aria-selected="true"');
    expect(button(navigation("/db"))).not.toContain("aria-current");
    // Search is a view, not a page entry, so its click leaves the tabs alone (O3).
    expect(button(shown)).not.toContain("data-page-tab-choice");
    // Without a database there is no Search view to show.
    expect(
      button(navigation(null, undefined, null, "chat", true, true, false, undefined, "search")),
    ).not.toContain("aria-current");
  });
  it.each([
    ["usage", null],
    ["tables", null],
    ["sessions", null],
    ["debugger", null],
    ["settings", "memory"],
  ] as const)("marks the Settings icon while %s (%s), once on System, shows", (active, section) => {
    const html = navigation("/db", undefined, section, active);
    expect(html.match(/<button[^>]*id="tab-settings"[^>]*>/)?.[0]).toContain('aria-current="true"');
  });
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

  it("pauses hidden header reads, keeps the last readings over an error and stops on disposal", async () => {
    vi.useFakeTimers();
    const page = Object.assign(new EventTarget(), { hidden: true });
    vi.stubGlobal("document", page);
    const sample = { workingAgents: 2, runningAgents: 4, diskUsedPercent: 71 };
    const later = { ...sample, workingAgents: 3 };
    const readings: (HeaderMetrics | null)[] = [];
    const read = vi
      .fn(async () => later)
      .mockRejectedValueOnce(new Error("Disconnected"))
      .mockResolvedValueOnce(sample)
      .mockRejectedValueOnce(new Error("Disconnected"));
    const stop = pollHeaderMetrics(read, (value) => readings.push(value));
    try {
      expect(read).not.toHaveBeenCalled();
      page.hidden = false;
      page.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
      // A failed read publishes nothing, so the header keeps what it shows.
      expect(readings).toEqual([]);
      await vi.advanceTimersToNextTimerAsync();
      expect(readings).toEqual([sample]);
      await vi.advanceTimersToNextTimerAsync();
      expect(readings).toEqual([sample]);
      expect(read).toHaveBeenCalledTimes(3);
      await vi.advanceTimersToNextTimerAsync();
      expect(readings).toEqual([sample, later]);
      page.hidden = true;
      page.dispatchEvent(new Event("visibilitychange"));
      expect(vi.getTimerCount()).toBe(0);
      stop();
      page.hidden = false;
      page.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
      expect(readings).toEqual([sample, later]);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it("reports header readings only when what the header shows changes", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false }));
    const sample = { workingAgents: 0, runningAgents: 1, diskUsedPercent: 71.1 };
    const samples: (HeaderMetrics | null)[] = [
      null,
      null,
      sample,
      { ...sample },
      // Still 71% in the header.
      { ...sample, diskUsedPercent: 71.4 },
      { ...sample, diskUsedPercent: 71.6 },
      { ...sample, diskUsedPercent: 71.6, workingAgents: 1 },
      null,
    ];
    const readings: (HeaderMetrics | null)[] = [];
    const read = vi.fn(async () => samples[read.mock.calls.length - 1] ?? null);
    const stop = pollHeaderMetrics(read, (value) => readings.push(value));
    try {
      await vi.advanceTimersByTimeAsync(0);
      for (let index = 1; index < samples.length; index++) await vi.advanceTimersToNextTimerAsync();
      expect(read).toHaveBeenCalledTimes(samples.length);
      expect(readings).toEqual([null, samples[2], samples[5], samples[6], null]);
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
    expect(html).toContain('title="Number of projects"');
  });

  it("keeps Commands and Workspace in the header, without auto-approve", () => {
    const html = navigation(null);
    expect(html.split("</header>")[0]).not.toContain("auto-approve");
    expect(html).not.toContain("token-vision-toggle");
    expect(html).toContain('aria-label="Commands"');
    expect(html).toContain('aria-label="Workspace"');
  });
  it("hides and shows the sidebar from the panel button after Back and Forward", () => {
    const shown = navigation(null);
    const history = shown.match(/<div class="sidebar-history"[\s\S]*?<\/div>/)?.[0] ?? "";
    // The button comes right after Back and Forward, in their group.
    expect(history.indexOf('aria-label="Forward"')).toBeLessThan(
      history.indexOf('aria-label="Hide sidebar"'),
    );
    const button = shown.match(/<button[^>]*aria-label="Hide sidebar"[^>]*>/)?.[0];
    expect(button).toContain('aria-expanded="true"');
    expect(button).toContain('aria-controls="navigation-sidebar"');
    const hidden = navigation(null, undefined, "appearance", initialTabs.active, true, false);
    expect(hidden).toMatch(/<button[^>]*aria-label="Show sidebar"[^>]*aria-expanded="false"/);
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
    const reconnecting = renderToStaticMarkup(
      <BackendStatus connected={false} onOpen={() => {}} />,
    );
    expect(reconnecting).toContain('data-tooltip="Reconnecting… Open Services."');
    expect(header.split("</header>")[0]).not.toContain("auto-approve");
    expect(header).toContain('<span class="wordmark">Code60</span>');
    expect(header).not.toContain("<kbd");
  });

  it("leaves the wordmark out of its first render under the desktop window controls", () => {
    vi.stubGlobal("navigator", { windowControlsOverlay: { visible: true } });
    const header = headerWithKeymap("mac").split("</header>")[0] ?? "";
    expect(header).toContain("product-header--title-bar");
    expect(header).not.toContain("wordmark");
  });
  it("shows the backend and service marks in the upper-left app header after the left icons", () => {
    const html = renderToStaticMarkup(
      <PageTabBar
        theme="system"
        onThemeChange={() => {}}
        tabs={initialTabs}
        settingsSection={null}
        database="/db"
        onSelect={() => {}}
        onSettingsSectionSelect={() => {}}
        sidebar={{ hidden: false, onToggle: () => {} }}
        connected={true}
        services={[
          { id: "scheduler", label: "Scheduler", state: "up", summary: "Running." },
          { id: "heartbeat", label: "Heartbeat", state: "idle", summary: "Off." },
        ]}
      />,
    );
    const header = html.split("</header>")[0] ?? "";
    expect(header).toMatch(
      /class="product-navigation-status"><button type="button" class="backend-status" data-tooltip="Backend connected\. Open Services\." data-connected="true">/,
    );
    expect(header).toMatch(
      /class="backend-status".*data-service="scheduler" data-state="up".*data-service="heartbeat" data-state="idle"/,
    );
    expect(header).toContain('data-tooltip="Heartbeat: Off. Open Maintenance."');
    // Placed right after the left navigation/sidebar controls and before the center counts.
    expect(header.indexOf("sidebar-history")).toBeLessThan(
      header.indexOf("product-navigation-status"),
    );
    expect(header.indexOf("product-navigation-status")).toBeLessThan(
      header.indexOf("header-counts"),
    );
    expect(headerWithKeymap("other").split("</header>")[0]).not.toContain(
      "product-navigation-status",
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
  it("offers Relay in the activity bar with its shortcut, marked while the sidebar shows it", () => {
    const withoutAsk = headerWithKeymap("mac");
    expect(withoutAsk).toContain('data-activity-item="relay"');
    expect(withoutAsk).not.toContain("ask-drawer");
    const ask = { onShow: () => {} };
    const chats = headerWithKeymap("mac", emptyUserKeymap, ask);
    expect(chats).toMatch(
      /data-activity-item="relay"[^>]*title="Relay \(⌘K\)"[^>]*aria-label="Ask"/,
    );
    expect(chats).not.toContain("<kbd");
    // It shows a view in the sidebar, not a drawer it opens and closes.
    expect(chats).not.toMatch(/data-activity-item="relay"[^>]*aria-expanded/);
    expect(chats).not.toMatch(/data-activity-item="relay"[^>]*aria-current/);
    const relay = headerWithKeymap("mac", emptyUserKeymap, ask, undefined, "relay");
    expect(relay).toMatch(/data-activity-item="relay"[^>]*aria-current="page"/);
    expect(relay).not.toMatch(/data-activity-item="chats"[^>]*aria-current/);
    // Chosen but not on show (hidden, or Mission Control's own column), it marks nothing.
    const toggle = () => {};
    for (const sidebar of [
      { hidden: true, shown: false, onToggle: toggle },
      { hidden: false, shown: false, onToggle: toggle },
    ])
      expect(
        headerWithKeymap("mac", emptyUserKeymap, ask, undefined, "relay", sidebar),
      ).not.toMatch(/data-activity-item="relay"[^>]*aria-current/);
    expect(
      headerWithKeymap("mac", emptyUserKeymap, ask, undefined, "relay", {
        hidden: false,
        shown: true,
        onToggle: toggle,
      }),
    ).toMatch(/data-activity-item="relay"[^>]*aria-current="page"/);
  });
  it("shows Relay in the sidebar from its icon, or the Chats page without one", () => {
    const onShow = vi.fn();
    const onSelect = vi.fn();
    showRelay({ onShow }, onSelect)();
    expect(onShow).toHaveBeenCalledOnce();
    expect(onSelect).not.toHaveBeenCalled();
    showRelay(undefined, onSelect)();
    expect(onSelect).toHaveBeenCalledWith("chat");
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
        onSettingsSectionSelect={() => {}}
        alerts={{
          items: [],
          unreadCount: 4,
          onOpenAlert: () => {},
          onMarkRead: () => {},
          onMarkUnread: () => {},
          onMarkAllRead: () => {},
          onDismiss: () => {},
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

  it("disables database-dependent destinations without a database", () => {
    const html = navigation(null, "/old-project");
    expect(html).not.toContain("project-sidebar-open");
    expect(html).not.toContain('aria-label="Open Project"');
    expect(html).not.toContain("old-project");
    for (const id of ["projects", "search"])
      expect(html.match(new RegExp(`<button[^>]*id="tab-${id}"[^>]*>`))?.[0]).toContain("disabled");
    // Settings stays open without a database; its list gates its own pages.
    for (const id of ["settings"]) {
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
  ] as const)("marks the Settings icon while the %s setting shows", (section) => {
    const html = navigation(null, undefined, section, "settings");
    expect(html).not.toContain('aria-selected="true"');
    expect(html.match(/<button[^>]*id="tab-settings"[^>]*>/)?.[0]).toContain(
      `aria-current="${section === null ? "page" : "true"}"`,
    );
  });
  it("marks the Settings icon while the Primary Sidebar shows the Settings view, over any tab, and leaves the tabs to the list", () => {
    const html = navigation(
      "/db",
      undefined,
      null,
      "chat",
      true,
      true,
      false,
      undefined,
      "settings",
    );
    const settings = html.match(/<button[^>]*id="tab-settings"[^>]*>/)?.[0] ?? "";
    expect(settings).toContain('aria-current="page"');
    // The icon changes only the sidebar, so a double or modified click asks nothing of the tabs.
    expect(settings).not.toContain("data-page-tab-choice");
    expect(html.match(/<button[^>]*id="activity-chats"[^>]*>/)?.[0]).not.toContain("aria-current");
  });
  it.each(["github", "providers", "prompts", "web-server", "token-vision", "advanced"] as const)(
    "marks the Settings icon while %s, a page Settings lists, shows",
    (active) => {
      const html = navigation("/db", undefined, null, active);
      expect(html.match(/<button[^>]*id="tab-settings"[^>]*>/)?.[0]).toContain(
        'aria-current="true"',
      );
    },
  );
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

  it("renders the Chat Sidecar panel toggle in header utilities with open, closed and unavailable states", () => {
    const render = (sidecar: { open: boolean; available: boolean; onToggle(): void }) =>
      renderToStaticMarkup(
        <PageTabBar
          theme="system"
          onThemeChange={() => {}}
          tabs={{ ...initialTabs, active: "chat" }}
          settingsSection={null}
          database="/db"
          onSelect={() => {}}
          onSettingsSectionSelect={() => {}}
          sidecar={sidecar}
        />,
      );
    const openHtml = render({ open: true, available: true, onToggle: () => {} });
    const openBtn = openHtml.match(/<button[^>]*id="header-sidecar-toggle"[^>]*>/)?.[0] ?? "";
    expect(openBtn).toContain('aria-label="Hide chat sidecar"');
    expect(openBtn).toContain('aria-expanded="true"');
    expect(openBtn).not.toContain("disabled");

    const closedHtml = render({ open: false, available: true, onToggle: () => {} });
    const closedBtn = closedHtml.match(/<button[^>]*id="header-sidecar-toggle"[^>]*>/)?.[0] ?? "";
    expect(closedBtn).toContain('aria-label="Show chat sidecar"');
    expect(closedBtn).toContain('aria-expanded="false"');

    const unavailableHtml = render({ open: true, available: false, onToggle: () => {} });
    const unavailableBtn =
      unavailableHtml.match(/<button[^>]*id="header-sidecar-toggle"[^>]*>/)?.[0] ?? "";
    expect(unavailableBtn).toContain("disabled");
    expect(unavailableBtn).toContain('aria-expanded="false"');
  });
});
