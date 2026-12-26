import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  AppSidebar,
  SidebarHistoryContext,
  SidebarHistoryStore,
  sameHistoryProps,
  usePublishSidebarHistory,
} from "./app-sidebar.js";
import type { ChatHistoryPanelProps } from "./chat-history-panel.js";

const sidebar = (props: Partial<Parameters<typeof AppSidebar>[0]> = {}) =>
  renderToStaticMarkup(
    <AppSidebar
      hidden={false}
      connected={undefined}
      services={[]}
      appVersion={undefined}
      database={null}
      onSelect={() => {}}
      onSettingsSectionSelect={() => {}}
      {...props}
    />,
  );

describe("the left sidebar", () => {
  it("holds the chat history, shown until the panel button hides it", () => {
    const shown = sidebar();
    expect(shown).toMatch(/^<div id="navigation-sidebar" class="app-sidebar">/);
    expect(shown).toContain('<div class="app-sidebar-history"></div>');
    expect(sidebar({ hidden: true })).toMatch(/^<div id="navigation-sidebar"[^>]*hidden=""/);
  });

  it("shows no history until Chats has published its part", () => {
    const store = new SidebarHistoryStore();
    const html = sidebar({
      history: { store, shared: {} as never },
    });
    expect(html).toContain('<div class="app-sidebar-history"></div>');
  });

  const published = (props: Partial<Parameters<typeof AppSidebar>[0]> = {}) => {
    const store = new SidebarHistoryStore();
    store.publish({
      selectedId: undefined,
      home: false,
      assistants: undefined,
      campaigns: () => "campaign list",
      onTabIntent: undefined,
    });
    return sidebar({
      ...props,
      history: {
        store,
        shared: {
          chatOpen: true,
          chats: [],
          runs: [],
          loadedProjects: [],
          customAgents: [],
          database: "/db",
          eventsByRun: {},
          busy: false,
          navigation: { pending: false, projectPending: false } as never,
          onOpenProject: () => {},
          onConnectDatabase: () => {},
        },
      },
    });
  };

  it("shows the chat history once Chats has published its part", () => {
    const html = published({ database: "/db" });
    expect(html).toContain('aria-label="Chat history"');
    // The Primary Sidebar holds the views in one rail, which owns the width and resize handle.
    expect(html).toMatch(
      /<div class="app-sidebar-history"><div class="chat-history-rail primary-sidebar" data-primary-sidebar="chats"/,
    );
    expect(html).toMatch(/<aside class="chat-history-view" aria-label="Chat history"/);
    expect(html).toContain('aria-label="Resize sidebar"');
  });

  it("shows the Campaigns view when the Activity Bar chose it, and Chats without a database", () => {
    const html = published({ database: "/db", view: "campaigns" });
    expect(html).toContain('data-primary-sidebar="campaigns"');
    expect(html).toContain('aria-label="Campaigns history"');
    expect(html).not.toContain('aria-label="Chat history"');
    const disconnected = published({ database: null, view: "campaigns" });
    expect(disconnected).toContain('data-primary-sidebar="chats"');
    expect(disconnected).toContain('aria-label="Chat history"');
  });

  it("shows the Projects view when the Activity Bar chose it, listing every project", () => {
    const projects = {
      list: [{ id: "p-1", path: "/work/alpha", active: false }],
      shown: "p-1",
      open: () => {},
    };
    const html = published({ database: "/db", view: "projects", projects });
    expect(html).toContain('data-primary-sidebar="projects"');
    expect(html).toContain('aria-label="Projects list"');
    expect(html).toContain(">alpha</span>");
    expect(html).not.toContain('aria-label="Chat history"');
    // Without a list from the app the view is empty, and without a database Chats shows.
    expect(published({ database: "/db", view: "projects" })).toContain("No projects yet");
    expect(published({ database: null, view: "projects", projects })).toContain(
      'data-primary-sidebar="chats"',
    );
  });

  it("shows the Relay view when the Activity Bar chose it, with or without a database", () => {
    const html = published({ database: null, view: "relay" });
    expect(html).toContain('data-primary-sidebar="relay"');
    expect(html).not.toContain('aria-label="Chat history"');
    // Relay's chat comes from the app (`RelayViewContext`); outside it the view is empty.
    expect(html).not.toContain('id="relay-view"');
  });

  it("shows the Search view when the Activity Bar chose it, with the field the app hands it", () => {
    const search = {
      key: "db",
      props: {
        api: {} as never,
        provider: null,
        database: "/db",
        databaseEpoch: 1,
        hasProjects: true,
        onProjects: () => {},
        onOpen: () => {},
      },
    };
    const html = published({ database: "/db", view: "search", search });
    expect(html).toContain('data-primary-sidebar="search"');
    expect(html).toMatch(/<aside id="search-view" class="search-page" aria-label="Search"/);
    expect(html).not.toContain('aria-label="Chat history"');
    // Without its inputs, the view shows nothing.
    expect(published({ database: "/db", view: "search" })).not.toContain("search-view");
  });

  it("shows the backend and service marks at its foot, each leading to its page", () => {
    const html = sidebar({
      connected: true,
      services: [
        { id: "scheduler", label: "Scheduler", state: "up", summary: "Running." },
        { id: "heartbeat", label: "Heartbeat", state: "idle", summary: "Off." },
      ],
    });
    // The dot is a button that leads to Services; the words stay a live region.
    expect(html).toMatch(
      /class="product-navigation-status"><button type="button" class="backend-status" data-tooltip="Backend connected\. Open Services\." data-connected="true">/,
    );
    expect(html.match(/class="backend-status"/g)).toHaveLength(1);
    expect(html).toMatch(
      /class="backend-status".*data-service="scheduler" data-state="up".*data-service="heartbeat" data-state="idle"/,
    );
    expect(html).toContain('data-tooltip="Heartbeat: Off. Open Maintenance."');
    expect(sidebar()).not.toContain("product-navigation-status");
  });

  it("shows the app version at its foot when known", () => {
    expect(sidebar()).not.toContain("product-navigation-version");
    for (const version of ["1.0.0-alpha.1", "v1.0.0-alpha.1"])
      expect(sidebar({ appVersion: version })).toContain(
        '<div class="product-navigation-version" role="note" aria-label="Code60 version">v1.0.0-alpha.1</div></div>',
      );
  });
});

