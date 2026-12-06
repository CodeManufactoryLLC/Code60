import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyUserKeymap, type UserKeymap } from "../bridge/index.js";
import { commandDefinitions } from "./command-registry.js";
import { buildKeymap, type Keymap, type KeymapStore } from "./keymap.js";

type Slot = { value?: unknown; dependencies?: readonly unknown[] | undefined };
const current = vi.hoisted(() => {
  const state = {
    slots: [] as Slot[],
    index: 0,
    keymap: undefined as unknown,
    store: undefined as unknown,
    /** The next hook's slot, in call order. */
    slot(): Slot {
      const index = state.index++;
      state.slots[index] ??= {};
      return state.slots[index] as Slot;
    },
  };
  return state;
});
const changed = (before?: readonly unknown[], after?: readonly unknown[]) =>
  !before || !after || after.some((value, index) => !Object.is(value, before[index]));

// Supporting tests for the page's handlers. The browser journey covers real focus and files.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useId: () => "ks",
  useState: (initial: unknown) => {
    const slot = current.slot();
    if (!Object.hasOwn(slot, "value"))
      slot.value = typeof initial === "function" ? initial() : initial;
    return [
      slot.value,
      (update: unknown) => {
        slot.value = typeof update === "function" ? update(slot.value) : update;
      },
    ];
  },
  useRef: (value: unknown) => {
    const slot = current.slot();
    slot.value ??= { current: value };
    return slot.value;
  },
  useMemo: (compute: () => unknown, dependencies: readonly unknown[]) => {
    const slot = current.slot();
    if (changed(slot.dependencies, dependencies)) slot.value = compute();
    slot.dependencies = dependencies;
    return slot.value;
  },
}));
vi.mock("./keymap.js", async (original) => ({
  ...(await original<typeof import("./keymap.js")>()),
  useKeymap: () => current.keymap,
  useKeymapStore: () => current.store,
}));

const { KeyboardShortcutsSettings } = await import("./keyboard-shortcuts-settings.js");

type Element = ReactElement<Record<string, unknown>>;
function all(tree: ReactNode, match: (element: Element) => boolean): Element[] {
  const found: Element[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (!isValidElement<Record<string, unknown>>(node)) return;
    if (match(node)) found.push(node);
    visit(node.props.children);
    visit(node.props.footer);
  };
  visit(tree);
  return found;
}
function one(tree: ReactNode, match: (element: Element) => boolean): Element {
  const [element] = all(tree, match);
  if (!element) throw new Error("Missing element");
  return element;
}
const labelled = (label: string) => (element: Element) => element.props["aria-label"] === label;
const text = (value: string) => (element: Element) => element.props.children === value;

const press = (key: string, extra: Record<string, boolean> = {}) => ({
  nativeEvent: {
    key,
    code: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...extra,
  },
  preventDefault: vi.fn(),
});

function page(user: UserKeymap = emptyUserKeymap, store: Partial<KeymapStore> = {}) {
  current.slots = [];
  current.keymap = buildKeymap(commandDefinitions, user, "mac", false) satisfies Keymap;
  const save = vi.fn((_: UserKeymap) => Promise.resolve());
  current.store = { loaded: true, error: null, save, reload: vi.fn(), ...store };
  const render = () => {
    current.index = 0;
    return KeyboardShortcutsSettings() as ReactNode;
  };
  return { render, save, store: current.store as KeymapStore };
}
const run = (element: Element) =>
  (element.props.onClick ?? element.props.onChange) as (...values: unknown[]) => void;

