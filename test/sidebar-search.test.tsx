// The Search view in the Primary Sidebar, through `useSidebarSearch`: its inputs stay put while
// nothing changed, a result asks for its tab as it opens, and a double-click keeps that tab.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectSearchOpened } from "../src/bridge/index.js";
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

const { useMainAreaTabs, useShowSidebarPage, useSidebarSearch } = await import(
  "../src/renderer/sidebar-search.js"
);
const { initialTabs, updateTabs } = await import("../src/renderer/tabs.js");
type Inputs = Parameters<typeof useSidebarSearch>[0];

const api = {} as Inputs["api"];
const focus = { ask: () => {}, listen: () => () => {} };
const target = { projectId: "p", revision: 1, databaseEpoch: 1 } as ProjectSearchOpened;

function inputs(overrides: Partial<Inputs> = {}): Inputs {
  return {
    api,
    provider: "claude",
    database: "/db",
    databaseEpoch: 1,
    databaseKey: '["/db",0]',
    hasProjects: true,
    mainTabs: { dispatch: vi.fn(), displayed: "chat-1" },
    focus,
    onProjects: vi.fn(),
    setSettingsSection: vi.fn(),
    setTabs: vi.fn(),
    ...overrides,
  };
}

let harness: Harness;
beforeEach(() => {
  harness = createHookHarness();
  runtime.current = harness;
});
const render = (value: Inputs) => harness.render(() => useSidebarSearch(value));

describe("the sidebar's Search view", () => {
  it("keeps its inputs while an app render repeats them, and names the database it reads", () => {
    const first = render(inputs());
    expect(first.sidebar.key).toBe('["/db",0]');
    expect(first.sidebar.props).toMatchObject({
      api,
      provider: "claude",
      database: "/db",
      hasProjects: true,
      focus,
    });
    expect(render(inputs()).sidebar).toBe(first.sidebar);
    const asked = render(inputs({ hasProjects: false })).sidebar;
    expect(asked).not.toBe(first.sidebar);
    expect(asked.props.onOpen).toBe(first.sidebar.props.onOpen);
  });

  it("hands Search new props when the provider changes, keeping its openers", () => {
    const first = render(inputs()).sidebar;
    const changed = render(inputs({ provider: "codex" })).sidebar;
    expect(changed.props).not.toBe(first.props);
    expect(changed.props.provider).toBe("codex");
    expect(changed.props.onOpen).toBe(first.props.onOpen);
    expect(render(inputs({ provider: null })).sidebar.props.provider).toBeNull();
  });

  it("opens a result in the tab it asks for, and hands Projects and Settings to the latest openers", () => {
    const onProjects = vi.fn();
    const setSettingsSection = vi.fn();
    const setTabs = vi.fn();
    const shown = render(inputs({ onProjects, setSettingsSection, setTabs }));
    shown.sidebar.props.onOpen(target, "new");
    const opening = render(inputs({ onProjects, setSettingsSection, setTabs })).opening;
    expect(opening.target).toBe(target);
    expect(opening.how.current).toBe("new");
    shown.sidebar.props.onProjects();
    expect(onProjects).toHaveBeenCalledTimes(1);
    // A help result opens its Settings section, in the Settings tab.
    shown.sidebar.props.onOpenSettings?.("memory");
    expect(setSettingsSection).toHaveBeenCalledWith("memory");
    const update = setTabs.mock.calls[0]?.[0] as (tabs: typeof initialTabs) => typeof initialTabs;
    expect(update(initialTabs).active).toBe("settings");
    opening.setTarget(null);
  });

  it("keeps the tab a result is opening, or the tab on show once it opened", () => {
    const dispatch = vi.fn();
    const mainTabs = { dispatch, displayed: "chat-1" };
    const shown = render(inputs({ mainTabs }));
    shown.sidebar.props.onOpen(target);
    render(inputs({ mainTabs })).sidebar.props.onKeep?.();
    const pending = render(inputs({ mainTabs })).opening;
    expect(pending.how.current).toBe("keep");
    expect(dispatch).not.toHaveBeenCalled();

    pending.setTarget(null);
    render(inputs({ mainTabs }));
    render(inputs({ mainTabs })).sidebar.props.onKeep?.();
    expect(dispatch).toHaveBeenCalledWith({ type: "keep", id: "chat-1" });

    // With no tab on show (the default page), there is nothing to keep.
    const none = { dispatch: vi.fn(), displayed: undefined };
    render(inputs({ mainTabs: none })).sidebar.props.onKeep?.();
    expect(none.dispatch).not.toHaveBeenCalled();
  });
});

describe("the window's page tabs", () => {
  const hosted = () => {
    const show = vi.fn();
    const run = () =>
      harness.render(() => {
        const tabs = useMainAreaTabs(initialTabs);
        useShowSidebarPage(tabs, show);
        return tabs;
      });
    return { show, run };
  };

  it("never show Search or a page that opened it, and show the Search view instead", () => {
    const { show, run } = hosted();
    const first = run();
    expect(first.view).toBeUndefined();
    first.setTabs((current) => updateTabs(current, { type: "open", id: "inbox" }));
    const inbox = run();
    expect(inbox.tabs.active).toBe("inbox");
    expect(show).not.toHaveBeenCalled();
    for (const [index, id] of (["search", "rag"] as const).entries()) {
      inbox.setTabs((current) => updateTabs(current, { type: "open", id }));
      const asked = run();
      // The Main Tab Area keeps the Inbox, and the sidebar shows Search, each time it is asked.
      expect(asked.tabs).toBe(inbox.tabs);
      expect(asked.view).toBe("search");
      expect(show).toHaveBeenCalledTimes(index + 1);
      expect(show).toHaveBeenLastCalledWith("search");
      expect(run().tabs).toBe(inbox.tabs);
    }
    // Another page fills the area again.
    inbox.setTabs((current) => updateTabs(current, { type: "open", id: "usage" }));
    expect(run().tabs.active).toBe("usage");
    expect(show).toHaveBeenCalledTimes(2);
  });
});
