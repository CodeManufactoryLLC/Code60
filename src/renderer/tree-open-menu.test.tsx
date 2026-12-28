import { isValidElement, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AnchoredMenu } from "./anchored-menu.js";
import type { MenuActionItem } from "./menu-items.js";
import { useTreeOpenMenu } from "./tree-open-menu.js";
import type { TreeOpener } from "./tree-open-model.js";

type Slot = { value?: unknown; deps?: readonly unknown[] | undefined };
const hooks = vi.hoisted(() => ({ slots: [] as Slot[], index: 0, effects: [] as (() => void)[] }));
const slot = () => {
  hooks.slots[hooks.index] ??= {};
  return hooks.slots[hooks.index++] as Slot;
};
const changed = (before?: readonly unknown[], after?: readonly unknown[]) =>
  !before || !after || after.some((value, index) => !Object.is(value, before[index]));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const state = slot();
    if (!Object.hasOwn(state, "value")) state.value = initial;
    return [
      state.value,
      (update: unknown) => {
        state.value = typeof update === "function" ? update(state.value) : update;
      },
    ];
  },
  useRef: (value: unknown) => {
    const ref = slot();
    ref.value ??= { current: value };
    return ref.value;
  },
  useCallback: (callback: unknown, deps: readonly unknown[]) => {
    const memo = slot();
    if (changed(memo.deps, deps)) memo.value = callback;
    memo.deps = deps;
    return memo.value;
  },
  useEffect: (effect: () => void, deps: readonly unknown[]) => {
    const memo = slot();
    if (changed(memo.deps, deps)) hooks.effects.push(effect);
    memo.deps = deps;
  },
}));

beforeEach(() => {
  hooks.slots = [];
});

function useRender(opener: TreeOpener | undefined, onPreview?: (path: string) => void) {
  hooks.index = 0;
  hooks.effects = [];
  const result = useTreeOpenMenu(opener, onPreview);
  for (const effect of hooks.effects) effect();
  return result;
}

/** The parts the hook renders beside the tree: the row menu, and the question before running. */
function parts(node: unknown) {
  if (!isValidElement(node)) throw new Error("No fragment");
  const children = [(node as ReactElement<{ children: unknown }>).props.children].flat(2);
  const elements = children.filter(isValidElement) as ReactElement<Record<string, unknown>>[];
  const menu = elements.find((element) => element.type === AnchoredMenu);
  const asking = elements.find((element) => element.type !== AnchoredMenu);
  return {
    menu: menu as
      | ReactElement<{ items: MenuActionItem[]; label: string; onClose(): void }>
      | undefined,
    asking: asking as
      | ReactElement<{ asking: { runnable: string[]; answer(run: boolean): void } }>
      | undefined,
  };
}

const menuItems = (node: unknown) => {
  const { menu } = parts(node);
  if (!menu) throw new Error("No menu");
  return menu.props;
};
const noMenu = (node: unknown) => parts(node).menu === undefined;

function opener(change: Partial<TreeOpener> = {}): TreeOpener {
  return {
    openWith: true,
    apps: vi.fn().mockResolvedValue({
      apps: [{ id: "/Zed.app", name: "Zed" }],
      defaultApp: null,
      other: true,
    }),
    open: vi.fn().mockResolvedValue({ cancelled: false, app: "Zed", failures: [], runnable: [] }),
    fail: vi.fn(),
    ...change,
  };
}

