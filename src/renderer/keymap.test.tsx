import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyUserKeymap, parseKeys } from "../bridge/index.js";
import { commandDefinitions } from "./command-registry.js";
import {
  buildKeymap,
  deepActiveElement,
  desktopApp,
  formatRecording,
  isAppShortcut,
  PendingShortcut,
  pendingLabel,
  ShortcutListener,
  shortcutAria,
  shortcutLabel,
  shortcutPlatform,
  shortcutTitle,
  unavailableKeymapStore,
  usableBindings,
} from "./keymap.js";

const press = (key: string, extra: Partial<Parameters<typeof isAppShortcut>[1]> = {}) => ({
  key,
  code: "",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...extra,
});

describe("keymap", () => {
  const browser = buildKeymap(commandDefinitions, emptyUserKeymap, "mac", false);
  const desktop = buildKeymap(commandDefinitions, emptyUserKeymap, "other", true);

  it("carries definition rules onto bindings", () => {
    const show = usableBindings(browser, "shortcuts.show");
    expect(show.map((binding) => [binding.keys, binding.yieldToWidgets])).toEqual([
      ["Mod+/", true],
      ["?", true],
    ]);
    expect(usableBindings(browser, "conversation.next")[0]?.repeat).toBe(true);
  });

  it("labels the first shortcut that works here", () => {
    expect(shortcutLabel(browser, "palette.open")).toBe("⇧⌘P");
    expect(shortcutLabel(desktop, "palette.open")).toBe("Ctrl+Shift+P");
    expect(shortcutLabel(browser, "ask.toggle")).toBe("⌘K");
    expect(shortcutLabel(browser, "page.chat")).toBe("G then C");
    // Mod+N never reaches a browser page, so the browser shows C instead.
    expect(usableBindings(browser, "session.new").map((binding) => binding.keys)).toEqual(["C"]);
    expect(usableBindings(desktop, "session.new").map((binding) => binding.keys)).toEqual([
      "C",
      "Mod+N",
    ]);
    expect(shortcutLabel(browser, "project.poll")).toBeUndefined();
  });

  it("names shortcuts for assistive technology and tooltips", () => {
    expect(shortcutAria(browser, "palette.open")).toBe("Shift+Meta+P");
    expect(shortcutAria(browser, "ask.toggle")).toBe("Meta+K");
    expect(shortcutAria(desktop, "shortcuts.show")).toBe("Control+/ ?");
    expect(shortcutAria(browser, "page.chat")).toBeUndefined();
    expect(shortcutTitle(browser, "Commands", "palette.open")).toBe("Commands (⇧⌘P)");
    expect(shortcutTitle(browser, "Ask", "ask.toggle")).toBe("Ask (⌘K)");
    expect(shortcutTitle(browser, "Poll", "project.poll")).toBe("Poll");
  });

  it("follows user changes", () => {
    const changed = buildKeymap(
      commandDefinitions,
      { version: 1, bindings: [{ command: "palette.open", keys: ["Mod+P"] }] },
      "mac",
      false,
    );
    expect(shortcutLabel(changed, "palette.open")).toBe("⌘P");
    expect(changed.bindings.find((binding) => binding.command === "palette.open")?.source).toBe(
      "user",
    );
  });

  it("lets app command chords out of the terminal", () => {
    expect(isAppShortcut(browser, press("k", { metaKey: true }))).toBe(true);
    expect(isAppShortcut(browser, press("/", { metaKey: true }))).toBe(false);
    expect(isAppShortcut(browser, press("c"))).toBe(false);
    expect(isAppShortcut(browser, press("Shift", { shiftKey: true }))).toBe(false);
    expect(isAppShortcut(browser, press("n", { metaKey: true }))).toBe(false);
    expect(isAppShortcut(desktop, press("n", { ctrlKey: true }))).toBe(true);
    expect(isAppShortcut(desktop, press("`", { ctrlKey: true }))).toBe(true);
  });

  it("detects macOS and the desktop app", () => {
    expect(shortcutPlatform({ platform: "MacIntel" })).toBe("mac");
    expect(shortcutPlatform({ userAgentData: { platform: "macOS" } })).toBe("mac");
    expect(shortcutPlatform({ platform: "Win32" })).toBe("other");
    expect(shortcutPlatform({ platform: "Linux x86_64" })).toBe("other");
    expect(shortcutPlatform({ platform: "iPad" })).toBe("mac");
    // Only a name that starts with an Apple platform counts.
    expect(shortcutPlatform({ platform: "Linux on iPad emulator" })).toBe("other");
    expect(shortcutPlatform({})).toBe("other");
    expect(desktopApp({ userAgent: "Mozilla/5.0 Code60/1.0 Electron/39.0.0 Safari/537.36" })).toBe(
      true,
    );
    expect(desktopApp({ userAgent: "Mozilla/5.0 Chrome/140 Safari/537.36" })).toBe(false);
    expect(desktopApp({})).toBe(false);
  });

  it("shows recorded and pending keys", () => {
    const sequence = parseKeys("G C") ?? [];
    expect(formatRecording({ chords: [] }, "mac")).toBe("");
    expect(formatRecording({ chords: sequence }, "mac")).toBe("G then C");
    const [g] = sequence;
    if (!g) throw new Error("no chord");
    expect(pendingLabel(g, "mac")).toBe("G");
    expect(renderToStaticMarkup(<PendingShortcut chord={g} platform="mac" />)).toContain(
      'aria-label="G pressed, waiting for the next key"',
    );
    expect(renderToStaticMarkup(<PendingShortcut chord={undefined} platform="mac" />)).toBe(
      '<div class="pending-shortcut" role="status" aria-live="polite"></div>',
    );
  });

  it("follows focus into shadow roots", () => {
    const inner = { shadowRoot: null } as unknown as Element;
    const host = { shadowRoot: { activeElement: inner } } as unknown as Element;
    expect(deepActiveElement({ activeElement: host } as unknown as Document)).toBe(inner);
    expect(deepActiveElement({ activeElement: null } as unknown as Document)).toBeNull();
  });
});

