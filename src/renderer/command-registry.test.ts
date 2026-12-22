import { describe, expect, it } from "vitest";
import {
  commandIdSchema,
  emptyUserKeymap,
  parseKeys,
  parseUserKeymap,
  resolveKeymap,
} from "../bridge/index.js";
import {
  bindingsFor,
  commandDefinitions,
  commandGroups,
  definitionMap,
  desktopOnly,
  pageCommandId,
  savedCommandDefinitions,
  savedCommandId,
  scopeLabel,
  widgetKeys,
} from "./command-registry.js";
import { KeyDispatcher } from "./key-dispatch.js";
import { buildKeymap } from "./keymap.js";
import { pageCommands } from "./navigation.js";

describe("command registry", () => {
  it("gives every command a valid unique id, parseable keys and a known group", () => {
    const ids = commandDefinitions.map((definition) => definition.command);
    expect(new Set(ids).size).toBe(ids.length);
    for (const definition of commandDefinitions) {
      expect(commandIdSchema.safeParse(definition.command).success, definition.command).toBe(true);
      expect(commandGroups).toContain(definition.group);
      for (const keys of definition.keys) expect(parseKeys(keys), keys).toBeDefined();
    }
  });

  it("ships a default keymap with no clashes", () => {
    expect(resolveKeymap(commandDefinitions, emptyUserKeymap).conflicts).toEqual([]);
  });

  it("opens pages with G sequences and keeps Settings on Mod+,", () => {
    const keys = (command: string) => definitionMap(commandDefinitions).get(command)?.keys;
    expect(keys("page.chat")).toEqual(["G C"]);
    expect(definitionMap(commandDefinitions).get("page.chat")?.group).toBe("Chat");
    expect(keys("page.projects")).toEqual(["G P"]);
    // Scheduled Jobs is retired, and Specs, Factory and Workflows are gone.
    for (const id of ["automations", "specs", "factory", "workflows"])
      expect(keys(`page.${id}`)).toBeUndefined();
    expect(keys("page.settings")).toEqual(["Mod+,"]);
    expect(keys("page.logs")).toEqual([]);
    expect(pageCommandId("chat")).toBe("page.chat");
  });

  it("ignores a saved binding for a page that no longer exists", () => {
    const user = parseUserKeymap({
      version: 1,
      bindings: [
        { command: "page.factory", keys: ["G F"] },
        { command: "page.projects", keys: ["G J"] },
      ],
    });
    const keymap = buildKeymap(commandDefinitions, user, "mac", false);
    expect(bindingsFor(keymap.bindings, "page.projects").map(({ keys }) => keys)).toEqual(["G J"]);
    expect(bindingsFor(keymap.bindings, "page.factory")).toEqual([]);
  });

  it("titles page commands as the palette labels them", () => {
    const definitions = definitionMap(commandDefinitions);
    for (const command of pageCommands("home", "/db", () => {}))
      expect(definitions.get(command.id)?.title, command.id).toBe(command.label);
  });

  it("works in every browser by default, with desktop-only extras", () => {
    for (const definition of commandDefinitions) {
      if (!definition.keys.length) continue;
      expect(
        definition.keys.some((keys) => !desktopOnly(keys)),
        definition.command,
      ).toBe(true);
    }
    expect(desktopOnly("Mod+N")).toBe(true);
    expect(desktopOnly("Ctrl+1")).toBe(true);
    expect(desktopOnly("Ctrl+Tab")).toBe(true);
    expect(desktopOnly("Mod+K")).toBe(false);
    expect(desktopOnly("G C")).toBe(false);
    expect(desktopOnly("Mod+")).toBe(false);
  });

  it("makes saved Commands bindable in chats, unbound by default", () => {
    const [definition] = savedCommandDefinitions([
      { id: "3F2A0000-0000-4000-8000-000000000001", name: "review", title: "Review the diff" },
    ]);
    expect(definition).toEqual({
      command: "prompt.3f2a0000-0000-4000-8000-000000000001",
      title: "$review: Review the diff",
      group: "Saved commands",
      scope: "chat",
      keys: [],
    });
    expect(
      commandIdSchema.safeParse(savedCommandId("00000000-0000-4000-8000-000000000001")).success,
    ).toBe(true);
    expect(
      parseUserKeymap({
        version: 1,
        bindings: [{ command: definition?.command, keys: ["Mod+Shift+R"] }],
      }).bindings,
    ).toHaveLength(1);
  });

  it("names scopes and lists widget keys", () => {
    expect(scopeLabel("global")).toBe("Everywhere");
    expect(scopeLabel("chat")).toBe("In a chat");
    expect(scopeLabel("item:conversation")).toBe("On a focused conversation");
    expect(scopeLabel("page:mission-control")).toBe("On Mission Control");
    expect(scopeLabel("page:unknown")).toBe("On unknown");
    expect(widgetKeys.map((entry) => entry.keys)).toContain("Shift+Enter");
  });

  it("finds a command's bindings in order", () => {
    const { bindings } = resolveKeymap(commandDefinitions, emptyUserKeymap);
    expect(bindingsFor(bindings, "shortcuts.show").map((binding) => binding.keys)).toEqual([
      "Mod+/",
      "?",
    ]);
  });
});

describe("Ask takes Mod+K from the command palette", () => {
  const dispatch = (user: Parameters<typeof parseUserKeymap>[0], key: string, shift = false) => {
    const keymap = buildKeymap(commandDefinitions, parseUserKeymap(user), "mac", false);
    const press = { key, code: "", metaKey: true, ctrlKey: false, altKey: false, shiftKey: shift };
    return new KeyDispatcher("mac").handle(
      { ...press, repeat: false, isComposing: false },
      { scopes: ["global"], focus: null, modal: false },
      keymap.bindings,
    );
  };

  it("moves a keymap that kept the palette's default keys to Mod+Shift+P", () => {
    // A saved keymap lists only changed commands, so one that never changed the palette follows.
    for (const user of [
      emptyUserKeymap,
      { version: 1, bindings: [{ command: "page.search", keys: ["G X"] }] },
    ]) {
      expect(dispatch(user, "k")).toEqual({ type: "run", command: "ask.toggle" });
      expect(dispatch(user, "p", true)).toEqual({ type: "run", command: "palette.open" });
    }
  });

  it("keeps a person's own palette keys and their own Mod+K binding", () => {
    const custom = { version: 1, bindings: [{ command: "palette.open", keys: ["Mod+P"] }] };
    expect(dispatch(custom, "p")).toEqual({ type: "run", command: "palette.open" });
    expect(dispatch(custom, "k")).toEqual({ type: "run", command: "ask.toggle" });
    const kept = { version: 1, bindings: [{ command: "palette.open", keys: ["Mod+K"] }] };
    expect(dispatch(kept, "k")).toEqual({ type: "run", command: "palette.open" });
    const mine = {
      version: 1,
      bindings: [
        { command: "page.search", keys: ["Mod+K"] },
        { command: "palette.open", keys: [] },
      ],
    };
    expect(dispatch(mine, "k")).toEqual({ type: "run", command: "page.search" });
    // The clash still shows on the Keyboard Shortcuts page, where it can be resolved.
    expect(
      resolveKeymap(commandDefinitions, parseUserKeymap(mine)).conflicts.map(({ bindings }) =>
        bindings.map((binding) => binding.command),
      ),
    ).toContainEqual(["ask.toggle", "page.search"]);
  });
});
