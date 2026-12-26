import { describe, expect, it, vi } from "vitest";
import { emptyUserKeymap } from "../bridge/index.js";
import { commandDefinitions, definitionMap } from "./command-registry.js";
import { buildKeymap } from "./keymap.js";
import { chooseByNumber, numberedLabel, type PickerRoot, pickerDigit } from "./picker-keys.js";
import {
  type ChatControlsRoot,
  itemActionCommands,
  type ShortcutCommandContext,
  sentence,
  shortcutCommands,
  visibleComposerInput,
  visibleStopButton,
  withShortcutLabels,
} from "./shortcut-commands.js";

const keymap = buildKeymap(commandDefinitions, emptyUserKeymap, "mac", false);

function context(overrides: Partial<ShortcutCommandContext> = {}): ShortcutCommandContext {
  return {
    canGoBack: true,
    canGoForward: false,
    back: vi.fn(),
    forward: vi.fn(),
    toggleNavigation: vi.fn(),
    filePanelReason: undefined,
    toggleFilePanel: vi.fn(),
    stepConversation: vi.fn(() => false),
    openChat: vi.fn(),
    focusComposer: vi.fn(),
    stopTurn: vi.fn(() => false),
    showShortcuts: vi.fn(),
    showRelay: vi.fn(),
    notify: vi.fn(),
    ...overrides,
  };
}

describe("shortcut commands", () => {
  it("titles each command as the registry does", () => {
    const definitions = definitionMap(commandDefinitions);
    for (const command of shortcutCommands(context()))
      expect(definitions.get(command.id)?.title, command.id).toBe(command.label);
  });

  it("explains unavailable history and file panel commands", () => {
    const commands = shortcutCommands(context({ filePanelReason: "Open a project chat first" }));
    const find = (id: string) => commands.find((command) => command.id === id);
    expect(find("history.back")).toMatchObject({ disabled: false });
    expect(find("history.forward")).toMatchObject({ disabled: true, reason: "No later page" });
    expect(find("files.toggle")).toMatchObject({
      disabled: true,
      reason: "Open a project chat first",
    });
    const forward = shortcutCommands(context({ canGoBack: false, canGoForward: true }));
    expect(forward.find((command) => command.id === "history.back")?.reason).toBe(
      "No earlier page",
    );
  });

  it("says when there is nowhere to go or nothing to stop", () => {
    const value = context();
    const commands = shortcutCommands(value);
    for (const id of ["conversation.previous", "conversation.next", "turn.stop"])
      commands.find((command) => command.id === id)?.run();
    expect(value.notify).toHaveBeenCalledWith("No earlier conversation.");
    expect(value.notify).toHaveBeenCalledWith("No later conversation.");
    expect(value.notify).toHaveBeenCalledWith("No turn is running in this chat.");
    const moving = context({ stepConversation: vi.fn(() => true), stopTurn: vi.fn(() => true) });
    for (const command of shortcutCommands(moving)) command.run();
    expect(moving.notify).not.toHaveBeenCalled();
    expect(moving.showShortcuts).toHaveBeenCalled();
    expect(moving.showRelay).toHaveBeenCalled();
    // Mod+K keeps its saved id, and now shows Relay in the Primary Sidebar.
    expect(commands.find((command) => command.id === "ask.toggle")?.label).toBe("Show Relay");
  });

  it("labels commands from the keymap and drops stale labels", () => {
    const labelled = withShortcutLabels(
      [
        { id: "palette.open", label: "Palette", group: "General", run: () => {} },
        { id: "project.poll", label: "Poll", group: "Project", keys: "stale", run: () => {} },
      ],
      keymap,
    );
    expect(labelled[0]?.keys).toBe("⇧⌘P");
    expect(labelled[1]).not.toHaveProperty("keys");
  });

  it("turns item actions into a palette group", () => {
    const run = vi.fn();
    const [rename, archive] = itemActionCommands(
      [
        { command: "conversation.rename", label: "Rename", run },
        {
          command: "conversation.archive",
          label: "Archive",
          danger: true,
          disabled: true,
          reason: "Busy",
          run,
        },
      ],
      "Release notes",
      keymap,
    );
    expect(rename).toMatchObject({ group: "Release notes", keys: "R" });
    expect(archive).toMatchObject({ danger: true, disabled: true, reason: "Busy", keys: "E" });
  });

  it("ends reasons with a period", () => {
    expect(sentence("Connect to a database first")).toBe("Connect to a database first.");
    expect(sentence("Done.")).toBe("Done.");
  });

  it("finds the chat controls on screen", () => {
    const control = (hidden: boolean, disabled = false) => ({
      closest: () => (hidden ? {} : null),
      disabled,
    });
    const shown = control(false);
    const root = {
      querySelectorAll: (selector: string) =>
        (selector.includes("textarea") || selector.includes("composer-input")
          ? [control(true), control(false, true), shown]
          : [control(true), shown]) as never,
    } as ChatControlsRoot;
    expect(visibleComposerInput(root)).toBe(shown);
    expect(visibleStopButton(root)).toBe(shown);
    expect(visibleStopButton({ querySelectorAll: () => [] as never } as ChatControlsRoot)).toBe(
      undefined,
    );
  });
});

describe("picker number keys", () => {
  const plain = { metaKey: false, ctrlKey: false, altKey: false };
  it("reads 1 to 9 without modifiers", () => {
    expect(pickerDigit({ key: "1", ...plain })).toBe(0);
    expect(pickerDigit({ key: "9", ...plain })).toBe(8);
    expect(pickerDigit({ key: "0", ...plain })).toBeUndefined();
    expect(pickerDigit({ key: "a", ...plain })).toBeUndefined();
    expect(pickerDigit({ key: "1", ...plain, metaKey: true })).toBeUndefined();
  });

  it("numbers the first nine options", () => {
    expect(numberedLabel("Plan", 0)).toBe("1  Plan");
    expect(numberedLabel("Tenth", 9)).toBe("Tenth");
  });

  it("chooses the numbered option of an open menu", () => {
    const click = vi.fn();
    const root = {
      querySelectorAll: () => [{ click: vi.fn() }, { click }] as never,
    } as PickerRoot;
    expect(chooseByNumber(root, { key: "2", ...plain })).toBe(true);
    expect(click).toHaveBeenCalled();
    expect(chooseByNumber(root, { key: "5", ...plain })).toBe(false);
    expect(chooseByNumber(root, { key: "x", ...plain })).toBe(false);
    expect(chooseByNumber(null, { key: "1", ...plain })).toBe(false);
  });
});
