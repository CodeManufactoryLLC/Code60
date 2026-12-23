import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { emptyUserKeymap } from "../bridge/index.js";
import { commandDefinitions } from "./command-registry.js";
import { KeyboardShortcutsSettings } from "./keyboard-shortcuts-settings.js";
import { buildKeymap, KeymapContext, KeymapStoreContext } from "./keymap.js";
import { referenceGroups, ShortcutReference } from "./shortcut-reference.js";

const keymap = buildKeymap(commandDefinitions, emptyUserKeymap, "mac", false);

describe("shortcut reference", () => {
  it("lists bound commands by group and leaves unbound ones out", () => {
    const groups = referenceGroups(keymap, "");
    expect(groups[0]?.name).toBe("General");
    const commands = groups.flatMap((group) => group.rows.map((row) => row.command));
    expect(commands).toContain("palette.open");
    expect(commands).not.toContain("project.poll");
    expect(groups.find((group) => group.name === "Project")?.rows[0]).toMatchObject({
      command: "session.new",
      keys: ["C"],
    });
  });

  it("finds shortcuts by key first, then by name", () => {
    const groups = referenceGroups(keymap, "g");
    const first = groups[0];
    expect(first?.name).toBe("Pages");
    // Key matches lead the group; "Settings" matches by name and follows them.
    expect(first?.rows[0]?.keys[0]?.startsWith("G")).toBe(true);
    expect(first?.rows.at(-1)?.command).toBe("page.settings");
    const all = groups.flatMap((group) => group.rows.map((row) => row.command));
    expect(all).toContain("page.home");
    expect(all).toContain("page.chat");
    expect(
      referenceGroups(keymap, "chat and documents").flatMap((group) => group.rows),
    ).toHaveLength(1);
    expect(referenceGroups(keymap, "nothing matches this")).toEqual([]);
  });

  it("renders a searchable dialog with widget keys", () => {
    const html = renderToStaticMarkup(
      <ShortcutReference keymap={keymap} onClose={() => {}} onCustomize={() => {}} />,
    );
    expect(html).toContain("Keyboard shortcuts");
    expect(html).toContain("Search by name or key");
    expect(html).toContain("Customize");
    expect(html).toContain("<kbd>⌘K</kbd>");
    expect(html).toContain("In a chat");
    expect(html).toContain("Shift+Enter");
  });
});

describe("Keyboard Shortcuts settings", () => {
  it("shows every command with its keys and actions", () => {
    const html = renderToStaticMarkup(
      <KeymapStoreContext.Provider
        value={{ loaded: true, error: null, save: async () => {}, reload: () => {} }}
      >
        <KeymapContext.Provider value={keymap}>
          <KeyboardShortcutsSettings />
        </KeymapContext.Provider>
      </KeymapStoreContext.Provider>,
    );
    for (const text of [
      "Import",
      "Export",
      "Reset all",
      "Record keys",
      "Open command palette",
      "⌘K",
      "Desktop app only",
      "Change",
      "In lists, menus and fields",
    ])
      expect(html, text).toContain(text);
  });
});
