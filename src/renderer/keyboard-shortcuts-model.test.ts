import { describe, expect, it } from "vitest";
import { emptyUserKeymap, type KeyPress } from "../bridge/index.js";
import { commandDefinitions } from "./command-registry.js";
import {
  conflictMessage,
  exportKeymap,
  filterRows,
  groupRows,
  importKeymap,
  proposeKeys,
  readImport,
  recorderStep,
  recordKey,
  replaceConflicts,
  searchStep,
  shortcutRows,
} from "./keyboard-shortcuts-model.js";
import { buildKeymap } from "./keymap.js";

const keymap = buildKeymap(commandDefinitions, emptyUserKeymap, "mac", false);
const titles = new Map(
  commandDefinitions.map((definition) => [definition.command, definition.title]),
);
const press = (key: string, extra: Partial<KeyPress> = {}): KeyPress => ({
  key,
  code: "",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...extra,
});

describe("shortcut rows", () => {
  it("lists every command with its keys, where it works and whether it changed", () => {
    const rows = shortcutRows(
      buildKeymap(
        commandDefinitions,
        { version: 1, bindings: [{ command: "turn.stop", keys: [] }] },
        "mac",
        false,
      ),
    );
    expect(rows).toHaveLength(commandDefinitions.length);
    expect(rows.find((row) => row.command === "session.new")).toMatchObject({
      keys: ["C", "Mod+N"],
      labels: ["C", "⌘N"],
      desktopOnly: ["Mod+N"],
      where: "Everywhere",
      changed: false,
    });
    expect(rows.find((row) => row.command === "turn.stop")).toMatchObject({
      keys: [],
      where: "In a chat",
      changed: true,
    });
  });

  it("searches by title words or by recorded keys", () => {
    const rows = shortcutRows(keymap);
    expect(filterRows(rows, "  open PALETTE ", undefined).map((row) => row.command)).toEqual([
      "palette.open",
    ]);
    expect(filterRows(rows, "", undefined)).toHaveLength(rows.length);
    expect(filterRows(rows, "ignored", "Mod+Shift+P").map((row) => row.command)).toEqual([
      "palette.open",
    ]);
    expect(filterRows(rows, "ignored", "Mod+K").map((row) => row.command)).toEqual(["ask.toggle"]);
    const g = filterRows(rows, "", "G").map((row) => row.command);
    expect(g).toContain("page.chat");
    expect(g).toContain("page.home");
    expect(g).not.toContain("session.new");
  });

  it("groups rows in registry order and drops empty groups", () => {
    const groups = groupRows(filterRows(shortcutRows(keymap), "theme", undefined));
    expect(groups.map((group) => group.name)).toEqual(["Appearance"]);
    expect(groupRows(shortcutRows(keymap))[0]?.name).toBe("General");
  });
});

describe("recording keys", () => {
  it("records up to two keys and starts over on a third", () => {
    let step = recordKey({ chords: [] }, press("g"), "mac");
    if (step.type !== "update") throw new Error(step.type);
    step = recordKey(step.recording, press("c"), "mac");
    if (step.type !== "update") throw new Error(step.type);
    expect(step.recording.chords.map((chord) => chord.key)).toEqual(["g", "c"]);
    step = recordKey(step.recording, press("k", { metaKey: true }), "mac");
    if (step.type !== "update") throw new Error(step.type);
    expect(step.recording.chords).toHaveLength(1);
    expect(recordKey(step.recording, press("Enter"), "mac")).toEqual({
      type: "save",
      keys: "Mod+K",
    });
  });

  it("saves, cancels, clears, and leaves Tab and lone modifiers alone", () => {
    const some = { chords: [{ key: "g", mod: false, ctrl: false, alt: false, shift: false }] };
    expect(recordKey({ chords: [] }, press("Enter"), "mac")).toEqual({ type: "ignore" });
    expect(recordKey(some, press("Escape"), "mac")).toEqual({ type: "cancel" });
    expect(recordKey(some, press("Backspace"), "mac")).toEqual({
      type: "update",
      recording: { chords: [] },
    });
    expect(recordKey(some, press("Tab"), "mac")).toEqual({ type: "ignore" });
    expect(recordKey(some, press("Meta", { metaKey: true }), "mac")).toEqual({ type: "ignore" });
    // With a modifier, Enter and Escape are keys to record.
    expect(recordKey(some, press("Enter", { metaKey: true }), "mac").type).toBe("update");
  });
});

