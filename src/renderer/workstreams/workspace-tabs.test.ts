import { expect, it } from "vitest";
import { noWorkspaceTabs, updateWorkspaceTabs, type WorkspaceTabs } from "./workstream-model.js";

const open = (state: WorkspaceTabs, path: string) =>
  updateWorkspaceTabs(state, { type: "open", path });

it("opens each file once, with ids that never meet a session document's", () => {
  const two = open(open(noWorkspaceTabs, "a.md"), "notes/b.md");
  expect(two).toEqual({
    entries: [
      { id: -1, path: "a.md" },
      { id: -2, path: "notes/b.md" },
    ],
    active: -2,
  });
  const again = open(two, "a.md");
  expect(again.entries).toBe(two.entries);
  expect(again.active).toBe(-1);
  expect(open(again, "a.md")).toBe(again);
});

it("selects, reorders and leaves without losing a tab", () => {
  const two = open(open(noWorkspaceTabs, "a.md"), "b.md");
  expect(updateWorkspaceTabs(two, { type: "select", id: -1 }).active).toBe(-1);
  expect(updateWorkspaceTabs(two, { type: "select", id: -9 })).toBe(two);
  expect(
    updateWorkspaceTabs(two, { type: "move", id: -2, to: 0 }).entries.map((tab) => tab.id),
  ).toEqual([-2, -1]);
  expect(updateWorkspaceTabs(two, { type: "move", id: -2, to: 5 })).toBe(two);
  const left = updateWorkspaceTabs(two, { type: "leave" });
  expect(left).toEqual({ entries: two.entries, active: null });
  expect(updateWorkspaceTabs(left, { type: "leave" })).toBe(left);
});

it("shows the neighbor when the open file closes, then the chat", () => {
  const three = open(open(open(noWorkspaceTabs, "a.md"), "b.md"), "c.md");
  const middle = updateWorkspaceTabs(three, { type: "select", id: -2 });
  expect(updateWorkspaceTabs(middle, { type: "close", id: -2 }).active).toBe(-3);
  expect(updateWorkspaceTabs(three, { type: "close", id: -3 }).active).toBe(-2);
  expect(updateWorkspaceTabs(three, { type: "close", id: -1 }).active).toBe(-3);
  expect(updateWorkspaceTabs(three, { type: "close", id: -9 })).toBe(three);
  const one = open(noWorkspaceTabs, "a.md");
  expect(updateWorkspaceTabs(one, { type: "close", id: -1 })).toEqual(noWorkspaceTabs);
});
