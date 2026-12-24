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

  it("shows the chat history once Chats has published its part", () => {
    const store = new SidebarHistoryStore();
    store.publish({
      selectedId: undefined,
      home: false,
      assistants: undefined,
      campaigns: undefined,
      onTabIntent: undefined,
    });
    const html = sidebar({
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
    expect(html).toContain('aria-label="Chat history"');
    expect(html).toMatch(/<div class="app-sidebar-history"><aside[^>]*class="chat-history-rail"/);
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
