import { describe, expect, it } from "vitest";
import {
  ariaKeys,
  type Chord,
  canonicalKeys,
  chordMatches,
  commandChord,
  emptyUserKeymap,
  formatKeys,
  type KeyPress,
  keysText,
  parseKeys,
  parseUserKeymap,
  pressedChord,
  resolveKeymap,
  withCommandKeys,
} from "./keybindings.js";

const press = (key: string, extra: Partial<KeyPress> = {}): KeyPress => ({
  key,
  code: "",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...extra,
});
const chord = (text: string): Chord => {
  const sequence = parseKeys(text);
  if (sequence?.length !== 1 || !sequence[0]) throw new Error(`not one chord: ${text}`);
  return sequence[0];
};

describe("parseKeys and keysText", () => {
  it("round-trips canonical text", () => {
    for (const text of ["Mod+K", "Mod+,", "Mod+Shift+F", "G C", "?", "Ctrl+`", "Mod+Alt+ArrowUp"])
      expect(keysText(parseKeys(text) ?? [])).toBe(text);
  });

  it("accepts aliases and case, and writes them canonically", () => {
    expect(canonicalKeys("shift+mod+f")).toBe("Mod+Shift+F");
    expect(canonicalKeys("CmdOrCtrl+Option+up")).toBe("Mod+Alt+ArrowUp");
    expect(canonicalKeys("g c")).toBe("G C");
    expect(canonicalKeys("Control+esc")).toBe("Ctrl+Escape");
    expect(canonicalKeys("Mod+space")).toBe("Mod+Space");
  });

  it("rejects malformed text", () => {
    for (const text of [
      "",
      " Mod+K",
      "Mod+",
      "Mod+Mod+K",
      "Hyper+K",
      "G C D",
      "Mod+Plus",
      "Shift+?",
      "Mod+K  G",
      "é",
      "x".repeat(65),
    ])
      expect(parseKeys(text), text).toBeUndefined();
  });
});

describe("formatKeys and ariaKeys", () => {
  it("uses macOS glyphs in Apple's order", () => {
    expect(formatKeys(parseKeys("Mod+Shift+F") ?? [], "mac")).toBe("⇧⌘F");
    expect(formatKeys(parseKeys("Ctrl+Alt+ArrowDown") ?? [], "mac")).toBe("⌃⌥↓");
    expect(formatKeys(parseKeys("Mod+,") ?? [], "mac")).toBe("⌘,");
  });

  it("spells modifiers elsewhere, with Mod as Ctrl", () => {
    expect(formatKeys(parseKeys("Mod+Shift+F") ?? [], "other")).toBe("Ctrl+Shift+F");
    expect(formatKeys(parseKeys("Mod+Alt+ArrowUp") ?? [], "other")).toBe("Ctrl+Alt+Up");
    expect(formatKeys(parseKeys("Escape") ?? [], "other")).toBe("Esc");
  });

  it("reads sequences as two steps", () => {
    expect(formatKeys(parseKeys("G C") ?? [], "mac")).toBe("G then C");
  });

  it("names one chord for aria-keyshortcuts and nothing for a sequence", () => {
    expect(ariaKeys(parseKeys("Mod+K") ?? [], "mac")).toBe("Meta+K");
    expect(ariaKeys(parseKeys("Mod+K") ?? [], "other")).toBe("Control+K");
    expect(ariaKeys(parseKeys("Ctrl+Shift+Space") ?? [], "mac")).toBe("Control+Shift+Space");
    expect(ariaKeys(parseKeys("G C") ?? [], "mac")).toBeUndefined();
    expect(ariaKeys([], "mac")).toBeUndefined();
  });
});

