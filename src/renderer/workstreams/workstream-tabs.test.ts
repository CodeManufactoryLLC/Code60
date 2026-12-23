import { expect, it } from "vitest";
import type { WorkstreamSummary } from "../../bridge/index.js";
import {
  noWorkstreamTabs,
  updateWorkstreamTabs,
  type WorkstreamItem,
  type WorkstreamTabs,
  workstreamTab,
} from "./workstream-model.js";

const file = (path: string): WorkstreamItem => ({ kind: "file", workstreamId: "w", path });
const open = (state: WorkstreamTabs, path: string) =>
  updateWorkstreamTabs(state, { type: "open", item: file(path) });

it("opens each file once, with ids that never meet a session document's", () => {
  const two = open(open(noWorkstreamTabs, "a.md"), "notes/b.md");
  expect(two).toEqual({
    entries: [
      { id: -1, item: file("a.md") },
      { id: -2, item: file("notes/b.md") },
    ],
    active: -2,
  });
  const again = open(two, "a.md");
  expect(again.entries).toBe(two.entries);
  expect(again.active).toBe(-1);
  expect(open(again, "a.md")).toBe(again);
});

it("selects, reorders and leaves without losing a tab", () => {
  const two = open(open(noWorkstreamTabs, "a.md"), "b.md");
  expect(updateWorkstreamTabs(two, { type: "select", id: -1 }).active).toBe(-1);
  expect(updateWorkstreamTabs(two, { type: "select", id: -9 })).toBe(two);
  expect(
    updateWorkstreamTabs(two, { type: "move", id: -2, to: 0 }).entries.map((tab) => tab.id),
  ).toEqual([-2, -1]);
  expect(updateWorkstreamTabs(two, { type: "move", id: -2, to: 5 })).toBe(two);
  const left = updateWorkstreamTabs(two, { type: "leave" });
  expect(left).toEqual({ entries: two.entries, active: null });
  expect(updateWorkstreamTabs(left, { type: "leave" })).toBe(left);
});

it("shows the neighbor when the open file closes, then the chat", () => {
  const three = open(open(open(noWorkstreamTabs, "a.md"), "b.md"), "c.md");
  const middle = updateWorkstreamTabs(three, { type: "select", id: -2 });
  expect(updateWorkstreamTabs(middle, { type: "close", id: -2 }).active).toBe(-3);
  expect(updateWorkstreamTabs(three, { type: "close", id: -3 }).active).toBe(-2);
  expect(updateWorkstreamTabs(three, { type: "close", id: -1 }).active).toBe(-3);
  expect(updateWorkstreamTabs(three, { type: "close", id: -9 })).toBe(three);
  const one = open(noWorkstreamTabs, "a.md");
  expect(updateWorkstreamTabs(one, { type: "close", id: -1 })).toEqual(noWorkstreamTabs);
});

it("turns the new task's form into the saved task's tab, in place", () => {
  const form: WorkstreamItem = { kind: "new-task", workstreamId: "w" };
  const item: WorkstreamItem = { kind: "task", workstreamId: "w", taskId: "t" };
  const two = open(updateWorkstreamTabs(noWorkstreamTabs, { type: "open", item: form }), "a.md");
  expect(updateWorkstreamTabs(two, { type: "added", item })).toEqual({
    entries: [
      { id: -1, item },
      { id: -2, item: file("a.md") },
    ],
    active: -2,
  });
  // Its tab was closed while it was being saved.
  const one = open(noWorkstreamTabs, "a.md");
  expect(updateWorkstreamTabs(one, { type: "added", item })).toBe(one);
});

it("names each kind of tab, and none for what the workstream does not list", () => {
  const summary = {
    tasks: [{ task: { id: "t", title: "Write it" } }],
    pullRequests: [{ number: 7, title: "Change" }],
  } as unknown as WorkstreamSummary;
  const label = (item: WorkstreamItem) => workstreamTab(summary, item)?.label;
  expect(label(file("notes/b.md"))).toBe("b.md");
  expect(label({ kind: "new-task", workstreamId: "w" })).toBe("Add task");
  expect(label({ kind: "task", workstreamId: "w", taskId: "t" })).toBe("Write it");
  expect(label({ kind: "task", workstreamId: "w", taskId: "gone" })).toBeUndefined();
  expect(label({ kind: "pull", workstreamId: "w", number: 7 })).toBe("PR 7");
  expect(label({ kind: "pull", workstreamId: "w", number: 8 })).toBeUndefined();
});
