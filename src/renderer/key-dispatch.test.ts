import { describe, expect, it } from "vitest";
import { type KeyScope, parseKeys } from "../bridge/index.js";
import {
  type DispatchBinding,
  type FocusTarget,
  focusKind,
  type KeyContext,
  KeyDispatcher,
  type KeyEventInput,
} from "./key-dispatch.js";

const binding = (
  command: string,
  keys: string,
  scope: KeyScope = "global",
  extra: Partial<DispatchBinding> = {},
): DispatchBinding => ({
  command,
  keys,
  scope,
  sequence: parseKeys(keys) ?? [],
  source: "default",
  ...extra,
});

const bindings: DispatchBinding[] = [
  binding("palette.open", "Mod+K"),
  binding("shortcuts.show", "Mod+/", "global", { yieldToWidgets: true }),
  binding("shortcuts.show", "?"),
  binding("page.chat", "G C"),
  binding("page.home", "G H"),
  binding("session.new", "C"),
  binding("conversation.rename", "R", "item:conversation"),
  binding("conversation.next", "Mod+Alt+ArrowDown", "global", { repeat: true }),
  binding("turn.stop", "Mod+.", "chat"),
];

const key = (value: string, extra: Partial<KeyEventInput> = {}): KeyEventInput => ({
  key: value,
  code: "",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  repeat: false,
  isComposing: false,
  ...extra,
});
const idle: KeyContext = { scopes: ["global"], focus: null, modal: false };

