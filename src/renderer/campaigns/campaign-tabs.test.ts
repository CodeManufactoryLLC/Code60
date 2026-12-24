import { expect, it } from "vitest";
import type { CampaignSummary } from "../../bridge/index.js";
import {
  type CampaignItem,
  type CampaignTabs,
  campaignTab,
  noCampaignTabs,
  updateCampaignTabs,
} from "./campaign-model.js";

const file = (path: string): CampaignItem => ({ kind: "file", campaignId: "w", path });
const open = (state: CampaignTabs, path: string) =>
  updateCampaignTabs(state, { type: "open", item: file(path) });

it("opens each file once, with ids that never meet a session document's", () => {
  const two = open(open(noCampaignTabs, "a.md"), "notes/b.md");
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
  const two = open(open(noCampaignTabs, "a.md"), "b.md");
  expect(updateCampaignTabs(two, { type: "select", id: -1 }).active).toBe(-1);
  expect(updateCampaignTabs(two, { type: "select", id: -9 })).toBe(two);
  expect(
    updateCampaignTabs(two, { type: "move", id: -2, to: 0 }).entries.map((tab) => tab.id),
  ).toEqual([-2, -1]);
  expect(updateCampaignTabs(two, { type: "move", id: -2, to: 5 })).toBe(two);
  const left = updateCampaignTabs(two, { type: "leave" });
  expect(left).toEqual({ entries: two.entries, active: null });
  expect(updateCampaignTabs(left, { type: "leave" })).toBe(left);
});

it("shows the neighbor when the open file closes, then the chat", () => {
  const three = open(open(open(noCampaignTabs, "a.md"), "b.md"), "c.md");
  const middle = updateCampaignTabs(three, { type: "select", id: -2 });
  expect(updateCampaignTabs(middle, { type: "close", id: -2 }).active).toBe(-3);
  expect(updateCampaignTabs(three, { type: "close", id: -3 }).active).toBe(-2);
  expect(updateCampaignTabs(three, { type: "close", id: -1 }).active).toBe(-3);
  expect(updateCampaignTabs(three, { type: "close", id: -9 })).toBe(three);
  const one = open(noCampaignTabs, "a.md");
  expect(updateCampaignTabs(one, { type: "close", id: -1 })).toEqual(noCampaignTabs);
});

it("turns the new task's form into the saved task's tab, in place", () => {
  const form: CampaignItem = { kind: "new-task", campaignId: "w" };
  const item: CampaignItem = { kind: "task", campaignId: "w", taskId: "t" };
  const two = open(updateCampaignTabs(noCampaignTabs, { type: "open", item: form }), "a.md");
  expect(updateCampaignTabs(two, { type: "added", item })).toEqual({
    entries: [
      { id: -1, item },
      { id: -2, item: file("a.md") },
    ],
    active: -2,
  });
  // Its tab was closed while it was being saved.
  const one = open(noCampaignTabs, "a.md");
  expect(updateCampaignTabs(one, { type: "added", item })).toBe(one);
});

it("names each kind of tab, and none for what the campaign does not list", () => {
  const summary = {
    tasks: [{ task: { id: "t", title: "Write it" } }],
    pullRequests: [{ number: 7, title: "Change" }],
  } as unknown as CampaignSummary;
  const label = (item: CampaignItem) => campaignTab(summary, item)?.label;
  expect(label(file("notes/b.md"))).toBe("b.md");
  expect(label({ kind: "new-task", campaignId: "w" })).toBe("Add task");
  expect(label({ kind: "task", campaignId: "w", taskId: "t" })).toBe("Write it");
  expect(label({ kind: "task", campaignId: "w", taskId: "gone" })).toBeUndefined();
  expect(label({ kind: "pull", campaignId: "w", number: 7 })).toBe("PR 7");
  expect(label({ kind: "pull", campaignId: "w", number: 8 })).toBeUndefined();
});
