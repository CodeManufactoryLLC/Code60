// The app's left sidebar (the chat history beside every page), through `useAppSidebar`: open by
// default, hidden and shown only by the panel button, out of the way on Mission Control, shown
// again for Custom Assistants, and its history inputs kept while nothing changed.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopRun, Snapshot } from "../src/bridge/index.js";
import { createHookHarness } from "./support/hook-harness.js";

type Harness = ReturnType<typeof createHookHarness>;
const runtime = vi.hoisted(() => ({ current: undefined as Harness | undefined }));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  const hooks = Object.fromEntries(
    Object.keys(runtime.current.hooks).map((name) => [
      name,
      (...args: unknown[]) => {
        if (!runtime.current) throw new Error("Hook runtime missing");
        const hooks = runtime.current.hooks as unknown as Record<
          string,
          (...a: unknown[]) => unknown
        >;
        return hooks[name]?.(...args);
      },
    ]),
  );
  return { ...actual, ...hooks };
});

const {
  nextSectionForTarget,
  revealForAssistants,
  sameEvents,
  showOnChats,
  SidebarHistoryStore,
  useAppSidebar,
  useOwnedForwarders,
} = await import("../src/renderer/app-sidebar.js");
const { classifyHistoryTarget } = await import("../src/renderer/campaigns/use-campaign-views.js");
const { HistoryResizeHandle } = await import("../src/renderer/chat-history-panel.js");
const { NAVIGATION_DOCK_BUTTON_ID, NAVIGATION_HIDDEN_KEY, SIDEBAR_ID } = await import(
  "../src/renderer/navigation-dock.js"
);
const { initialTabs } = await import("../src/renderer/tabs.js");

type Inputs = Parameters<typeof useAppSidebar>[0];

function storage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

function page(focusInSidebar = false) {
  const button = { focus: vi.fn() };
  const focused = {};
  const sidebar = { contains: (element: unknown) => focusInSidebar && element === focused };
  return {
    button,
    document: {
      activeElement: focused as Element,
      getElementById: (id: string) =>
        (id === SIDEBAR_ID
          ? sidebar
          : id === NAVIGATION_DOCK_BUTTON_ID
            ? button
            : null) as HTMLElement | null,
    },
  };
}

const chat = (id: string) => ({ conversationId: id, kind: "relay", title: id });

function inputs(overrides: Partial<Inputs> = {}): Inputs {
  return {
    splash: false,
    tabs: { ...initialTabs, active: "chat" },
    snapshot: { chats: [chat("relay")], customAgents: [] } as unknown as Snapshot,
    runs: [] as DesktopRun[],
    events: {},
    chatEvents: undefined,
    database: "/db",
    busy: false,
    navigation: { pending: false, projectPending: false } as unknown as Inputs["navigation"],
    connection: { openProjectSelector: vi.fn(), connectDatabase: vi.fn() },
    page: page().document,
    projects: [],
    shownProject: undefined,
    onSelect: vi.fn(),
    onSettingsSectionSelect: vi.fn(),
    onProjectSelect: vi.fn(),
    ...overrides,
  };
}

let local: ReturnType<typeof storage>;
let harness: Harness;
beforeEach(() => {
  local = storage();
  vi.stubGlobal("localStorage", local);
  harness = createHookHarness();
  runtime.current = harness;
});
afterEach(() => vi.unstubAllGlobals());

const render = (value: Inputs) => harness.render(() => useAppSidebar(value));