function dispatcher(start = 0) {
  let now = start;
  const instance = new KeyDispatcher("mac", () => now);
  return {
    instance,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("KeyDispatcher", () => {
  it("runs single chords and ignores unbound keys and lone modifiers", () => {
    const { instance } = dispatcher();
    expect(instance.handle(key("k", { metaKey: true }), idle, bindings)).toEqual({
      type: "run",
      command: "palette.open",
    });
    expect(instance.handle(key("j", { metaKey: true }), idle, bindings).type).toBe("none");
    expect(instance.handle(key("Meta", { metaKey: true }), idle, bindings).type).toBe("none");
    expect(instance.handle(key("?", { shiftKey: true }), idle, bindings)).toEqual({
      type: "run",
      command: "shortcuts.show",
    });
  });

  it("completes a sequence within the timeout and expires after it", () => {
    const { instance, advance } = dispatcher();
    const first = instance.handle(key("g"), idle, bindings);
    expect(first).toMatchObject({ type: "pending", chord: { key: "g" } });
    expect(instance.pendingChord()?.key).toBe("g");
    advance(900);
    expect(instance.handle(key("c"), idle, bindings)).toEqual({
      type: "run",
      command: "page.chat",
    });
    expect(instance.pendingChord()).toBeUndefined();

    instance.handle(key("g"), idle, bindings);
    advance(1001);
    expect(instance.pendingChord()).toBeUndefined();
    // The C after an expired G is a fresh key: New agent session, not Chat.
    expect(instance.handle(key("c"), idle, bindings)).toEqual({
      type: "run",
      command: "session.new",
    });
  });

  it("cancels on Escape and reads any other key afresh", () => {
    const { instance } = dispatcher();
    instance.handle(key("g"), idle, bindings);
    expect(instance.handle(key("Escape"), idle, bindings)).toEqual({ type: "cancelled" });
    expect(instance.pendingChord()).toBeUndefined();
    instance.handle(key("g"), idle, bindings);
    expect(instance.handle(key("k", { metaKey: true }), idle, bindings)).toEqual({
      type: "run",
      command: "palette.open",
    });
    instance.handle(key("g"), idle, bindings);
    expect(instance.handle(key("x"), idle, bindings).type).toBe("none");
    instance.cancel();
    expect(instance.pendingChord()).toBeUndefined();
  });

  it("lets typing win in text fields but keeps command chords", () => {
    const { instance } = dispatcher();
    const text: KeyContext = { ...idle, focus: "text" };
    expect(instance.handle(key("g"), text, bindings).type).toBe("none");
    expect(instance.handle(key("c"), text, bindings).type).toBe("none");
    expect(instance.handle(key("?", { shiftKey: true }), text, bindings).type).toBe("none");
    expect(instance.handle(key("k", { metaKey: true }), text, bindings)).toEqual({
      type: "run",
      command: "palette.open",
    });
    expect(instance.handle(key("/", { metaKey: true }), text, bindings).type).toBe("run");
  });

  it("leaves chords that editors and terminals use to them", () => {
    const { instance } = dispatcher();
    const widget: KeyContext = { ...idle, focus: "widget" };
    expect(instance.handle(key("/", { metaKey: true }), widget, bindings).type).toBe("none");
    expect(instance.handle(key("k", { metaKey: true }), widget, bindings).type).toBe("run");
  });

  it("gives a focused item its letters, even inside a list", () => {
    const { instance } = dispatcher();
    const row: KeyContext = {
      scopes: ["item:conversation", "global"],
      focus: "list",
      modal: false,
    };
    expect(instance.handle(key("r"), row, bindings)).toEqual({
      type: "run",
      command: "conversation.rename",
    });
    expect(instance.handle(key("c"), row, bindings).type).toBe("none");
    expect(instance.handle(key("r"), idle, bindings).type).toBe("none");
  });

  it("prefers the most specific scope and implies global", () => {
    const { instance } = dispatcher();
    const shadowed = [...bindings, binding("conversation.archive", "C", "item:conversation")];
    expect(
      instance.handle(
        key("c"),
        { scopes: ["item:conversation"], focus: null, modal: false },
        shadowed,
      ),
    ).toEqual({ type: "run", command: "conversation.archive" });
    expect(instance.handle(key(".", { metaKey: true }), idle, bindings).type).toBe("none");
    expect(
      instance.handle(key(".", { metaKey: true }), { ...idle, scopes: ["chat"] }, bindings),
    ).toEqual({ type: "run", command: "turn.stop" });
  });

  it("lets a person's own binding beat a default on the same keys in one scope", () => {
    const { instance } = dispatcher();
    const ask = binding("ask.toggle", "Mod+K");
    const mine = binding("page.search", "Mod+K", "global", { source: "user" });
    const command = { metaKey: true };
    expect(instance.handle(key("k", command), idle, [ask, mine])).toEqual({
      type: "run",
      command: "page.search",
    });
    expect(instance.handle(key("k", command), idle, [mine, ask])).toEqual({
      type: "run",
      command: "page.search",
    });
    // A more specific scope still wins over a person's global binding.
    const item = binding("conversation.archive", "Mod+K", "item:conversation");
    expect(
      instance.handle(key("k", command), { ...idle, scopes: ["item:conversation"] }, [mine, item]),
    ).toEqual({ type: "run", command: "conversation.archive" });
  });

  it("lets a single key hide the sequences it begins in the same scope", () => {
    const { instance } = dispatcher();
    const hidden = [...bindings, binding("future.g", "G")];
    expect(instance.handle(key("g"), idle, hidden)).toEqual({ type: "run", command: "future.g" });
  });

  it("does nothing while a dialog is open or text is being composed", () => {
    const { instance } = dispatcher();
    instance.handle(key("g"), idle, bindings);
    expect(
      instance.handle(key("k", { metaKey: true }), { ...idle, modal: true }, bindings).type,
    ).toBe("none");
    expect(instance.pendingChord()).toBeUndefined();
    instance.handle(key("g"), idle, bindings);
    expect(instance.handle(key("c", { isComposing: true }), idle, bindings).type).toBe("none");
    expect(instance.pendingChord()).toBeUndefined();
  });

  it("repeats only commands that allow it", () => {
    const { instance } = dispatcher();
    expect(instance.handle(key("k", { metaKey: true, repeat: true }), idle, bindings)).toEqual({
      type: "held",
      command: "palette.open",
    });
    expect(
      instance.handle(
        key("ArrowDown", { metaKey: true, altKey: true, repeat: true }),
        idle,
        bindings,
      ),
    ).toEqual({ type: "run", command: "conversation.next" });
    expect(instance.handle(key("g", { repeat: true }), idle, bindings).type).toBe("none");
  });

  it("skips malformed bindings", () => {
    const { instance } = dispatcher();
    const broken = [{ ...binding("broken.one", "Mod+K"), sequence: [] }];
    expect(instance.handle(key("k", { metaKey: true }), idle, broken).type).toBe("none");
  });

  it("uses the default clock", () => {
    const instance = new KeyDispatcher("other");
    expect(instance.handle(key("k", { ctrlKey: true }), idle, bindings).type).toBe("run");
    expect(instance.handle(key("g"), idle, bindings).type).toBe("pending");
  });
});

const target = (
  tagName: string,
  extra: Partial<FocusTarget> & { matches?: string[] } = {},
): FocusTarget => ({
  tagName,
  ...extra,
  closest: (selector: string) =>
    (extra.matches ?? []).some((match) => selector.includes(match)) ? {} : null,
});

describe("focusKind", () => {
  it("classifies text entry, editors, lists and everything else", () => {
    expect(focusKind(null)).toBeNull();
    expect(focusKind(target("TEXTAREA"))).toBe("text");
    expect(focusKind(target("SELECT"))).toBe("text");
    expect(focusKind(target("INPUT"))).toBe("text");
    expect(focusKind(target("INPUT", { type: "search" }))).toBe("text");
    expect(focusKind(target("INPUT", { type: "checkbox" }))).toBeNull();
    expect(focusKind(target("DIV", { isContentEditable: true }))).toBe("text");
    expect(focusKind(target("TEXTAREA", { matches: [".xterm"] }))).toBe("widget");
    expect(focusKind(target("DIV", { matches: [".monaco-editor"] }))).toBe("widget");
    expect(focusKind(target("LI", { matches: ['[role="menu"]'] }))).toBe("list");
    expect(focusKind(target("BUTTON"))).toBeNull();
  });
});
