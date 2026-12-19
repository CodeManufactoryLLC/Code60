import { describe, expect, it, vi } from "vitest";
import { emptyUserKeymap, type UserKeymap } from "../bridge/index.js";
import { commandDefinitions } from "./command-registry.js";
import { buildKeymap } from "./keymap.js";
import type { Command } from "./overlays.js";
import {
  createKeymapStore,
  createShortcutRunner,
  keymapDefinitions,
  keymapReadFailed,
  paletteCommandList,
  savedCommandsKey,
  shortcutScopes,
  toggleNavigation,
  watchKeymap,
} from "./shortcut-runner.js";

const keymap = buildKeymap(commandDefinitions, emptyUserKeymap, "mac", false);

/** A focused element inside an item row, or outside any. */
const focusOn = (item?: { kind: string; id: string }) => {
  const row = item && {
    getAttribute: (name: string) =>
      name === "data-command-item" ? item.kind : name === "data-command-item-id" ? item.id : null,
  };
  return {
    closest: () => row ?? null,
    getRootNode: () => ({}),
  } as unknown as Element;
};

describe("shortcutScopes", () => {
  it("orders the focused item, the chat, the page and everywhere", () => {
    expect(shortcutScopes(focusOn({ kind: "conversation", id: "c1" }), "chat")).toEqual([
      "item:conversation",
      "chat",
      "page:chat",
      "global",
    ]);
    expect(shortcutScopes(null, "home")).toEqual(["page:home", "global"]);
  });

  it("adds chat shortcuts inside the embedded Work Owner", () => {
    const composer = {
      closest: (selector: string) => (selector === ".specs-chat" ? {} : null),
      getRootNode: () => ({}),
    } as unknown as Element;
    expect(shortcutScopes(composer, "specs")).toEqual(["chat", "page:specs", "global"]);
  });

  it("adds the chat scope inside the Ask drawer on any page", () => {
    const inDrawer = {
      closest: (selector: string) => (selector === "#ask-drawer" ? {} : null),
      getRootNode: () => ({}),
    } as unknown as Element;
    expect(shortcutScopes(inDrawer, "home")).toEqual(["chat", "page:home", "global"]);
  });
});

describe("createShortcutRunner", () => {
  function setup(commands: Command[] = []) {
    const context = {
      commands,
      scopeOf: (command: string) =>
        command.startsWith("conversation.") ? ("item:conversation" as const) : ("global" as const),
      items: { run: vi.fn(() => false) },
      openPalette: vi.fn(),
      closeMenus: vi.fn(),
      notify: vi.fn(),
    };
    return { context, run: createShortcutRunner(context) };
  }

  it("opens the palette with the focused element", () => {
    const { context, run } = setup();
    const focused = focusOn();
    run("palette.open", focused);
    expect(context.openPalette).toHaveBeenCalledWith(focused);
  });

  it("inserts a saved Command in the open chat, or says to open one", () => {
    const { context, run } = setup();
    run("prompt.abc", null);
    expect(context.items.run).toHaveBeenCalledWith("composer", "active", "prompt.abc");
    expect(context.notify).toHaveBeenCalledWith("Open a chat to use this command.");
    context.items.run.mockReturnValue(true);
    context.notify.mockClear();
    run("prompt.abc", null);
    expect(context.notify).not.toHaveBeenCalled();
  });

  it("runs item letters on the focused item only", () => {
    const { context, run } = setup();
    run("conversation.rename", focusOn({ kind: "conversation", id: "c1" }));
    expect(context.items.run).toHaveBeenCalledWith("conversation", "c1", "conversation.rename");
    context.items.run.mockClear();
    run("conversation.rename", focusOn());
    expect(context.items.run).not.toHaveBeenCalled();
  });

  it("runs palette commands and explains disabled ones", () => {
    const go = vi.fn();
    const { context, run } = setup([
      { id: "page.home", label: "Home", group: "Pages", run: go },
      {
        id: "page.usage",
        label: "Usage",
        group: "Pages",
        disabled: true,
        reason: "Connect to a database first",
        run: go,
      },
      { id: "page.logs", label: "Logs", group: "Pages", disabled: true, run: go },
    ]);
    run("page.home", null);
    expect(context.closeMenus).toHaveBeenCalled();
    expect(go).toHaveBeenCalledTimes(1);
    run("page.usage", null);
    expect(context.notify).toHaveBeenCalledWith("Connect to a database first.");
    run("page.logs", null);
    run("page.missing", null);
    expect(go).toHaveBeenCalledTimes(1);
    expect(context.notify).toHaveBeenCalledTimes(1);
  });
});

describe("paletteCommandList", () => {
  it("puts the focused item's actions first and saved Commands last", () => {
    const action = { command: "conversation.rename", label: "Rename", run: () => {} };
    const command: Command = { id: "page.home", label: "Home", group: "Pages", run: () => {} };
    const list = paletteCommandList(
      { title: "Release notes", actions: [action] },
      [command],
      { title: "Chat", actions: [{ command: "prompt.x", label: "$review", run: () => {} }] },
      keymap,
    );
    expect(list.map((entry) => [entry.group, entry.label])).toEqual([
      ["Release notes", "Rename"],
      ["Pages", "Home"],
      ["Saved commands", "$review"],
    ]);
    expect(paletteCommandList(undefined, [command], undefined, keymap)).toEqual([command]);
  });
});

