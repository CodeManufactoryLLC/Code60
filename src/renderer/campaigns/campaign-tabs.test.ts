import { expect, it } from "vitest";
import type { CampaignSummary } from "../../bridge/index.js";
import {
  type CampaignItem,
  type CampaignTabs,
  campaignTab,
  noCampaignTabs,
  updateCampaignTabs,
  updateWindowCampaignTabs,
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
  const [original] = two.entries;
  if (!original) throw new Error("Missing form");
  const added = { type: "added", item, form: original, departed: false } as const;
  expect(updateCampaignTabs(two, added)).toEqual({
    entries: [
      { id: -1, item },
      { id: -2, item: file("a.md") },
    ],
    active: -2,
  });
  // Its tab was closed while it was being saved.
  const one = open(noCampaignTabs, "a.md");
  expect(updateCampaignTabs(one, added)).toBe(one);
  const replacement = updateCampaignTabs(noCampaignTabs, { type: "open", item: form });
  expect(updateCampaignTabs(replacement, added)).toBe(replacement);
  expect(updateCampaignTabs(two, { ...added, departed: true })).toEqual({
    entries: [two.entries[1]],
    active: -2,
  });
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

it("A8 removes even unreadable tasks on exit without selecting a neighbor", () => {
  const alpha = { kind: "task", campaignId: "w", taskId: "alpha" } as const;
  const beta = { ...alpha, taskId: "beta" };
  const pull = { kind: "pull", campaignId: "w", number: 8 } as const;
  const form = { kind: "new-task", campaignId: "w" } as const;
  const items = [file("first.md"), alpha, pull, form, file("last.md"), beta];
  const a = items.reduce<CampaignTabs>(
    (state, item) => updateCampaignTabs(state, { type: "open", item }),
    noCampaignTabs,
  );
  const b = updateCampaignTabs(noCampaignTabs, {
    type: "open",
    item: { ...alpha, campaignId: "b" },
  });
  const hidden = {
    tasks: [{ task: { id: "alpha", title: "Alpha" } }],
    pullRequests: [],
  } as unknown as CampaignSummary;
  expect(a.active).toBe(-6);
  expect(campaignTab(hidden, beta)).toBeUndefined();
  expect(campaignTab(hidden, pull)).toBeUndefined();
  const after = updateWindowCampaignTabs({ w: a, b }, "w", { type: "exit" });
  expect(after.b).toBe(b);
  expect(updateWindowCampaignTabs(after, "w", { type: "exit" })).toBe(after);
  expect(after).toEqual({
    w: {
      active: null,
      entries: [
        { id: -1, item: file("first.md") },
        { id: -3, item: pull },
        { id: -4, item: form },
        { id: -5, item: file("last.md") },
      ],
    },
    b: { active: -1, entries: [{ id: -1, item: { ...alpha, campaignId: "b" } }] },
  });
  const kept = after.w as CampaignTabs;
  const restored = {
    ...hidden,
    tasks: [...hidden.tasks, { task: { id: "beta", title: "Beta" } }],
    pullRequests: [{ number: 8, title: "Back" }],
  } as CampaignSummary;
  const labels = (state: CampaignTabs) =>
    state.entries.map(({ item }) => campaignTab(restored, item)?.label);
  expect(labels(kept)).toEqual(["first.md", "PR 8", "Add task", "last.md"]);
  const reopened = updateCampaignTabs(kept, { type: "open", item: beta });
  expect(labels(reopened)).toEqual(["first.md", "PR 8", "Add task", "last.md", "Beta"]);
  expect(reopened.entries.find(({ id }) => id === reopened.active)?.item).toEqual(beta);
  const selected = updateCampaignTabs(a, { type: "select", id: -3 });
  expect(updateCampaignTabs(selected, { type: "exit" })).toEqual({ ...kept, active: -3 });
});