let focus: ReturnType<typeof vi.fn>;
beforeEach(() => {
  focus = vi.fn();
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => callback());
  vi.stubGlobal("document", {
    getElementById: () => ({ focus }),
    createElement: () => ({ click: vi.fn(), remove: vi.fn() }),
    body: { appendChild: vi.fn() },
  });
  vi.stubGlobal("URL", { createObjectURL: () => "blob:x", revokeObjectURL: vi.fn() });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Keyboard Shortcuts settings handlers", () => {
  it("records new keys for a command and saves them", async () => {
    const { render, save } = page();
    run(one(render(), labelled("Change Poll project data")))();
    const recorder = () => one(render(), labelled("New keys for Poll project data"));
    const keys = recorder().props.onKeyDown as (event: ReturnType<typeof press>) => void;
    const ignored = press("Tab");
    keys(ignored);
    expect(ignored.preventDefault).not.toHaveBeenCalled();
    keys(press("p", { metaKey: true, shiftKey: true }));
    (recorder().props.onKeyDown as typeof keys)(press("Enter"));
    expect(save).toHaveBeenCalledWith({
      version: 1,
      bindings: [{ command: "project.poll", keys: ["Mod+Shift+P"] }],
    });
    await vi.waitFor(() =>
      expect(all(render(), text("Poll project data is now ⇧⌘P."))).toHaveLength(1),
    );
    const tree = render();
    expect(all(tree, labelled("New keys for Poll project data"))).toHaveLength(0);
    expect(all(tree, text("Poll project data is now ⇧⌘P."))).toHaveLength(1);
  });

  it("cancels recording with Escape and returns focus to Change", () => {
    const { render, save } = page();
    run(one(render(), labelled("Change Poll project data")))();
    (
      one(render(), labelled("New keys for Poll project data")).props.onKeyDown as (
        event: ReturnType<typeof press>,
      ) => void
    )(press("Escape"));
    expect(all(render(), labelled("New keys for Poll project data"))).toHaveLength(0);
    expect(focus).toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("asks before taking keys from another command, then replaces or cancels", async () => {
    const { render, save } = page();
    const clash = () => {
      run(one(render(), labelled("Change Poll project data")))();
      const keys = () =>
        one(render(), labelled("New keys for Poll project data")).props.onKeyDown as (
          event: ReturnType<typeof press>,
        ) => void;
      keys()(press("b", { metaKey: true }));
      keys()(press("Enter"));
      // Keys are ignored while the clash waits for an answer.
      keys()(press("x"));
    };
    clash();
    expect(all(render(), text("⌘B is used by Toggle product navigation."))).toHaveLength(1);
    run(one(render(), text("Cancel")))();
    expect(all(render(), labelled("New keys for Poll project data"))).toHaveLength(0);
    clash();
    run(one(render(), text("Replace")))();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        bindings: expect.arrayContaining([
          { command: "project.poll", keys: ["Mod+B"] },
          { command: "navigation.toggle", keys: [] },
        ]),
      }),
    );
    await vi.waitFor(() =>
      expect(all(render(), text("Poll project data is now ⌘B."))).toHaveLength(1),
    );
  });

  it("removes and resets a command's keys", () => {
    const { render, save } = page({
      version: 1,
      bindings: [{ command: "palette.open", keys: ["Mod+P"] }],
    });
    run(one(render(), labelled("Remove Open command palette")))();
    expect(save).toHaveBeenLastCalledWith({
      version: 1,
      bindings: [{ command: "palette.open", keys: [] }],
    });
    run(one(render(), labelled("Reset Open command palette")))();
    expect(save).toHaveBeenLastCalledWith(emptyUserKeymap);
  });

  it("says when a save fails", async () => {
    const { render } = page(emptyUserKeymap, {
      save: () => Promise.reject(new Error("offline")),
    });
    run(one(render(), labelled("Remove Open command palette")))();
    await vi.waitFor(() => {
      expect(
        all(
          render(),
          (element) => element.props.message === "Could not save shortcuts. Try again.",
        ),
      ).toHaveLength(1);
    });
  });

  it("searches by name or by recorded keys", () => {
    const { render } = page();
    const search = () => one(render(), (element) => element.props.labelText === "Search shortcuts");
    (search().props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: "zzz" },
    });
    expect(all(render(), text("No commands match."))).toHaveLength(1);
    (search().props.onClear as () => void)();
    expect(all(render(), text("No commands match."))).toHaveLength(0);

    const toggle = () => one(render(), (element) => element.props.labelText === "Record keys");
    (toggle().props.onChange as (on: boolean) => void)(true);
    expect(focus).toHaveBeenCalled();
    const keys = () =>
      one(render(), (element) => element.props.id === "ks-keys").props.onKeyDown as (
        event: ReturnType<typeof press>,
      ) => void;
    keys()(press("Enter"));
    keys()(press("g"));
    expect(one(render(), (element) => element.props.id === "ks-keys").props.value).toBe("G");
    keys()(press("Escape"));
    expect(all(render(), (element) => element.props.id === "ks-keys")).toHaveLength(0);
    (toggle().props.onChange as (on: boolean) => void)(false);
  });

  it("imports, exports and resets everything from the header", async () => {
    const { render, save } = page({
      version: 1,
      bindings: [{ command: "palette.open", keys: ["Mod+P"] }],
    });
    const action = (id: string) =>
      (
        one(render(), (element) => Array.isArray(element.props.actions)).props.actions as {
          id: string;
          run(): void;
        }[]
      )
        .find((entry) => entry.id === id)
        ?.run();
    action("import");
    vi.useFakeTimers();
    action("export");
    vi.runAllTimers();
    vi.useRealTimers();

    const input = () =>
      one(render(), (element) => element.props.type === "file").props.onChange as (event: {
        target: { files: { text(): Promise<string> }[]; value: string };
      }) => void;
    const choose = (text: () => Promise<string>) =>
      input()({ target: { files: [{ text }], value: "x" } });
    choose(() => Promise.resolve("not json"));
    await vi.waitFor(() => {
      expect(
        all(
          render(),
          (element) =>
            element.props.message === "Could not import shortcuts. The file is not JSON.",
        ),
      ).toHaveLength(1);
    });
    choose(() => Promise.reject(new Error("unreadable")));
    await vi.waitFor(() => {
      expect(
        all(
          render(),
          (element) =>
            element.props.message === "Could not import shortcuts. The file could not be read.",
        ),
      ).toHaveLength(1);
    });
    choose(() => Promise.resolve('{"version":1,"bindings":[]}'));
    expect(input()({ target: { files: [], value: "" } })).toBeUndefined();
    await vi.waitFor(() => {
      expect(save).toHaveBeenLastCalledWith(emptyUserKeymap);
    });

    action("reset-all");
    const dialog = () => one(render(), (element) => element.props.title === "Reset all shortcuts?");
    (dialog().props.onClose as () => void)();
    expect(all(render(), (element) => element.props.title === "Reset all shortcuts?")).toHaveLength(
      0,
    );
    action("reset-all");
    run(one(render(), text("Cancel")))();
    action("reset-all");
    save.mockClear();
    run(
      all(render(), text("Reset All Shortcuts")).find(
        (element) => element.props.className === "destructive",
      ) as Element,
    )();
    expect(save).toHaveBeenCalledWith(emptyUserKeymap);
    await vi.waitFor(() =>
      expect(all(render(), text("All shortcuts are back to their defaults."))).toHaveLength(1),
    );
  });

  it("offers a retry when the shortcuts could not be read", () => {
    const { render, store } = page(emptyUserKeymap, {
      loaded: false,
      error: "Could not load keyboard shortcuts.",
    });
    const notice = one(render(), (element) => element.props.message === store.error);
    expect((notice.props.action as { onClick: unknown }).onClick).toBe(store.reload);
  });
});