describe("saved Commands in the keymap", () => {
  it("adds bindable definitions that follow the Commands, not the snapshot", () => {
    const key = savedCommandsKey([{ id: "ABC-1", name: "review", title: "Review" }]);
    expect(key).toBe(savedCommandsKey([{ id: "ABC-1", name: "review", title: "Review" }]));
    const definitions = keymapDefinitions(key);
    expect(definitions).toHaveLength(commandDefinitions.length + 1);
    expect(definitions.at(-1)?.command).toBe("prompt.abc-1");
  });
});

describe("watchKeymap", () => {
  const changed: UserKeymap = {
    version: 1,
    bindings: [{ command: "palette.open", keys: ["Mod+P"] }],
  };
  const target = () => {
    const listeners = new Set<() => void>();
    return {
      listeners,
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    } as unknown as Pick<Window, "addEventListener" | "removeEventListener"> & {
      listeners: Set<() => void>;
    };
  };

  it("reads now and on focus, and stops after cleanup", async () => {
    const window = target();
    const read = vi.fn().mockResolvedValue(changed);
    const loaded = vi.fn();
    const stop = watchKeymap({ read, target: window, loaded, failed: vi.fn() });
    await vi.waitFor(() => expect(loaded).toHaveBeenCalledWith(changed));
    for (const listener of window.listeners) listener();
    await vi.waitFor(() => expect(loaded).toHaveBeenCalledTimes(2));
    stop();
    expect(window.listeners.size).toBe(0);
  });

  it("reports a failed read, and nothing after cleanup", async () => {
    const failed = vi.fn();
    watchKeymap({
      read: () => Promise.reject(new Error("offline")),
      target: target(),
      loaded: vi.fn(),
      failed,
    });
    await vi.waitFor(() => expect(failed).toHaveBeenCalled());
    let resolve: (value: UserKeymap) => void = () => {};
    let reject: (cause: Error) => void = () => {};
    const loaded = vi.fn();
    const late = vi.fn();
    const stopLoad = watchKeymap({
      read: () => new Promise((done) => (resolve = done)),
      target: target(),
      loaded,
      failed: late,
    });
    const stopFail = watchKeymap({
      read: () => new Promise((_, fail) => (reject = fail)),
      target: target(),
      loaded,
      failed: late,
    });
    stopLoad();
    stopFail();
    resolve(changed);
    reject(new Error("late"));
    await Promise.resolve();
    await Promise.resolve();
    expect(loaded).not.toHaveBeenCalled();
    expect(late).not.toHaveBeenCalled();
  });

  it("keeps a loaded keymap after a later failure", () => {
    const loaded = { loaded: true, error: null };
    expect(keymapReadFailed(loaded)).toBe(loaded);
    expect(keymapReadFailed({ loaded: false, error: null })).toEqual({
      loaded: false,
      error: "Could not load keyboard shortcuts.",
    });
  });
});

describe("createKeymapStore", () => {
  it("applies a keymap only after it is saved, and retries reads", async () => {
    const persist = vi.fn().mockResolvedValue(undefined);
    const apply = vi.fn();
    const retry = vi.fn();
    const store = createKeymapStore({ loaded: true, error: null }, persist, apply, retry);
    await store.save(emptyUserKeymap);
    expect(persist).toHaveBeenCalledWith(emptyUserKeymap);
    expect(apply).toHaveBeenCalledWith(emptyUserKeymap);
    store.reload();
    expect(retry).toHaveBeenCalled();
    persist.mockRejectedValueOnce(new Error("disk full"));
    apply.mockClear();
    await expect(store.save(emptyUserKeymap)).rejects.toThrow("disk full");
    expect(apply).not.toHaveBeenCalled();
  });
});

describe("toggleNavigation", () => {
  function page(focusInside: boolean) {
    const tab = { focus: vi.fn() };
    const button = { focus: vi.fn() };
    const sidebar = { contains: () => focusInside, querySelector: () => tab };
    return {
      tab,
      button,
      document: {
        activeElement: null,
        getElementById: (id: string) =>
          (id === "navigation-sidebar" ? sidebar : button) as unknown as HTMLElement,
      },
    };
  }

  it("opens and moves focus into the navigation", () => {
    const { tab, document } = page(false);
    const setOpen = vi.fn();
    toggleNavigation(false, setOpen, document, (callback) => callback());
    expect(setOpen).toHaveBeenCalledWith(true);
    expect(tab.focus).toHaveBeenCalled();
  });

  it("closes and returns focus to the menu button when it was inside", () => {
    const inside = page(true);
    const setOpen = vi.fn();
    toggleNavigation(true, setOpen, inside.document, () => {});
    expect(setOpen).toHaveBeenCalledWith(false);
    expect(inside.button.focus).toHaveBeenCalled();
    const outside = page(false);
    toggleNavigation(true, setOpen, outside.document, () => {});
    expect(outside.button.focus).not.toHaveBeenCalled();
  });
});