describe("the app's left sidebar", () => {
  it("is open by default, even where the retired navigation column was hidden", () => {
    local.setItem("code60.navigation.hidden", "true");
    const sidebar = render(inputs());
    expect(sidebar.hidden).toBe(false);
    expect(sidebar.shown).toBe(true);
  });

  it("hides and shows only from its panel button, and remembers the choice", () => {
    const shown = render(inputs());
    shown.toggle();
    expect(local.values.get(NAVIGATION_HIDDEN_KEY)).toBe("true");
    const hidden = render(inputs());
    expect(hidden.hidden).toBe(true);
    expect(hidden.shown).toBe(false);
    // Choosing another page leaves it hidden.
    expect(render(inputs({ tabs: { ...initialTabs, active: "settings" } })).hidden).toBe(true);
    hidden.toggle();
    expect(local.values.has(NAVIGATION_HIDDEN_KEY)).toBe(false);
    expect(render(inputs()).shown).toBe(true);
  });

  it("hands focus to the panel button when it hides with focus inside", () => {
    const inside = page(true);
    render(inputs({ page: inside.document })).toggle();
    expect(inside.button.focus).toHaveBeenCalledOnce();
  });

  it("steps aside on Mission Control and behind the splash, without forgetting it is open", () => {
    const mission = render(inputs({ tabs: { ...initialTabs, active: "mission-control" } }));
    expect(mission.shown).toBe(false);
    expect(mission.hidden).toBe(false);
    expect(render(inputs({ splash: true })).shown).toBe(false);
  });

  it("shows over Mission Control once a view is chosen there, until another page shows", () => {
    const mission = inputs({ tabs: { ...initialTabs, active: "mission-control" } });
    render(mission);
    expect(render(mission).shown).toBe(false);
    render(mission).selectView("settings");
    render(mission);
    expect(render(mission).shown).toBe(true);
    render(inputs());
    render(inputs());
    render(mission);
    expect(render(mission).shown).toBe(false);
  });

  it("shows itself again and switches back to Chats history when Custom Assistants are asked for", () => {
    const first = render(inputs());
    first.selectView("campaigns");
    expect(render(inputs()).view).toBe("campaigns");
    render(inputs()).toggle();
    expect(render(inputs()).hidden).toBe(true);
    render(inputs({ tabs: { ...initialTabs, active: "chat", requested: "custom-agents" } }));
    expect(local.values.has(NAVIGATION_HIDDEN_KEY)).toBe(false);
    const after = render(inputs());
    expect(after.hidden).toBe(false);
    expect(after.view).toBe("chats");
  });

  it("switches the Primary Sidebar between its Chats and Campaigns views, reveals a hidden sidebar, and falls back to Chats without a database", () => {
    const onSelect = vi.fn();
    const initial = render(inputs({ onSelect }));
    expect(initial.view).toBe("chats");
    // Each view shows its own section, so a switch never re-renders the shared history inputs.
    expect(initial.history.shared).not.toHaveProperty("section");
    expect(initial.history.shared.excludeCampaigns).toBe(true);

    initial.toggle();
    expect(render(inputs({ onSelect })).hidden).toBe(true);

    render(inputs({ onSelect })).selectView("campaigns");
    const campaigns = render(inputs({ onSelect }));
    expect(campaigns.hidden).toBe(false);
    expect(campaigns.view).toBe("campaigns");
    expect(campaigns.history).toBe(initial.history);
    expect(onSelect).toHaveBeenCalledWith("chat");

    const disconnected = render(inputs({ database: null }));
    expect(disconnected.view).toBe("chats");
  });

  it("switches to the Settings view from the Activity Bar without changing the shown tab, and reveals a hidden sidebar", () => {
    const onSelect = vi.fn();
    const sidebar = render(inputs({ onSelect }));
    sidebar.toggle();
    expect(render(inputs({ onSelect })).hidden).toBe(true);
    render(inputs({ onSelect })).selectView("settings");
    const settings = render(inputs({ onSelect }));
    expect(settings.view).toBe("settings");
    expect(settings.hidden).toBe(false);
    // O3: the Activity Bar icon only changes the Primary Sidebar; it opens no tab.
    expect(onSelect).not.toHaveBeenCalled();
    // Without a database the Settings view still shows.
    expect(render(inputs({ onSelect, database: null })).view).toBe("settings");
    // Chats still shows its page beside its history.
    settings.selectView("chats");
    expect(onSelect).toHaveBeenCalledWith("chat");
  });

  it.each([
    ["settings", "appearance"],
    ["github", null],
    ["sessions", null],
  ] as const)(
    "switches to the Settings view when a Settings page (%s %s) opens from anywhere",
    (active, section) => {
      expect(render(inputs()).view).toBe("chats");
      render(inputs({ tabs: { ...initialTabs, active }, settingsSection: section }));
      expect(
        render(inputs({ tabs: { ...initialTabs, active }, settingsSection: section })).view,
      ).toBe("settings");
    },
  );

  it("leaves its view alone when Mission Control opens from a link, since it steps aside there", () => {
    render(inputs()).selectView("campaigns");
    const mission = (pageRequests: number) =>
      inputs({ tabs: { ...initialTabs, active: "mission-control" }, pageRequests });
    render(mission(0));
    expect(render(mission(0)).view).toBe("campaigns");
    render(mission(1));
    expect(render(mission(1)).view).toBe("campaigns");
    // Leaving Mission Control shows the same view it had.
    expect(render(inputs()).view).toBe("campaigns");
  });

  it("stays on the view it shows when a page Settings does not list opens", () => {
    render(inputs()).selectView("campaigns");
    // (The Projects page shows the Projects view, as its own test checks.)
    for (const active of ["search", "chat"] as const)
      expect(render(inputs({ tabs: { ...initialTabs, active } })).view).toBe("campaigns");
  });

  it("shows a hidden sidebar on the Settings list when Settings opens with no page of its own, as a retired id does", () => {
    render(inputs()).toggle();
    expect(render(inputs()).hidden).toBe(true);
    render(inputs({ tabs: { ...initialTabs, active: "settings" }, settingsSection: null }));
    const after = render(
      inputs({ tabs: { ...initialTabs, active: "settings" }, settingsSection: null }),
    );
    expect(after.view).toBe("settings");
    expect(after.hidden).toBe(false);
    render(inputs()).toggle();
    // A Settings section opened while hidden leaves the sidebar hidden.
    render(inputs({ tabs: { ...initialTabs, active: "settings" }, settingsSection: "text" }));
    expect(
      render(inputs({ tabs: { ...initialTabs, active: "settings" }, settingsSection: "text" }))
        .hidden,
    ).toBe(true);
  });

  it("leaves the sidebar on its view when the tab strip shows a Settings page", () => {
    const settings = (section: "appearance" | "text") =>
      inputs({ tabs: { ...initialTabs, active: "settings" }, settingsSection: section });
    render(inputs()).keepViewFor("settings", "appearance");
    render(settings("appearance"));
    expect(render(settings("appearance")).view).toBe("chats");
    // The hold is spent: a link that opens another Settings page still shows the Settings list.
    render(settings("text"));
    expect(render(settings("text")).view).toBe("settings");
  });

  it("lets a tab-strip choice of the Settings tab already on show hold the view only once", () => {
    const appearance = (pageRequests: number) =>
      inputs({
        tabs: { ...initialTabs, active: "settings" },
        settingsSection: "appearance",
        pageRequests,
      });
    render(appearance(0));
    expect(render(appearance(0)).view).toBe("settings");
    render(appearance(0)).selectView("chats");
    expect(render(appearance(0)).view).toBe("chats");
    // The tab strip chooses the Appearance tab, which already shows: the sidebar stays.
    render(appearance(0)).keepViewFor("settings", "appearance");
    render(appearance(1));
    expect(render(appearance(1)).view).toBe("chats");
    // A link then opens the same Settings entry: the hold is spent, so the list shows.
    render(appearance(2));
    expect(render(appearance(2)).view).toBe("settings");
  });

  it("shows a newly opened chat's history over the Settings view, but not the same chat again", () => {
    const sidebar = render(inputs());
    const show = (key: string, section: "chats" | "campaigns") =>
      sidebar.store.publish({
        selectedId: key,
        activeTarget: { key, section },
        assistants: undefined,
        campaigns: undefined,
        onTabChoice: undefined,
      });
    show("chat:relay", "chats");
    render(inputs()).selectView("settings");
    // The chat on show again (its tab chosen beside a Settings tab) leaves the Settings list.
    show("chat:relay", "chats");
    expect(render(inputs()).view).toBe("settings");
    // A chat opened from a link brings its history back.
    show("campaign:owner-1", "campaigns");
    expect(render(inputs()).view).toBe("campaigns");
  });

  it("opens a Settings entry through navigation, as a section or as a page", () => {
    const open = vi.fn().mockResolvedValue(true);
    const navigation = {
      pending: false,
      projectPending: false,
      open,
    } as unknown as Inputs["navigation"];
    const sidebar = render(inputs({ navigation }));
    sidebar.openSetting({ kind: "settings", id: "appearance" });
    sidebar.openSetting({ kind: "page", id: "github" });
    expect(open.mock.calls).toEqual([
      [{ kind: "settings", id: "appearance" }],
      [{ kind: "page", id: "github" }],
    ]);
  });

  it("shows the Projects view without opening a tab, and on its own whenever the Projects page shows", () => {
    const onSelect = vi.fn();
    const alpha = { id: "p-1", path: "/work/alpha", active: false };
    const chats = inputs({ onSelect, projects: [alpha], shownProject: "p-1" });
    const initial = render(chats);
    // Off the Projects page, no project's page is on show.
    expect(initial.projects.list).toEqual([alpha]);
    expect(initial.projects.shown).toBeUndefined();
    initial.toggle();
    expect(render(chats).hidden).toBe(true);
    render(chats).selectView("projects");
    const projects = render(chats);
    expect(projects.view).toBe("projects");
    expect(projects.hidden).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
    // A repeat of the same list keeps the view's inputs.
    expect(
      render(inputs({ onSelect, projects: [{ ...alpha }], shownProject: "p-1" })).projects,
    ).toBe(projects.projects);
    // Choosing a project asks the latest app render to show its page.
    const onProjectSelect = vi.fn();
    render(inputs({ onSelect, projects: [alpha], onProjectSelect }));
    projects.projects.open("p-1");
    expect(onProjectSelect).toHaveBeenCalledWith("p-1");

    // Back on Chat History, a link that opens the Projects page shows the Projects view again.
    render(chats).selectView("chats");
    expect(render(chats).view).toBe("chats");
    const onPage = inputs({
      onSelect,
      projects: [alpha],
      shownProject: "p-1",
      tabs: { ...initialTabs, active: "projects" },
    });
    render(onPage);
    const shown = render(onPage);
    expect(shown.view).toBe("projects");
    expect(shown.projects.shown).toBe("p-1");
  });

  it("shows the Relay view without opening a tab, revealing a hidden sidebar, with or without a database", () => {
    const onSelect = vi.fn();
    render(inputs({ onSelect })).toggle();
    expect(render(inputs({ onSelect })).hidden).toBe(true);
    render(inputs({ onSelect })).selectView("relay");
    const relay = render(inputs({ onSelect }));
    expect(relay.view).toBe("relay");
    expect(relay.hidden).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
    expect(render(inputs({ onSelect, database: null })).view).toBe("relay");
  });

  it("shows the Relay view on Mission Control when Relay is asked for there, until another page opens", () => {
    const mission = { ...initialTabs, active: "mission-control" as const };
    const onMission = inputs({ tabs: mission });
    expect(render(onMission).shown).toBe(false);
    render(onMission).selectView("relay");
    const relay = render(onMission);
    expect(relay.view).toBe("relay");
    expect(relay.shown).toBe(true);
    // Another view chosen there keeps the sidebar on show, now with that view.
    render(onMission).selectView("projects");
    expect(render(onMission).shown).toBe(true);
    render(onMission).selectView("relay");
    expect(render(onMission).shown).toBe(true);
    // Another page ends it: back on Mission Control, the sidebar stays out of the way.
    render(inputs());
    render(inputs());
    render(onMission);
    expect(render(onMission).shown).toBe(false);
    // Asking for Relay on another page never shows the sidebar on Mission Control later.
    render(inputs()).selectView("relay");
    render(onMission);
    expect(render(onMission).shown).toBe(false);
  });

  it("follows newly opened campaign or normal chat targets without overriding manual activity-bar switches on an unchanged target", () => {
    const sidebar = render(inputs());
    sidebar.store.publish({
      selectedId: "relay",
      activeTarget: { key: "chat:relay", section: "chats" },
      assistants: undefined,
      campaigns: undefined,
      onTabChoice: undefined,
    });
    expect(render(inputs()).view).toBe("chats");

    // Manual switch to Campaigns while Relay remains the open conversation stays on Campaigns.
    render(inputs()).selectView("campaigns");
    expect(render(inputs()).view).toBe("campaigns");
    sidebar.store.publish({
      selectedId: "relay",
      activeTarget: { key: "chat:relay", section: "chats" },
      assistants: undefined,
      campaigns: undefined,
      onTabChoice: undefined,
    });
    expect(render(inputs()).view).toBe("campaigns");

    // Opening a different normal chat switches to Chats; opening a campaign switches to Campaigns.
    sidebar.store.publish({
      selectedId: "proj-1",
      activeTarget: { key: "chat:proj-1", section: "chats" },
      assistants: undefined,
      campaigns: undefined,
      onTabChoice: undefined,
    });
    expect(render(inputs()).view).toBe("chats");

    sidebar.store.publish({
      selectedId: "owner-1",
      activeTarget: { key: "campaign:owner-1", section: "campaigns" },
      assistants: undefined,
      campaigns: undefined,
      onTabChoice: undefined,
    });
    expect(render(inputs()).view).toBe("campaigns");
  });

  it("shows the Search view without opening a tab, asks for its field each time, and stays on it while its results open chats", () => {
    const onSelect = vi.fn();
    const sidebar = render(inputs({ onSelect }));
    sidebar.store.publish({
      selectedId: "relay",
      activeTarget: { key: "chat:relay", section: "chats" },
      assistants: undefined,
      campaigns: undefined,
      onTabChoice: undefined,
    });
    sidebar.toggle();
    const focused = vi.fn();
    sidebar.searchFocus.listen(focused);
    render(inputs({ onSelect })).selectView("search");
    const search = render(inputs({ onSelect }));
    expect(search.view).toBe("search");
    expect(search.hidden).toBe(false);
    expect(focused).toHaveBeenCalledTimes(1);
    // The Activity Bar changes only the Primary Sidebar (O3): no page or chat is chosen.
    expect(onSelect).not.toHaveBeenCalled();
    search.selectView("search");
    expect(focused).toHaveBeenCalledTimes(2);
    // Asking for the field re-renders nothing: the request is the same object every render.
    expect(render(inputs({ onSelect })).searchFocus).toBe(sidebar.searchFocus);

    // A result opens a chat, or a campaign's: the results stay in the sidebar.
    for (const [key, section] of [
      ["chat:proj-1", "chats"],
      ["campaign:owner-1", "campaigns"],
    ] as const) {
      sidebar.store.publish({
        selectedId: key,
        activeTarget: { key, section },
        assistants: undefined,
        campaigns: undefined,
        onTabChoice: undefined,
      });
      expect(render(inputs({ onSelect })).view).toBe("search");
    }
    // Without a database Search cannot show, so the sidebar falls back to Chats.
    expect(render(inputs({ database: null })).view).toBe("chats");
  });

  it("keeps the Relay view showing when another chat or campaign shows, on Mission Control too", () => {
    const publish = (
      sidebar: ReturnType<typeof render>,
      key: string,
      section: "chats" | "campaigns",
    ) =>
      sidebar.store.publish({
        selectedId: key,
        activeTarget: { key, section },
        assistants: undefined,
        campaigns: undefined,
        onTabChoice: undefined,
      });
    const sidebar = render(inputs());
    publish(sidebar, "chat:relay", "chats");
    render(inputs()).selectView("relay");
    for (const [key, section] of [
      ["chat:proj-1", "chats"],
      ["campaign:owner-1", "campaigns"],
    ] as const) {
      publish(sidebar, key, section);
      expect(render(inputs()).view).toBe("relay");
    }
    // On Mission Control it stays on show through a chat change, until another page opens.
    const mission = inputs({ tabs: { ...initialTabs, active: "mission-control" } });
    render(mission).selectView("relay");
    publish(sidebar, "chat:proj-2", "chats");
    const shown = render(mission);
    expect(shown.view).toBe("relay");
    expect(shown.shown).toBe(true);
    render(inputs());
    render(mission);
    expect(render(mission).shown).toBe(false);
  });

  it("marks the history's chat open only on Chats", () => {
    expect(render(inputs()).history.shared.chatOpen).toBe(true);
    expect(
      render(inputs({ tabs: { ...initialTabs, active: "projects" } })).history.shared.chatOpen,
    ).toBe(false);
  });

  it("keeps the history's inputs while a fresh snapshot repeats them", () => {
    const first = render(inputs()).history.shared;
    const repeat = render(
      inputs({
        snapshot: { chats: [chat("relay")], customAgents: [] } as unknown as Snapshot,
        events: {},
      }),
    ).history.shared;
    expect(repeat.chats).toBe(first.chats);
    expect(repeat.loadedProjects).toBe(first.loadedProjects);
    expect(repeat.customAgents).toBe(first.customAgents);
    expect(repeat.eventsByRun).toBe(first.eventsByRun);
    expect(repeat.onOpenProject).toBe(first.onOpenProject);
    const changed = render(
      inputs({ snapshot: { chats: [chat("other")], customAgents: [] } as unknown as Snapshot }),
    ).history.shared;
    expect(changed.chats).not.toBe(first.chats);
    expect(changed.chats.map((entry) => entry.conversationId)).toEqual(["other"]);
    expect(render(inputs({ snapshot: undefined })).history.shared.chats).toEqual([]);
  });

  it("opens a project folder and connects a database through the latest connection", () => {
    const first = render(inputs());
    const latest = { openProjectSelector: vi.fn(), connectDatabase: vi.fn() };
    render(inputs({ connection: latest }));
    first.history.shared.onOpenProject();
    first.history.shared.onConnectDatabase("create");
    expect(latest.openProjectSelector).toHaveBeenCalledOnce();
    expect(latest.connectDatabase).toHaveBeenCalledWith("create");
  });

  it("keeps its history and page openers while an app render repeats what it shows", () => {
    const first = render(inputs());
    const repeat = render(
      inputs({
        navigation: { pending: false, projectPending: false } as unknown as Inputs["navigation"],
        onSelect: vi.fn(),
      }),
    );
    expect(repeat.history).toBe(first.history);
    expect(repeat.onSelect).toBe(first.onSelect);
    expect(repeat.onSettingsSectionSelect).toBe(first.onSettingsSectionSelect);
    expect(render(inputs({ busy: true })).history).not.toBe(first.history);
  });

  it("opens pages through the latest page openers", () => {
    const first = render(inputs());
    const latest = { onSelect: vi.fn(), onSettingsSectionSelect: vi.fn() };
    render(inputs(latest));
    first.onSelect("usage");
    first.onSettingsSectionSelect("about");
    expect(latest.onSelect).toHaveBeenCalledWith("usage");
    expect(latest.onSettingsSectionSelect).toHaveBeenCalledWith("about");
  });
});

