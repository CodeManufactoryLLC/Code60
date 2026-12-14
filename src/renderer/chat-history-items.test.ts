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
  unread: 0,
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
      reason: "Wait for the current action to finish",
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

describe("conversation keyboard moves", () => {
  const project: ChatHistorySection = {
    id: "history-project-p",
    title: "Project",
    kind: "project",
    projectId: "p",
    items: [
      item("a"),
      item("a-worker", { kind: "worker", canManage: false, parentId: "a" }),
      item("b"),
    ],
  };
  const setup = (list: ChatHistorySection[], pending = false) => {
    const handlers = { rename: vi.fn(), archive: vi.fn(), open: vi.fn(), move: vi.fn() };
    return {
      handlers,
      source: conversationItemSource(
        () => list,
        () => pending,
        handlers,
      ),
    };
  };
  const moves = (source: ReturnType<typeof setup>["source"], id: string) =>
    source
      .describe(id)
      ?.actions.filter((action) => action.command.startsWith("conversation.move"))
      .map((action) => [action.command, action.disabled, action.reason]);

  it("moves a project chat with Alt+Up and Alt+Down where it can", () => {
    const { source, handlers } = setup([project]);
    expect(moves(source, "a")).toEqual([
      ["conversation.move-up", true, "Already the first chat"],
      ["conversation.move-down", false, undefined],
    ]);
    expect(moves(source, "b")).toEqual([
      ["conversation.move-up", false, undefined],
      ["conversation.move-down", true, "Already the last chat"],
    ]);
    source
      .describe("b")
      ?.actions.find((action) => action.command === "conversation.move-up")
      ?.run();
    expect(handlers.move).toHaveBeenCalledWith(expect.objectContaining({ id: "b" }), "up");
  });

  it("offers no moves outside an open project's chats or without a move handler", () => {
    const { source } = setup(sections);
    expect(moves(source, "a")).toEqual([]);
    expect(moves(setup([project]).source, "a-worker")).toEqual([]);
    const withoutMove = conversationItemSource(
      () => [project],
      () => false,
      { rename: vi.fn(), archive: vi.fn(), open: vi.fn() },
    );
    expect(moves(withoutMove, "a")).toEqual([]);
  });

  it("waits while another action is pending", () => {
    expect(moves(setup([project], true).source, "b")).toEqual([
      ["conversation.move-up", true, "Wait for the current action to finish"],
      ["conversation.move-down", true, "Wait for the current action to finish"],
    ]);
  });
});
