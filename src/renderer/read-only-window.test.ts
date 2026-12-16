import { describe, expect, it, vi } from "vitest";
import {
  clientKeys,
  freezeShownPage,
  READ_ONLY_INTERACTIVE,
  READ_ONLY_NOTICE_CLASS,
  ReadOnlyWindow,
  readOnlyInputHandlers,
  readOnlyKeyBlocked,
  readOnlyNotice,
  shownView,
  takeControlLabel,
} from "./read-only-window.js";

const plain = { ctrlKey: false, metaKey: false, altKey: false };

describe("input in a read-only window", () => {
  it("lets focus movement, scrolling, copy and select-all through", () => {
    for (const key of ["Tab", "Shift", "ArrowDown", "PageUp", "Home", "End", "Meta"])
      expect(readOnlyKeyBlocked(key, plain)).toBe(false);
    expect(readOnlyKeyBlocked("c", { ...plain, metaKey: true })).toBe(false);
    expect(readOnlyKeyBlocked("A", { ...plain, ctrlKey: true })).toBe(false);
  });

  it("stops typing, activation keys and other shortcuts", () => {
    for (const key of ["a", "Enter", " ", "Escape", "Backspace", "Delete"])
      expect(readOnlyKeyBlocked(key, plain)).toBe(true);
    expect(readOnlyKeyBlocked("v", { ...plain, metaKey: true })).toBe(true);
    expect(readOnlyKeyBlocked("x", { ...plain, ctrlKey: true })).toBe(true);
    expect(readOnlyKeyBlocked("c", { ctrlKey: true, metaKey: false, altKey: true })).toBe(true);
  });

  it("treats every control that can act as interactive", () => {
    for (const selector of ["button", "a[href]", "input", "textarea", "select", "[role='tab']"])
      expect(READ_ONLY_INTERACTIVE.split(", ")).toContain(selector);
  });
});

/** A stand-in client that records whether it was frozen. */
const client = () => {
  const state = { frozen: false };
  return Object.assign(state, {
    freeze() {
      state.frozen = true;
    },
  });
};
const connection = { connected: true, epoch: 3 };

describe("the page a window keeps after losing control", () => {
  it("freezes and keeps only the page on screen", () => {
    const shown = client();
    const stale = client();
    expect(freezeShownPage(shown, stale, connection)).toBeNull();
    expect(stale.frozen).toBe(false);
    expect(freezeShownPage(undefined, shown, connection)).toBeNull();
    expect(freezeShownPage(shown, shown, connection)).toEqual({ client: shown, connection });
    expect(shown.frozen).toBe(true);
  });

  it("shows the live page, then the kept page read-only, then nothing", () => {
    const live = client();
    const kept = { client: client(), connection };
    const now = { connected: false, epoch: 4 };
    expect(shownView(live, now, kept, true)).toEqual({
      view: { client: live, connection: now },
      readOnly: false,
    });
    expect(shownView(undefined, now, kept, true)).toEqual({ view: kept, readOnly: true });
    // A forgotten session shows the connect screen, not a page from before.
    expect(shownView(undefined, now, kept, false)).toEqual({ view: undefined, readOnly: false });
    expect(shownView(undefined, now, null, true)).toEqual({ view: undefined, readOnly: false });
  });

  it("labels Take control until the transfer finishes", () => {
    expect(takeControlLabel(false, false)).toBe(readOnlyNotice.action);
    expect(takeControlLabel(true, false)).toBe(readOnlyNotice.busy);
    expect(takeControlLabel(false, true)).toBe(readOnlyNotice.busy);
  });

  it("keeps one key per client so a frozen page stays the same instance", () => {
    const key = clientKeys<object>();
    const first = {};
    const second = {};
    expect(key(first)).toBe(key(first));
    expect(key(second)).not.toBe(key(first));
  });
});

