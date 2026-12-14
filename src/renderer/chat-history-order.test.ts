import { describe, expect, it } from "vitest";
import {
  applyChatOrder,
  CHAT_DRAG_TYPE,
  chatDrop,
  chatMove,
  chatMoveForAction,
  chatMoveMenuItems,
  chatOrder,
  dropEdge,
  moveChat,
  orderChatEntries,
} from "./chat-history-order.js";
import type { Conversation } from "./chats.js";

const chat = (id: string): Conversation => ({ id, label: id, role: "orchestrator" });
const worker = (id: string, parentId?: string): Conversation => ({
  id,
  label: id,
  role: "worker",
  ...(parentId ? { parentId } : {}),
});

describe("project chat order", () => {
  const entries = [
    chat("a"),
    worker("a1", "a"),
    chat("b"),
    chat("c"),
    worker("c1", "c"),
    worker("c2", "c"),
    worker("orphan"),
  ];
  const ids = (list: readonly Conversation[]) => list.map((entry) => entry.id);

  it("keeps the listed order when no chat has been placed", () => {
    expect(ids(orderChatEntries(entries, () => undefined))).toEqual(ids(entries));
  });

  it("sorts placed chats by position, each with its workers directly under it", () => {
    const position = { a: 2, b: 0, c: 1 } as Record<string, number>;
    expect(ids(orderChatEntries(entries, (id) => position[id]))).toEqual([
      "b",
      "c",
      "c1",
      "c2",
      "a",
      "a1",
      "orphan",
    ]);
  });

  it("puts chats never placed after placed ones, in their listed order", () => {
    // `new` was created after the last reorder, so it appears at the end as new chats do today.
    const withNew = [...entries.slice(0, -1), chat("new"), worker("orphan")];
    const position = { c: 0, a: 1 } as Record<string, number>;
    expect(ids(orderChatEntries(withNew, (id) => position[id]))).toEqual([
      "c",
      "c1",
      "c2",
      "a",
      "a1",
      "b",
      "new",
      "orphan",
    ]);
  });

  it("breaks position ties by the listed order", () => {
    expect(ids(orderChatEntries([chat("x"), chat("y")], () => 0))).toEqual(["x", "y"]);
  });
});

describe("chat moves", () => {
  const ids = ["a", "b", "c"];

  it("moves a chat and reports no change as undefined", () => {
    expect(moveChat(ids, "a", 2)).toEqual(["b", "c", "a"]);
    expect(moveChat(ids, "c", 0)).toEqual(["c", "a", "b"]);
    expect(moveChat(ids, "b", 1)).toBeUndefined();
    expect(moveChat(ids, "missing", 0)).toBeUndefined();
  });

  it("applies menu and keyboard moves only where they can", () => {
    expect(chatMove(ids, "b", "up")).toEqual(["b", "a", "c"]);
    expect(chatMove(ids, "b", "down")).toEqual(["a", "c", "b"]);
    expect(chatMove(ids, "c", "top")).toEqual(["c", "a", "b"]);
    expect(chatMove(ids, "a", "bottom")).toEqual(["b", "c", "a"]);
    expect(chatMove(ids, "a", "up")).toBeUndefined();
    expect(chatMove(ids, "a", "top")).toBeUndefined();
    expect(chatMove(ids, "c", "down")).toBeUndefined();
    expect(chatMove(ids, "c", "bottom")).toBeUndefined();
    expect(chatMove(["only"], "only", "down")).toBeUndefined();
  });

  it("disables menu moves at the edges and while an action runs", () => {
    const state = (id: string, pending = false) =>
      chatMoveMenuItems(ids, id, pending).map((item) => [item.text, item.disabled]);
    expect(state("a")).toEqual([
      ["Move up", true],
      ["Move down", false],
      ["Move to top", true],
      ["Move to bottom", false],
    ]);
    expect(state("b")).toEqual([
      ["Move up", false],
      ["Move down", false],
      ["Move to top", false],
      ["Move to bottom", false],
    ]);
    expect(state("c")).toEqual([
      ["Move up", false],
      ["Move down", true],
      ["Move to top", false],
      ["Move to bottom", true],
    ]);
    expect(state("b", true).every(([, disabled]) => disabled)).toBe(true);
    expect(chatMoveMenuItems(ids, "a", false)[0]?.divider).toBe(true);
    expect(chatMoveForAction("Move to bottom")).toBe("bottom");
    expect(chatMoveForAction("Archive")).toBeUndefined();
  });
});

describe("chat drag and drop", () => {
  const rows = [
    { id: "a", kind: "project-chat" },
    { id: "a1", kind: "worker", parentId: "a" },
    { id: "a2", kind: "worker", parentId: "a" },
    { id: "b", kind: "project-chat" },
    { id: "c", kind: "project-chat" },
    { id: "orphan", kind: "worker" },
  ];
  const drag = { sectionId: "project-1", id: "c" };

  it("uses its own drag type", () => {
    expect(CHAT_DRAG_TYPE).toBe("application/x-code60-project-chat");
  });

  it("drops before a chat on its top half and after its workers on its bottom half", () => {
    expect(chatDrop(rows, "project-1", drag, "a", "before")).toEqual({
      ids: ["c", "a", "b"],
      line: { id: "a", edge: "before" },
    });
    // After `a` means below a's workers, so the line is drawn under its last worker.
    expect(chatDrop(rows, "project-1", drag, "a", "after")).toEqual({
      ids: ["a", "c", "b"],
      line: { id: "a2", edge: "after" },
    });
    expect(chatDrop(rows, "project-1", { sectionId: "project-1", id: "a" }, "c", "after")).toEqual({
      ids: ["b", "c", "a"],
      line: { id: "c", edge: "after" },
    });
  });

  it("refuses drops that change nothing", () => {
    expect(chatDrop(rows, "project-1", drag, "c", "before")).toBeUndefined();
    expect(chatDrop(rows, "project-1", drag, "b", "after")).toBeUndefined();
  });

  it("refuses other projects, worker rows, unknown rows and drags it did not start", () => {
    expect(chatDrop(rows, "project-2", drag, "a", "before")).toBeUndefined();
    expect(chatDrop(rows, "project-1", drag, "a1", "before")).toBeUndefined();
    expect(chatDrop(rows, "project-1", drag, "orphan", "after")).toBeUndefined();
    expect(chatDrop(rows, "project-1", drag, "missing", "after")).toBeUndefined();
    expect(chatDrop(rows, "project-1", undefined, "a", "before")).toBeUndefined();
    expect(
      chatDrop(rows, "project-1", { sectionId: "project-1", id: "a1" }, "b", "before"),
    ).toBeUndefined();
  });

  it("reads the pointer's half of a row", () => {
    expect(dropEdge(109, { top: 100, height: 20 })).toBe("before");
    expect(dropEdge(110, { top: 100, height: 20 })).toBe("after");
  });

  it("shows a pending order with each chat's workers and keeps other rows after", () => {
    expect(chatOrder(rows)).toEqual(["a", "b", "c"]);
    expect(applyChatOrder(rows, ["c", "a", "b"]).map((row) => row.id)).toEqual([
      "c",
      "a",
      "a1",
      "a2",
      "b",
      "orphan",
    ]);
  });
});
