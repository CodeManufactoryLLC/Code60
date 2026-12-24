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
  revealForAssistants,
  sameEvents,
  showOnChats,
  SidebarHistoryStore,
  useAppSidebar,
  useOwnedForwarders,
} = await import("../src/renderer/app-sidebar.js");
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
    connection: { openProjectFolder: vi.fn(), connectDatabase: vi.fn() },
    page: page().document,
    onSelect: vi.fn(),
    onSettingsSectionSelect: vi.fn(),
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

  it("shows itself again when Custom Assistants are asked for", () => {
    render(inputs()).toggle();
    expect(render(inputs()).hidden).toBe(true);
    render(inputs({ tabs: { ...initialTabs, active: "chat", requested: "custom-agents" } }));
    expect(local.values.has(NAVIGATION_HIDDEN_KEY)).toBe(false);
    expect(render(inputs()).hidden).toBe(false);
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
    const latest = { openProjectFolder: vi.fn(), connectDatabase: vi.fn() };
    render(inputs({ connection: latest }));
    first.history.shared.onOpenProject();
    first.history.shared.onConnectDatabase("create");
    expect(latest.openProjectFolder).toHaveBeenCalledOnce();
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
    home: false,
    assistants: { pending, create: vi.fn(), createIn: vi.fn(), run: vi.fn() },
    campaigns: vi.fn(() => "campaigns"),
    onTabIntent: vi.fn(),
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
    expect(again.onTabIntent).toBe(first.onTabIntent);
    first.assistants?.create();
    first.assistants?.createIn("campaign", vi.fn());
    first.assistants?.run("Edit", { id: "a", revision: 1 } as never);
    first.onTabIntent?.(undefined, "chat-1");
    expect(latest.assistants.create).toHaveBeenCalledOnce();
    expect(latest.assistants.createIn).toHaveBeenCalledWith("campaign", expect.any(Function));
    expect(latest.assistants.run).toHaveBeenCalledWith("Edit", { id: "a", revision: 1 });
    expect(latest.onTabIntent).toHaveBeenCalledWith(undefined, "chat-1");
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
      onTabIntent: undefined,
    } as never);
    expect(none).toEqual({ assistants: undefined, campaigns: undefined, onTabIntent: undefined });
  });

  it("renders the campaign list Chats published last, with the history's query", () => {
    const element = forward(owned()).campaigns?.("needle") as {
      type: (props: { store: unknown; query: string }) => unknown;
      props: { store: unknown; query: string };
    };
    expect(element.props).toEqual({ store, query: "needle" });
    const published = owned();
    store.publish(published);
    expect(element.type(element.props)).toBe("campaigns");
    expect(published.campaigns).toHaveBeenCalledWith("needle");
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