describe("useOwnedForwarders", () => {
  const owned = (pending = false) => ({
    selectedId: undefined,
    assistants: { pending, create: vi.fn(), createIn: vi.fn(), run: vi.fn() },
    campaigns: vi.fn(() => "campaigns"),
    onCreateCampaign: vi.fn(),
    onTabChoice: vi.fn(),
  });
  const store = new SidebarHistoryStore();
  const forward = (value: ReturnType<typeof owned>) =>
    harness.render(() => useOwnedForwarders(store, value));

  it("stays put while Chats publishes new callbacks, and calls the latest", () => {
    const first = forward(owned());
    const latest = owned();
    const again = forward(latest);
    expect(again.assistants).toBe(first.assistants);
    expect(again.campaigns).toBe(first.campaigns);
    expect(again.onCreateCampaign).toBe(first.onCreateCampaign);
    expect(again.onTabChoice).toBe(first.onTabChoice);
    first.assistants?.create();
    first.assistants?.createIn("campaign", vi.fn());
    first.assistants?.run("Edit", { id: "a", revision: 1 } as never);
    first.onCreateCampaign?.();
    first.onTabChoice?.("keep", "chat-1");
    expect(latest.assistants.create).toHaveBeenCalledOnce();
    expect(latest.assistants.createIn).toHaveBeenCalledWith("campaign", expect.any(Function));
    expect(latest.assistants.run).toHaveBeenCalledWith("Edit", { id: "a", revision: 1 });
    expect(latest.onCreateCampaign).toHaveBeenCalledOnce();
    expect(latest.onTabChoice).toHaveBeenCalledWith("keep", "chat-1");
  });

  it("changes when assistants turn pending, and leaves out what Chats does not offer", () => {
    const first = forward(owned());
    const pending = forward(owned(true));
    expect(pending.assistants).not.toBe(first.assistants);
    expect(pending.assistants?.pending).toBe(true);
    const none = forward({
      ...owned(),
      assistants: undefined,
      campaigns: undefined,
      onCreateCampaign: undefined,
      onTabChoice: undefined,
    } as never);
    expect(none).toEqual({
      assistants: undefined,
      campaigns: undefined,
      onCreateCampaign: undefined,
      onTabChoice: undefined,
    });
  });

  it("renders the campaign list Chats published last, with the history's query and unread counts", () => {
    const unread = { owner: 1 };
    const element = forward(owned()).campaigns?.("needle", unread) as {
      type: (props: { store: unknown; query: string; unread: unknown }) => unknown;
      props: { store: unknown; query: string; unread: unknown };
    };
    expect(element.props).toEqual({ store, query: "needle", unread });
    const published = owned();
    store.publish(published);
    expect(element.type(element.props)).toBe("campaigns");
    expect(published.campaigns).toHaveBeenCalledWith("needle", unread, undefined);
    store.publish({ ...published, campaigns: undefined } as never);
    expect(element.type(element.props)).toBeNull();
  });
});

