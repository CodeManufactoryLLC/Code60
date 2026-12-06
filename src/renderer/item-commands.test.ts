import { describe, expect, it, vi } from "vitest";
import {
  focusedItem,
  ItemCommandRegistry,
  type ItemElement,
  itemAttributes,
} from "./item-commands.js";

function rows(selected: string | undefined) {
  const opened: string[] = [];
  const ids = ["relay", "chat-1", "chat-2"];
  return {
    opened,
    source: {
      kind: "conversation",
      describe: (id: string) =>
        ids.includes(id)
          ? {
              title: id,
              actions: [
                { command: "conversation.rename", label: "Rename", run: vi.fn() },
                {
                  command: "conversation.archive",
                  label: "Archive",
                  disabled: id === "relay",
                  run: vi.fn(),
                },
              ],
            }
          : undefined,
      order: () =>
        ids.map((id) => ({ id, selected: id === selected, open: () => opened.push(id) })),
    },
  };
}

describe("ItemCommandRegistry", () => {
  it("describes and runs an item's actions while its source is mounted", () => {
    const registry = new ItemCommandRegistry();
    const { source } = rows(undefined);
    const unregister = registry.register(source);
    expect(registry.describe("conversation", "chat-1")?.title).toBe("chat-1");
    expect(registry.describe("conversation", "missing")).toBeUndefined();
    expect(registry.describe("task", "chat-1")).toBeUndefined();
    expect(registry.run("conversation", "chat-1", "conversation.rename")).toBe(true);
    expect(registry.run("conversation", "relay", "conversation.archive")).toBe(false);
    expect(registry.run("conversation", "chat-1", "conversation.pin")).toBe(false);
    unregister();
    expect(registry.describe("conversation", "chat-1")).toBeUndefined();
  });

  it("steps through the order around the selected item", () => {
    const registry = new ItemCommandRegistry();
    const { source, opened } = rows("chat-1");
    registry.register({ kind: "conversation", describe: () => undefined });
    registry.register(source);
    expect(registry.step("conversation", 1)).toBe(true);
    expect(registry.step("conversation", -1)).toBe(true);
    expect(opened).toEqual(["chat-2", "relay"]);
  });

  it("stops at the ends and starts at an end with nothing selected", () => {
    const registry = new ItemCommandRegistry();
    const last = rows("chat-2");
    registry.register(last.source);
    expect(registry.step("conversation", 1)).toBe(false);
    const none = new ItemCommandRegistry();
    const unselected = rows(undefined);
    none.register(unselected.source);
    expect(none.step("conversation", 1)).toBe(true);
    expect(none.step("conversation", -1)).toBe(true);
    expect(unselected.opened).toEqual(["relay", "chat-2"]);
    expect(new ItemCommandRegistry().step("conversation", 1)).toBe(false);
    const empty = new ItemCommandRegistry();
    empty.register({ kind: "conversation", describe: () => undefined, order: () => [] });
    expect(empty.step("conversation", 1)).toBe(false);
  });
});

function element(
  attributes: Record<string, string> | undefined,
  parent?: ItemElement,
  root?: { host?: ItemElement },
): ItemElement {
  const self: ItemElement = {
    closest: (selector) =>
      attributes && selector === "[data-command-item]" ? self : (parent?.closest(selector) ?? null),
    getAttribute: (name) => attributes?.[name] ?? null,
    getRootNode: () => root ?? {},
  };
  return self;
}

describe("focusedItem", () => {
  it("finds the item around focus, through shadow roots", () => {
    expect(itemAttributes("conversation", "chat-1")).toEqual({
      "data-command-item": "conversation",
      "data-command-item-id": "chat-1",
    });
    const host = element(itemAttributes("conversation", "chat-1"));
    const inner = element(undefined, undefined, { host });
    expect(focusedItem(inner)).toEqual({ kind: "conversation", id: "chat-1" });
    expect(focusedItem(element(undefined))).toBeUndefined();
    expect(focusedItem(null)).toBeUndefined();
    expect(focusedItem(element({ "data-command-item": "conversation" }))).toBeUndefined();
  });
});