describe("ShortcutListener", () => {
  const keymap = buildKeymap(commandDefinitions, emptyUserKeymap, "mac", false);
  function setup(focused: Element | null = null, modal = false) {
    const run = vi.fn();
    const pending: (string | undefined)[] = [];
    const listener = new ShortcutListener(
      "mac",
      () => ({ keymap, scopes: () => ["global"], run }),
      { focused: () => focused, modalOpen: () => modal },
      (chord) => pending.push(chord?.key),
    );
    return { listener, run, pending };
  }
  const event = (key: string, extra: Partial<KeyboardEvent> = {}) => {
    const value = {
      ...press(key),
      repeat: false,
      isComposing: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      ...extra,
    };
    return value as unknown as KeyboardEvent & {
      preventDefault: ReturnType<typeof vi.fn>;
    };
  };
  afterEach(() => vi.useRealTimers());

  it("runs a command and consumes only the keys it uses", () => {
    const { listener, run } = setup();
    const palette = event("p", { metaKey: true, shiftKey: true });
    listener.keydown(palette);
    expect(run).toHaveBeenCalledWith("palette.open", null);
    expect(palette.preventDefault).toHaveBeenCalled();
    listener.keydown(event("k", { metaKey: true }));
    expect(run).toHaveBeenCalledWith("ask.toggle", null);
    const other = event("j", { metaKey: true });
    listener.keydown(other);
    expect(other.preventDefault).not.toHaveBeenCalled();
  });

  it("shows the first key of a sequence until the next key or the timeout", () => {
    vi.useFakeTimers();
    const { listener, run, pending } = setup();
    listener.keydown(event("g"));
    listener.keydown(event("g"));
    expect(pending).toEqual(["g", "g"]);
    listener.keydown(event("c"));
    expect(run).toHaveBeenCalledWith("page.chat", null);
    expect(pending.at(-1)).toBeUndefined();

    listener.keydown(event("g"));
    vi.advanceTimersByTime(1_000);
    expect(pending.at(-1)).toBeUndefined();
    listener.keydown(event("g"));
    listener.keydown(event("x"));
    expect(pending.at(-1)).toBeUndefined();
    listener.keydown(event("g"));
    listener.dispose();
    expect(pending.at(-1)).toBeUndefined();
  });

  it("leaves keys to a recorder field and to open dialogs", () => {
    const recorder = { closest: () => ({}) } as unknown as Element;
    const recording = setup(recorder);
    recording.listener.keydown(event("k", { metaKey: true }));
    expect(recording.run).not.toHaveBeenCalled();
    const dialog = setup(null, true);
    dialog.listener.keydown(event("k", { metaKey: true }));
    expect(dialog.run).not.toHaveBeenCalled();
  });

  it("swallows a held key without repeating the command", () => {
    const { listener, run } = setup();
    const held = event("k", { metaKey: true, repeat: true });
    listener.keydown(held);
    expect(run).not.toHaveBeenCalled();
    expect(held.preventDefault).toHaveBeenCalled();
  });

  it("refuses to save outside the app shell", async () => {
    await expect(unavailableKeymapStore.save(emptyUserKeymap)).rejects.toThrow("cannot be saved");
    expect(unavailableKeymapStore.reload()).toBeUndefined();
  });
});
