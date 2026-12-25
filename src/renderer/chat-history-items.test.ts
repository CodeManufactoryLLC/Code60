import { describe, expect, it, vi } from "vitest";
import {
  type ChatHistoryItem,
  type ChatHistorySection,
  conversationItemSource,
} from "./chat-history-model.js";

const item = (id: string, extra: Partial<ChatHistoryItem> = {}): ChatHistoryItem => ({
  id,
  label: id,
  rawLabel: `Chat ${id}`,
  kind: "project-chat",
  target: { kind: "new-session", projectId: "p" },
  groupLabel: "Project",
  selected: false,
  disabled: false,
  canManage: true,
  working: false,
  activity: { kind: "idle" },
  unread: false,
  approvals: 0,
  ...extra,
});

const sections: ChatHistorySection[] = [
  { id: "relay", title: "Relay", kind: "relay", items: [item("relay", { canManage: false })] },
  {
    id: "project",
    title: "Project",
    kind: "project",
    items: [
      item("new", { kind: "new-project-session" }),
      item("a", { selected: true }),
      item("off", { disabled: true }),
      item("b"),
    ],
  },
];

describe("conversation keyboard items", () => {
  function setup(pending = false) {
    const handlers = { rename: vi.fn(), archive: vi.fn(), open: vi.fn() };
    return {
      handlers,
      source: conversationItemSource(
        () => sections,
        () => pending,
        handlers,
      ),
    };
  }

  it("offers Rename and Archive on conversations the user manages", () => {
    const { source, handlers } = setup();
    const details = source.describe("a");
    expect(details?.title).toBe("Chat a");
    expect(details?.actions.map((action) => [action.command, action.disabled])).toEqual([
      ["conversation.rename", false],
      ["conversation.archive", false],
    ]);
    for (const action of details?.actions ?? []) action.run();
    expect(handlers.rename).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }));
    expect(handlers.archive).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }));
    expect(source.describe("relay")?.actions).toEqual([]);
    expect(source.describe("new")).toBeUndefined();
    expect(source.describe("off")).toBeUndefined();
  });

  it("waits while another action is pending", () => {
    const [rename] = setup(true).source.describe("a")?.actions ?? [];
    expect(rename).toMatchObject({
      disabled: true,
      reason: "Busy",
    });
  });

  it("lists conversations in order for previous and next", () => {
    const { source, handlers } = setup();
    const order = source.order?.() ?? [];
    expect(order.map((entry) => [entry.id, entry.selected])).toEqual([
      ["relay", false],
      ["a", true],
      ["b", false],
    ]);
    order[2]?.open();
    expect(handlers.open).toHaveBeenCalledWith(expect.objectContaining({ id: "b" }));
  });
});