describe("useTreeOpenMenu", () => {
  it("offers nothing without an opener", () => {
    const view = useRender(undefined);
    expect(view.selection).toBeUndefined();
    expect(view.onContextMenu).toBeUndefined();
    expect(view.onOpen).toBeUndefined();
    expect(noMenu(view.menu)).toBe(true);
  });

  it("opens a row menu, lists the apps for the row and opens the chosen one", async () => {
    const tree = opener();
    let view = useRender(tree);
    view.onContextMenu?.("a.txt", { x: 5, y: 6 });
    view = useRender(tree);
    expect(view.selection?.ids).toEqual(["a.txt"]);
    const loading = menuItems(view.menu);
    expect(loading.label).toBe("File actions");
    expect(loading.items[1]?.submenu?.[0]?.[0]?.label).toBe("Finding apps…");
    await vi.waitFor(() => {
      view = useRender(tree);
      expect(menuItems(view.menu).items[1]?.submenu?.[0]?.[0]?.label).toBe("Zed");
    });
    expect(tree.apps).toHaveBeenCalledWith(["a.txt"]);
    menuItems(view.menu).items[1]?.submenu?.[0]?.[0]?.run();
    view = useRender(tree);
    expect(noMenu(view.menu)).toBe(true);
    await vi.waitFor(() =>
      expect(tree.open).toHaveBeenCalledWith(["a.txt"], { kind: "app", id: "/Zed.app" }),
    );
  });

  it("acts on every selected row, and shows why apps could not be listed", async () => {
    const tree = opener({
      apps: vi.fn().mockRejectedValue(new Error("“b” was moved or deleted.")),
    });
    let view = useRender(tree);
    view.selection?.onChange(["a", "b"]);
    view = useRender(tree);
    view.onContextMenu?.("b", { x: 0, y: 0 });
    view = useRender(tree);
    expect(menuItems(view.menu).label).toBe("2 selected items");
    await vi.waitFor(() => {
      view = useRender(tree);
      expect(menuItems(view.menu).items[1]?.submenu?.[0]?.[0]?.label).toBe(
        "“b” was moved or deleted.",
      );
    });
    menuItems(view.menu).items[0]?.run();
    await vi.waitFor(() => expect(tree.open).toHaveBeenCalledWith(["a", "b"], { kind: "default" }));
    expect(useRender(tree).selection?.ids).toEqual(["a", "b"]);
  });

  it("offers Preview for one HTML file, where the page can show it", () => {
    const tree = opener({ openWith: false, preview: vi.fn() });
    const onPreview = vi.fn();
    const labels = (path: string, from = tree) => {
      useRender(from, onPreview).onContextMenu?.(path, { x: 0, y: 0 });
      return menuItems(useRender(from, onPreview).menu).items.map((item) => item.label);
    };
    expect(labels("a.txt")).toEqual(["Open"]);
    expect(labels("a.html", opener({ openWith: false }))).toEqual(["Open"]);
    expect(labels("site/a.html")).toEqual(["Open", "Preview"]);
    menuItems(useRender(tree, onPreview).menu).items[1]?.run();
    expect(onPreview).toHaveBeenCalledWith("site/a.html");
    expect(noMenu(useRender(tree, onPreview).menu)).toBe(true);
  });

  it("ignores an answer that comes after the menu closed, and opens on double-click", async () => {
    let answer: (value: unknown) => void = () => {};
    const tree = opener({
      apps: vi.fn(() => new Promise((resolve) => (answer = resolve))) as never,
    });
    let view = useRender(tree);
    view.onContextMenu?.("a", { x: 0, y: 0 });
    view = useRender(tree);
    menuItems(view.menu).onClose();
    answer({ apps: [], defaultApp: null, other: true });
    await Promise.resolve();
    expect(noMenu(useRender(tree).menu)).toBe(true);
    useRender(tree).onOpen?.("a");
    await vi.waitFor(() => expect(tree.open).toHaveBeenCalledWith(["a"], { kind: "default" }));
  });

  it("lists no apps on a computer without Open with, and closes when Open goes away", () => {
    const tree = opener({ openWith: false });
    let view = useRender(tree);
    view.onContextMenu?.("a", { x: 0, y: 0 });
    view = useRender(tree);
    expect(menuItems(view.menu).items.map((item) => item.label)).toEqual(["Open"]);
    expect(tree.apps).not.toHaveBeenCalled();
    useRender(undefined);
    expect(noMenu(useRender(tree).menu)).toBe(true);
  });

  it("asks before running a program, opens nothing on Cancel and opens after Run", async () => {
    const outcome = { cancelled: false, app: null, failures: [] };
    const open = vi
      .fn()
      .mockResolvedValueOnce({ ...outcome, runnable: ["run.sh"] })
      .mockResolvedValueOnce({ ...outcome, runnable: ["run.sh"] })
      .mockResolvedValueOnce({ ...outcome, runnable: [] });
    const tree = opener({ open });
    useRender(tree).onOpen?.("run.sh");
    let asking: ReturnType<typeof parts>["asking"];
    await vi.waitFor(() => {
      asking = parts(useRender(tree).menu).asking;
      expect(asking?.props.asking.runnable).toEqual(["run.sh"]);
    });
    asking?.props.asking.answer(false);
    expect(parts(useRender(tree).menu).asking).toBeUndefined();
    await Promise.resolve();
    expect(open).toHaveBeenCalledTimes(1);
    useRender(tree).onOpen?.("run.sh");
    await vi.waitFor(() => {
      asking = parts(useRender(tree).menu).asking;
      expect(asking).toBeDefined();
    });
    asking?.props.asking.answer(true);
    await vi.waitFor(() =>
      expect(open).toHaveBeenLastCalledWith(["run.sh"], { kind: "default" }, true),
    );
    expect(open).toHaveBeenCalledTimes(3);
  });
});