describe("sameEvents", () => {
  const event = { type: "message", runId: "a", at: "", text: "hi" } as const;
  it("treats a new array of the same events as no change", () => {
    const events = [event];
    expect(sameEvents({ a: events }, { a: events })).toBe(true);
    expect(sameEvents({ a: [event] }, { a: [event] })).toBe(true);
  });
  it("sees a new, changed or missing event and a changed key set", () => {
    expect(sameEvents({ a: [event] }, { a: [{ ...event }] })).toBe(false);
    expect(sameEvents({ a: [event] }, { a: [event, event] })).toBe(false);
    expect(sameEvents({ a: [event] }, { b: [event] })).toBe(false);
    expect(sameEvents({ a: [event] }, { a: [event], b: [] })).toBe(false);
  });
});

describe("showOnChats", () => {
  it("shows the chat and the Chats page with it", () => {
    const calls: string[] = [];
    showOnChats(
      (key) => calls.push(`show:${key}`),
      (id) => calls.push(`page:${id}`),
    )("chat-1");
    expect(calls).toEqual(["show:chat-1", "page:chat"]);
  });
});

describe("revealForAssistants", () => {
  it("shows a hidden sidebar only when Custom Assistants are asked for", () => {
    const show = vi.fn();
    revealForAssistants(false, true, show);
    revealForAssistants(true, false, show);
    expect(show).not.toHaveBeenCalled();
    revealForAssistants(true, true, show);
    expect(show).toHaveBeenCalledOnce();
  });
});