describe("pressedChord and chordMatches", () => {
  it("matches Mod to Cmd on macOS and Ctrl elsewhere", () => {
    const mac = pressedChord(press("k", { metaKey: true }), "mac");
    const other = pressedChord(press("k", { ctrlKey: true }), "other");
    expect(mac && chordMatches(chord("Mod+K"), mac, "mac")).toBe(true);
    expect(other && chordMatches(chord("Mod+K"), other, "other")).toBe(true);
    const macCtrl = pressedChord(press("k", { ctrlKey: true }), "mac");
    expect(macCtrl && chordMatches(chord("Mod+K"), macCtrl, "mac")).toBe(false);
    expect(macCtrl && chordMatches(chord("Ctrl+K"), macCtrl, "mac")).toBe(true);
    expect(other && chordMatches(chord("Ctrl+K"), other, "other")).toBe(true);
  });

  it("ignores lone modifiers and the Windows key", () => {
    expect(pressedChord(press("Shift", { shiftKey: true }), "mac")).toBeUndefined();
    expect(pressedChord(press("Meta", { metaKey: true }), "mac")).toBeUndefined();
    expect(pressedChord(press("k", { metaKey: true }), "other")).toBeUndefined();
  });

  it("lets a typed symbol carry Shift", () => {
    const question = pressedChord(press("?", { shiftKey: true, code: "Slash" }), "mac");
    expect(question && chordMatches(chord("?"), question, "mac")).toBe(true);
    const shifted = pressedChord(press("F", { shiftKey: true, metaKey: true }), "mac");
    expect(shifted && chordMatches(chord("Mod+Shift+F"), shifted, "mac")).toBe(true);
    expect(shifted && chordMatches(chord("Mod+F"), shifted, "mac")).toBe(false);
  });

  it("reads the physical key under macOS Option and on non-Latin layouts", () => {
    const option = pressedChord(press("∫", { metaKey: true, altKey: true, code: "KeyB" }), "mac");
    expect(option && chordMatches(chord("Mod+Alt+B"), option, "mac")).toBe(true);
    const cyrillic = pressedChord(press("л", { ctrlKey: true, code: "KeyK" }), "other");
    expect(cyrillic && chordMatches(chord("Mod+K"), cyrillic, "other")).toBe(true);
    const digit = pressedChord(press("¡", { altKey: true, code: "Digit1" }), "mac");
    expect(digit?.key).toBe("1");
    const bracket = pressedChord(press("“", { altKey: true, code: "BracketLeft" }), "mac");
    expect(bracket?.key).toBe("[");
    expect(pressedChord(press("ß", { code: "IntlUnknown" }), "other")).toBeUndefined();
  });

  it("trusts the typed character on other layouts", () => {
    // A German keyboard types "/" with Shift+7; the binding is the character, not the key.
    const slash = pressedChord(press("/", { shiftKey: true, code: "Digit7" }), "other");
    expect(slash && chordMatches(chord("/"), slash, "other")).toBe(true);
  });

  it("names Space, Escape and arrows", () => {
    expect(pressedChord(press(" "), "mac")?.key).toBe("Space");
    expect(pressedChord(press("Esc"), "mac")?.key).toBe("Escape");
    expect(pressedChord(press("ArrowUp", { shiftKey: true }), "mac")).toMatchObject({
      key: "ArrowUp",
      shift: true,
    });
    expect(pressedChord(press("MediaPlay"), "mac")).toBeUndefined();
  });

  it("knows which chords can never be typing", () => {
    expect(commandChord(chord("Mod+K"))).toBe(true);
    expect(commandChord(chord("Alt+ArrowUp"))).toBe(true);
    expect(commandChord(chord("Shift+C"))).toBe(false);
    expect(commandChord(chord("?"))).toBe(false);
  });
});

describe("user keymaps", () => {
  const definitions = [
    { command: "palette.open", scope: "global", keys: ["Mod+K"] },
    { command: "page.chat", scope: "global", keys: ["G C"] },
    { command: "session.new", scope: "global", keys: ["C", "Mod+N"] },
    { command: "conversation.rename", scope: "item:conversation", keys: ["R"] },
  ] as const;

  it("validates and canonicalizes saved keymaps", () => {
    expect(
      parseUserKeymap({ version: 1, bindings: [{ command: "page.chat", keys: ["g c"] }] }),
    ).toEqual({ version: 1, bindings: [{ command: "page.chat", keys: ["G C"] }] });
    for (const value of [
      { version: 2, bindings: [] },
      { version: 1, bindings: [{ command: "Page Chat", keys: [] }] },
      { version: 1, bindings: [{ command: "page.chat", keys: ["Mod+"] }] },
      { version: 1, bindings: [{ command: "page.chat", keys: [], extra: true }] },
      {
        version: 1,
        bindings: [
          { command: "page.chat", keys: [] },
          { command: "page.chat", keys: ["G H"] },
        ],
      },
      { version: 1, bindings: [{ command: "page.chat", keys: ["A", "B", "C", "D", "E"] }] },
    ])
      expect(() => parseUserKeymap(value)).toThrow();
  });

  it("applies overrides and removals and keeps defaults elsewhere", () => {
    const { bindings, conflicts } = resolveKeymap(definitions, {
      version: 1,
      bindings: [
        { command: "palette.open", keys: ["Mod+P"] },
        { command: "session.new", keys: [] },
        { command: "future.command", keys: ["Mod+J"] },
      ],
    });
    expect(bindings.map(({ command, keys, source }) => [command, keys, source])).toEqual([
      ["palette.open", "Mod+P", "user"],
      ["page.chat", "G C", "default"],
      ["conversation.rename", "R", "default"],
    ]);
    expect(conflicts).toEqual([]);
  });

  it("reports the same keys and prefixes within one scope only", () => {
    const { conflicts } = resolveKeymap(definitions, {
      version: 1,
      bindings: [
        { command: "palette.open", keys: ["G"] },
        { command: "session.new", keys: ["G C"] },
      ],
    });
    expect(
      conflicts.map(({ kind, bindings: [a, b] }) => [kind, a.command, a.keys, b.command]),
    ).toEqual([
      ["prefix", "palette.open", "G", "page.chat"],
      ["prefix", "palette.open", "G", "session.new"],
      ["same", "page.chat", "G C", "session.new"],
    ]);
    // R is bound globally and on a focused conversation: the item wins, which is not a clash.
    expect(
      resolveKeymap(definitions, {
        version: 1,
        bindings: [{ command: "palette.open", keys: ["R"] }],
      }).conflicts,
    ).toEqual([]);
  });

  it("sets, removes and resets one command", () => {
    const set = withCommandKeys(emptyUserKeymap, "page.chat", ["g x"]);
    expect(set.bindings).toEqual([{ command: "page.chat", keys: ["G X"] }]);
    const removed = withCommandKeys(set, "palette.open", []);
    expect(removed.bindings).toHaveLength(2);
    expect(withCommandKeys(removed, "page.chat", undefined).bindings).toEqual([
      { command: "palette.open", keys: [] },
    ]);
  });
});