let taken: boolean | undefined;
/** Records whether a sidebar takes Chats' part of the history. */
function Probe() {
  taken = usePublishSidebarHistory({
    selectedId: undefined,
    home: false,
    assistants: undefined,
    campaigns: undefined,
    onTabIntent: undefined,
  });
  return null;
}

describe("the sidebar's chat history store", () => {
  it("hands each published part to its listeners until they stop", () => {
    const store = new SidebarHistoryStore();
    const listener = vi.fn();
    const stop = store.subscribe(listener);
    expect(store.read()).toBeUndefined();
    const owned = {
      selectedId: "a",
      home: false,
      assistants: undefined,
      campaigns: undefined,
      onTabIntent: undefined,
    };
    store.publish(owned);
    expect(store.read()).toBe(owned);
    expect(listener).toHaveBeenCalledOnce();
    stop();
    store.publish({ ...owned, selectedId: "b" });
    expect(listener).toHaveBeenCalledOnce();
  });

  it("tells Chats whether a sidebar takes its history", () => {
    renderToStaticMarkup(createElement(Probe));
    expect(taken).toBe(false);
    renderToStaticMarkup(
      createElement(
        SidebarHistoryContext.Provider,
        { value: new SidebarHistoryStore() },
        createElement(Probe),
      ),
    );
    expect(taken).toBe(true);
  });

  it("renders the history again only when an input changed, reading navigation by its fields", () => {
    const open = () => {};
    const base = {
      chats: [],
      busy: false,
      navigation: { open, pending: false },
    } as unknown as ChatHistoryPanelProps;
    const fresh = {
      ...base,
      navigation: { open, pending: false },
    } as unknown as ChatHistoryPanelProps;
    expect(sameHistoryProps(base, fresh)).toBe(true);
    expect(
      sameHistoryProps(base, {
        ...base,
        navigation: { open, pending: true },
      } as unknown as ChatHistoryPanelProps),
    ).toBe(false);
    expect(sameHistoryProps(base, { ...base, chats: [] })).toBe(false);
    expect(sameHistoryProps(base, { ...base, busy: true })).toBe(false);
  });
});
