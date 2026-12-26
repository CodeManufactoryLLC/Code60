import {
  type ComponentProps,
  type DependencyList,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageTabBar } from "./page-tabs.js";
import { initialTabs } from "./tabs.js";

type Slot = { value?: unknown; dependencies?: DependencyList | undefined };
type Hooks = { slots: Slot[]; index: number; dirty: boolean; effects: (() => unknown)[] };
const current = vi.hoisted(() => ({ hooks: undefined as Hooks | undefined }));
const next = () => {
  const hooks = current.hooks;
  if (!hooks) throw new Error("Missing hook scope");
  const index = hooks.index++;
  hooks.slots[index] ??= {};
  return { hooks, slot: hooks.slots[index] };
};
const changed = (before: DependencyList | undefined, after: DependencyList | undefined) =>
  !before ||
  !after ||
  before.length !== after.length ||
  after.some((value, index) => !Object.is(value, before[index]));

// Supporting lifecycle tests only. Real DOM, CSS and IPC are covered by the browser journey.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const { hooks, slot } = next();
    if (!Object.hasOwn(slot, "value"))
      slot.value = typeof initial === "function" ? initial() : initial;
    return [
      slot.value,
      (update: unknown) => {
        const value = typeof update === "function" ? update(slot.value) : update;
        if (!Object.is(value, slot.value)) {
          slot.value = value;
          hooks.dirty = true;
        }
      },
    ];
  },
  useRef: (value: unknown) => {
    const { slot } = next();
    slot.value ??= { current: value };
    return slot.value;
  },
  useMemo: (compute: () => unknown, dependencies: DependencyList) => {
    const { slot } = next();
    if (changed(slot.dependencies, dependencies)) slot.value = compute();
    slot.dependencies = dependencies;
    return slot.value;
  },
  useLayoutEffect: (effect: () => unknown, dependencies?: DependencyList) => {
    const { hooks, slot } = next();
    if (changed(slot.dependencies, dependencies)) hooks.effects.push(effect);
    slot.dependencies = dependencies;
  },
  useEffect: () => {},
  // No provider is mounted, so each context gives its default value.
  useContext: (context: { _currentValue: unknown }) => context._currentValue,
}));

function mount<Props>(component: (props: Props) => ReactNode, initial: Props) {
  const hooks: Hooks = { slots: [], index: 0, dirty: false, effects: [] };
  let props = initial;
  let tree: ReactNode;
  const render = (update: Partial<Props> = {}) => {
    props = { ...props, ...update };
    for (let pass = 0; pass < 20; pass++) {
      hooks.index = 0;
      hooks.dirty = false;
      hooks.effects = [];
      current.hooks = hooks;
      tree = component(props);
      for (const effect of hooks.effects) effect();
      if (!hooks.dirty) return tree;
    }
    throw new Error("Unsettled disclosure effects");
  };
  render();
  return { render, tree: () => tree };
}

type Element = ReactElement<Record<string, unknown>>;
function find(tree: ReactNode, match: (element: Element) => boolean): Element {
  function visit(node: ReactNode): Element | undefined {
    if (Array.isArray(node)) {
      for (const child of node) {
        const found = visit(child);
        if (found) return found;
      }
    }
    if (!isValidElement<Record<string, unknown>>(node)) return;
    if (match(node)) return node;
    return visit(node.props.children as ReactNode);
  }
  const result = visit(tree);
  if (!result) throw new Error("Missing navigation element");
  return result;
}
const byId = (tree: ReactNode, id: string) => find(tree, (element) => element.props.id === id);
function click(tree: ReactNode, id: string) {
  (byId(tree, id).props.onClick as () => void)();
}

beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: () => "true", setItem: vi.fn() });
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal("document", { getElementById: () => null, querySelector: () => null });
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
});
afterEach(() => {
  current.hooks = undefined;
  vi.unstubAllGlobals();
});