describe("conflicts", () => {
  it("finds a clash, explains it and resolves it in favor of the change", () => {
    const { user, conflicts } = proposeKeys(keymap, "turn.stop", ["Mod+B"]);
    expect(conflicts).toHaveLength(0);
    const clash = proposeKeys(keymap, "project.poll", ["Mod+B"]);
    expect(clash.conflicts).toHaveLength(1);
    const [conflict] = clash.conflicts;
    if (!conflict) throw new Error("no conflict");
    expect(conflictMessage(conflict, "project.poll", titles, "mac")).toBe(
      "⌘B is used by Toggle product navigation.",
    );
    const resolved = replaceConflicts(keymap, clash.user, "project.poll", clash.conflicts);
    expect(resolved.bindings).toEqual(
      expect.arrayContaining([
        { command: "project.poll", keys: ["Mod+B"] },
        { command: "navigation.toggle", keys: [] },
      ]),
    );
    expect(user.bindings).toEqual([{ command: "turn.stop", keys: ["Mod+B"] }]);
  });

  it("explains a key that hides a sequence, from either side", () => {
    const short = proposeKeys(keymap, "project.poll", ["G"]);
    const hides = short.conflicts.find((conflict) =>
      conflict.bindings.some((binding) => binding.command === "page.chat"),
    );
    if (!hides) throw new Error("no prefix conflict");
    expect(conflictMessage(hides, "project.poll", titles, "mac")).toBe(
      "G would hide G then C for Go to chat.",
    );
    expect(conflictMessage(hides, "page.chat", titles, "mac")).toBe(
      "Poll project data uses G, which starts G then C.",
    );
    // Replacing keeps the other command's remaining keys.
    const clash = proposeKeys(keymap, "project.poll", ["?"]);
    const resolved = replaceConflicts(keymap, clash.user, "project.poll", clash.conflicts);
    expect(resolved.bindings).toContainEqual({ command: "shortcuts.show", keys: ["Mod+/"] });
    const untitled = new Map<string, string>();
    const [first] = clash.conflicts;
    if (!first) throw new Error("no conflict");
    expect(conflictMessage(first, "project.poll", untitled, "mac")).toBe(
      "? is used by shortcuts.show.",
    );
  });
});

describe("import and export", () => {
  it("round-trips an export", () => {
    const user = { version: 1 as const, bindings: [{ command: "palette.open", keys: ["Mod+P"] }] };
    const text = exportKeymap(user);
    expect(text.endsWith("\n")).toBe(true);
    expect(importKeymap(text)).toEqual(user);
  });

  it("refuses files that are not a shortcuts export", () => {
    expect(() => importKeymap("{")).toThrow("Could not import shortcuts. The file is not JSON.");
    expect(() => importKeymap('{"version":2}')).toThrow(
      "Could not import shortcuts. The file is not a Code60 shortcuts export.",
    );
  });
});

describe("settings key handling", () => {
  const row = { command: "project.poll", title: "Poll project data" };

  it("records, saves and cancels in a row's recorder", () => {
    const step = recorderStep(
      keymap,
      row,
      { chords: [] },
      press("y", { metaKey: true, shiftKey: true }),
    );
    if (step.type !== "record") throw new Error(step.type);
    expect(recorderStep(keymap, row, step.recording, press("Enter"))).toEqual({
      type: "save",
      user: { version: 1, bindings: [{ command: "project.poll", keys: ["Mod+Shift+Y"] }] },
      message: "Poll project data is now ⇧⌘Y.",
    });
    expect(recorderStep(keymap, row, step.recording, press("Escape"))).toEqual({ type: "cancel" });
    expect(recorderStep(keymap, row, step.recording, press("Tab"))).toEqual({ type: "ignore" });
  });

  it("stops to ask when the keys clash", () => {
    const step = recorderStep(keymap, row, { chords: [] }, press("b", { metaKey: true }));
    if (step.type !== "record") throw new Error(step.type);
    const clash = recorderStep(keymap, row, step.recording, press("Enter"));
    expect(clash.type).toBe("conflict");
  });

  it("finds by keys until Escape, with nothing to save on Enter", () => {
    const step = searchStep({ chords: [] }, press("g"), "mac");
    if (step.type !== "record") throw new Error(step.type);
    expect(step.recording.chords).toHaveLength(1);
    expect(searchStep(step.recording, press("Enter"), "mac")).toEqual({ type: "ignore" });
    expect(searchStep(step.recording, press("Tab"), "mac")).toEqual({ type: "ignore" });
    expect(searchStep(step.recording, press("Escape"), "mac")).toEqual({ type: "stop" });
  });

  it("reads an import or says why it cannot", () => {
    expect(readImport('{"version":1,"bindings":[]}')).toEqual({
      user: { version: 1, bindings: [] },
    });
    expect(readImport("nope")).toEqual({
      error: "Could not import shortcuts. The file is not JSON.",
    });
  });
});
