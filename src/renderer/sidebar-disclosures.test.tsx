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
    onOpenChat: vi.fn(),
    onSettingsSectionSelect: vi.fn(),
    navigation: { busy: false },
    ...overrides,
  };
}

function tabList(overrides: Partial<ComponentProps<typeof PageTabBar>> = {}) {
  const props = shellProps(overrides);
  const shell = mount(PageTabBar, props);
  const list = find(
    shell.tree(),
    (element) => typeof element.type === "function" && element.type.name === "PageTabList",
  );
  return mount(list.type as (value: typeof props) => ReactNode, list.props as typeof props);
}

it("activates Chat through the top-level Chat button", () => {
  const onOpenChat = vi.fn();
  const view = tabList({ onOpenChat });
  click(view.tree(), "tab-chat");
  expect(onOpenChat).toHaveBeenCalledExactlyOnceWith();
});

it("selects Projects for itself, and Chats for Custom Assistants", () => {
  const view = tabList({ tabs: { ...initialTabs, active: "projects" } });
  const selected = (id: string) => byId(view.tree(), id).props["aria-selected"];
  expect(selected("tab-projects")).toBe(true);
  // No row expands as a group.
  expect(() =>
    find(
      view.tree(),
      (element) => typeof element.type === "function" && element.type.name === "NavigationSection",
    ),
  ).toThrow("Missing navigation element");

  view.render({ tabs: { ...initialTabs, active: "chat", requested: "custom-agents" } });
  expect(() => byId(view.tree(), "tab-custom-agents")).toThrow("Missing navigation element");
  expect(selected("tab-chat")).toBe(true);

  // A page the System page lists selects its row.
  view.render({ tabs: { ...initialTabs, active: "vector-search" } });
  expect(selected("tab-system")).toBe(true);

  // Settings marks its header icon instead.
  view.render({ tabs: { ...initialTabs, active: "prompts" } });
  expect(selected("tab-system")).toBe(false);

  view.render({ tabs: { ...initialTabs, active: "tables" } });
  expect(selected("tab-system")).toBe(true);
  expect(byId(view.tree(), "tab-system").props["aria-controls"]).toBe("panel-system");
});

it("opens the System page from its row", () => {
  const onSelect = vi.fn();
  const view = tabList({ onSelect });
  click(view.tree(), "tab-system");
  expect(onSelect).toHaveBeenCalledExactlyOnceWith("system");
});

it("opens the Settings page on its list from its icon in the header", () => {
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

it("opens Projects from its row", () => {
  const onSelect = vi.fn();
  click(tabList({ onSelect }).tree(), "tab-projects");
  expect(onSelect).toHaveBeenCalledExactlyOnceWith("projects");
});

it("opens Search from its icon in the header", () => {
  const onSelect = vi.fn();
  click(mount(PageTabBar, shellProps({ onSelect })).tree(), "tab-search");
  expect(onSelect).toHaveBeenCalledExactlyOnceWith("search");
});

it("marks the Settings icon for Providers, which has no row of its own", () => {
  const tabs = { ...initialTabs, active: "providers" } as const;
  expect(() => byId(tabList({ tabs }).tree(), "tab-providers")).toThrow(
    "Missing navigation element",
  );
  const shell = mount(PageTabBar, shellProps({ tabs }));
  expect(byId(shell.tree(), "tab-settings").props["aria-current"]).toBe("true");
});

it("leaves Left Arrow alone on every row, none of which has a parent", () => {
  const view = tabList();
  const press = (id: string) => {
    const event = { key: "ArrowLeft", preventDefault: vi.fn() };
    (byId(view.tree(), id).props.onKeyDown as (value: typeof event) => void)(event);
    return event.preventDefault;
  };
  // The rows have no parent, so the key keeps its default.
  expect(press("tab-projects")).not.toHaveBeenCalled();
  expect(press("tab-chat")).not.toHaveBeenCalled();
  expect(press("tab-system")).not.toHaveBeenCalled();
});

it("moves between rows with the arrow, Home and End keys", () => {
  const rows = new Map<string, { focus(): void; click(): void; getAttribute(): string | null }>();
  vi.stubGlobal("document", {
    getElementById: (id: string) => {
      if (!rows.has(id))
        rows.set(id, { focus: vi.fn(), click: vi.fn(), getAttribute: () => "false" });
      return rows.get(id);
    },
    querySelector: () => null,
  });
  const view = tabList({ database: "/db" });
  const press = (id: string, key: string) =>
    (byId(view.tree(), id).props.onKeyDown as (value: object) => void)({
      key,
      preventDefault: vi.fn(),
    });
  press("tab-system", "ArrowDown");
  expect(rows.get("tab-projects")?.focus).toHaveBeenCalledOnce();
  press("tab-projects", "ArrowUp");
  expect(rows.get("tab-system")?.focus).toHaveBeenCalledOnce();
  press("tab-projects", "End");
  expect(rows.get("tab-system")?.click).toHaveBeenCalledTimes(2);
  press("tab-system", "Home");
  expect(rows.get("tab-projects")?.click).toHaveBeenCalledTimes(2);
  press("tab-projects", "Tab");
  expect(rows.get("tab-projects")?.focus).toHaveBeenCalledTimes(2);
});