function shellProps(
  overrides: Partial<ComponentProps<typeof PageTabBar>> = {},
): ComponentProps<typeof PageTabBar> {
  return {
    theme: "system",
    onThemeChange: vi.fn(),
    database: "/db",
    tabs: { ...initialTabs, active: "settings" },
    settingsSection: null,
    onSelect: vi.fn(),
    onSettingsSectionSelect: vi.fn(),
    ...overrides,
  };
}

it("marks Projects in the Activity Bar while its view shows, and Settings for a page System used to list", () => {
  const view = mount(
    PageTabBar,
    shellProps({ tabs: { ...initialTabs, active: "projects" }, sidebarView: "projects" }),
  );
  const mark = (id: string) => byId(view.tree(), id).props["aria-current"];
  expect(mark("tab-projects")).toBe("page");
  expect(mark("tab-settings")).toBeUndefined();
  for (const active of ["vector-search", "tables", "usage", "prompts"] as const) {
    view.render(shellProps({ tabs: { ...initialTabs, active }, sidebarView: "chats" }));
    expect(mark("tab-projects")).toBeUndefined();
    expect(mark("tab-settings")).toBe("true");
  }
  // There is no row for Chats, System or Custom Assistants.
  for (const id of ["tab-chat", "tab-system", "tab-custom-agents"])
    expect(() => byId(view.tree(), id)).toThrow("Missing navigation element");
});

it("shows the Projects view from its Activity Bar icon without opening a page", () => {
  const onSelect = vi.fn();
  const onSidebarViewSelect = vi.fn();
  const view = mount(PageTabBar, shellProps({ onSelect, onSidebarViewSelect }));
  click(view.tree(), "tab-projects");
  expect(onSidebarViewSelect).toHaveBeenCalledWith("projects");
  expect(onSelect).not.toHaveBeenCalled();
  // Without a sidebar to show it in, the icon opens the Projects page.
  view.render(shellProps({ onSelect, onSidebarViewSelect: undefined }));
  click(view.tree(), "tab-projects");
  expect(onSelect).toHaveBeenCalledWith("projects");
});

it("opens the Settings page on its list from its icon in the activity bar", () => {
  const onSelect = vi.fn();
  const onSettingsSectionSelect = vi.fn();
  const view = mount(
    PageTabBar,
    shellProps({ onSelect, onSettingsSectionSelect, settingsSection: "appearance" }),
  );
  expect(byId(view.tree(), "tab-settings").props["aria-current"]).toBe("true");
  click(view.tree(), "tab-settings");
  expect(onSettingsSectionSelect).toHaveBeenCalledExactlyOnceWith(null);
  expect(onSelect).toHaveBeenCalledExactlyOnceWith("settings");
});

it("opens Projects from its icon in the activity bar", () => {
  const onSelect = vi.fn();
  click(mount(PageTabBar, shellProps({ onSelect })).tree(), "tab-projects");
  expect(onSelect).toHaveBeenCalledExactlyOnceWith("projects");
});

it("hides and shows the sidebar only from its panel button", () => {
  const onToggle = vi.fn();
  const view = mount(PageTabBar, shellProps({ sidebar: { hidden: false, onToggle } }));
  expect(byId(view.tree(), "navigation-dock-button").props["aria-label"]).toBe("Hide sidebar");
  click(view.tree(), "navigation-dock-button");
  expect(onToggle).toHaveBeenCalledOnce();
  // Choosing a page leaves it as it is.
  click(view.tree(), "tab-settings");
  click(view.tree(), "tab-projects");
  expect(onToggle).toHaveBeenCalledOnce();
});

it("opens Search from its icon in the header", () => {
  const onSelect = vi.fn();
  click(mount(PageTabBar, shellProps({ onSelect })).tree(), "tab-search");
  expect(onSelect).toHaveBeenCalledExactlyOnceWith("search");
});

it("marks the Settings icon for Providers, which has no icon of its own", () => {
  const tabs = { ...initialTabs, active: "providers" } as const;
  const shell = mount(PageTabBar, shellProps({ tabs }));
  expect(byId(shell.tree(), "tab-settings").props["aria-current"]).toBe("true");
});