describe("classifyHistoryTarget and nextSectionForTarget", () => {
  it("classifies campaign chats, normal chats, and waits for campaign views on ambiguous workers/assistants", () => {
    expect(
      classifyHistoryTarget({
        snapshot: { chat: { kind: "project", campaign: { id: "camp-1" } } } as never,
        workerId: undefined,
        shownId: "owner-1",
        shownAssistant: undefined,
        chatCampaignId: "camp-1",
        connected: true,
        viewsLoaded: false,
      }),
    ).toEqual({ key: "campaign:owner-1", section: "campaigns" });

    expect(
      classifyHistoryTarget({
        snapshot: { chat: { kind: "project", customAgentId: "asst-1" } } as never,
        workerId: undefined,
        shownId: "run-1",
        shownAssistant: "asst-1",
        chatCampaignId: undefined,
        connected: true,
        viewsLoaded: false,
      }),
    ).toBeUndefined();

    expect(
      classifyHistoryTarget({
        snapshot: { chat: { kind: "project", customAgentId: "asst-1" } } as never,
        workerId: undefined,
        shownId: "run-1",
        shownAssistant: "asst-1",
        chatCampaignId: undefined,
        connected: true,
        viewsLoaded: true,
      }),
    ).toEqual({ key: "chat:asst-1", section: "chats" });

    expect(nextSectionForTarget(undefined, { key: "campaign:1", section: "campaigns" })).toEqual({
      key: "campaign:1",
      section: "campaigns",
    });
    expect(nextSectionForTarget(undefined, { key: "chat:relay", section: "chats" })).toEqual({
      key: "chat:relay",
    });
  });

  it("delays revealing the history resize splitter line on hover and reveals it immediately on drag", () => {
    vi.useFakeTimers();
    try {
      const renderHandle = () =>
        harness.render(() =>
          HistoryResizeHandle({
            rail: { current: null },
            label: "Resize sidebar",
            width: 280,
            onWidth: vi.fn(),
            onResizing: vi.fn(),
          }),
        );
      let element = renderHandle();
      expect(element.props["data-hover"]).toBeUndefined();

      // Leaving before the 300ms delay cancels the timer and keeps the line hidden.
      element.props.onPointerEnter();
      vi.advanceTimersByTime(150);
      element = renderHandle();
      expect(element.props["data-hover"]).toBeUndefined();
      element.props.onPointerLeave();
      vi.advanceTimersByTime(300);
      element = renderHandle();
      expect(element.props["data-hover"]).toBeUndefined();

      // Staying hovered past 300ms reveals the splitter line; leaving hides it again.
      element.props.onPointerEnter();
      vi.advanceTimersByTime(300);
      element = renderHandle();
      expect(element.props["data-hover"]).toBe(true);
      element.props.onPointerLeave();
      element = renderHandle();
      expect(element.props["data-hover"]).toBeUndefined();

      // Starting a pointer drag cancels any pending hover timer and shows the line immediately.
      element.props.onPointerEnter();
      element.props.onPointerDown({
        button: 0,
        clientX: 280,
        pointerId: 1,
        preventDefault: vi.fn(),
        currentTarget: { setPointerCapture: vi.fn() },
      });
      element = renderHandle();
      expect(element.props["data-hover"]).toBe(true);

      // Unmounting with a pending timer cleans it up.
      element.props.onPointerEnter();
      harness.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});