describe("read-only input handlers", () => {
  const event = (target: unknown, extra: { key?: string } = {}) => ({
    target,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    key: "",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...extra,
  });
  const control = {
    closest: (selector: string) => (selector === READ_ONLY_INTERACTIVE ? {} : null),
  };
  const text = { closest: () => null };

  it("stops clicks and presses on controls and lets other clicks through", () => {
    const refused = vi.fn();
    const handlers = readOnlyInputHandlers(refused);
    const onText = event(text);
    handlers.onClickCapture(onText);
    handlers.onMouseDownCapture(event(null));
    expect(onText.preventDefault).not.toHaveBeenCalled();
    expect(refused).not.toHaveBeenCalled();
    const onButton = event(control);
    handlers.onClickCapture(onButton);
    handlers.onMouseDownCapture(event(control));
    expect(onButton.preventDefault).toHaveBeenCalled();
    expect(onButton.stopPropagation).toHaveBeenCalled();
    expect(refused).toHaveBeenCalledTimes(2);
  });

  it("stops typing, pasting, dropping and submitting but not scrolling keys", () => {
    const refused = vi.fn();
    const handlers = readOnlyInputHandlers(refused);
    const scroll = event(text, { key: "PageDown" });
    handlers.onKeyDownCapture(scroll);
    expect(scroll.preventDefault).not.toHaveBeenCalled();
    handlers.onKeyDownCapture(event(text, { key: "x" }));
    for (const stop of [handlers.onPasteCapture, handlers.onDropCapture, handlers.onSubmitCapture])
      stop(event(text));
    expect(refused).toHaveBeenCalledTimes(4);
  });
});

describe("one window's read-only state", () => {
  /** A stand-in document that records capture listeners and the focused notice button. */
  const fakeRoot = () => {
    const listeners = new Map<string, (event: Event) => void>();
    const button = { focused: 0, focus: () => button.focused++ };
    return {
      listeners,
      button,
      addEventListener: (type: string, listener: (event: Event) => void, capture: boolean) => {
        expect(capture).toBe(true);
        listeners.set(type, listener);
      },
      removeEventListener: (type: string, listener: (event: Event) => void) => {
        if (listeners.get(type) === listener) listeners.delete(type);
      },
      querySelector: (selector: string) =>
        selector === `.${READ_ONLY_NOTICE_CLASS} button` ? button : null,
    };
  };
  const at = (selector: string | null) => ({
    target: { closest: (wanted: string) => (wanted === selector ? {} : null) },
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  });

  it("keeps the shown page after control is lost and forgets it with the session", () => {
    const changed = vi.fn();
    const window = new ReadOnlyWindow<ReturnType<typeof client>>(changed);
    const live = client();
    window.show(live);
    expect(window.view(live, connection, true)).toEqual({
      view: { client: live, connection },
      readOnly: false,
    });
    // A client that never showed its page leaves nothing to keep.
    window.controlLost(client());
    expect(window.view(undefined, connection, true).view).toBeUndefined();
    window.controlLost(live);
    expect(live.frozen).toBe(true);
    expect(window.view(undefined, { connected: false, epoch: 9 }, true)).toEqual({
      view: { client: live, connection },
      readOnly: true,
    });
    // A new session keeps the page until its own client shows.
    window.established(true);
    expect(window.view(undefined, connection, true).readOnly).toBe(true);
    const next = client();
    window.show(next);
    expect(window.view(undefined, connection, true).view).toBeUndefined();
    window.controlLost(next);
    window.established(false);
    expect(window.view(undefined, connection, true).view).toBeUndefined();
    expect(window.key(live)).not.toBe(window.key(next));
    expect(changed).toHaveBeenCalledTimes(7);
  });

  it("guards the document only while read-only and points refused input at Take control", () => {
    const changed = vi.fn();
    const window = new ReadOnlyWindow<ReturnType<typeof client>>(changed);
    const root = fakeRoot();
    window.guard(root, false)();
    expect(root.listeners.size).toBe(0);
    const release = window.guard(root, true);
    expect([...root.listeners.keys()].sort()).toEqual(
      ["click", "drop", "keydown", "mousedown", "paste", "submit"].sort(),
    );
    const click = root.listeners.get("click");
    const inNotice = at(`.${READ_ONLY_NOTICE_CLASS}`);
    click?.(inNotice as unknown as Event);
    expect(inNotice.preventDefault).not.toHaveBeenCalled();
    expect(window.attention).toBe(false);
    const onControl = at(READ_ONLY_INTERACTIVE);
    click?.(onControl as unknown as Event);
    expect(onControl.preventDefault).toHaveBeenCalled();
    expect(window.attention).toBe(true);
    expect(root.button.focused).toBe(1);
    expect(changed).toHaveBeenCalledTimes(1);
    window.established(true);
    expect(window.attention).toBe(false);
    release();
    expect(root.listeners.size).toBe(0);
  });
});
