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

const { revealForAssistants, showOnChats, useAppSidebar } = await import(
  "../src/renderer/app-sidebar.js"
);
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
