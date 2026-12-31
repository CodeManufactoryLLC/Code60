import { expect, it } from "vitest";
import type { CampaignSummary } from "../../bridge/index.js";
import {
  type CampaignDocument,
  type CampaignTabs,
  campaignTab,
  noCampaignTabs,
  updateCampaignTabs,
  updateWindowCampaignTabs,
} from "./campaign-model.js";

const file = (path: string): CampaignDocument => ({ kind: "file", campaignId: "w", path });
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

it("keeps Home and a file in the strip with their own titles", () => {
  const summary = { title: "Orders" } as CampaignSummary;
  const tabs = open(
    updateCampaignTabs(noCampaignTabs, {
      type: "open",
      item: { kind: "home", campaignId: "w" },
    }),
    "notes/b.md",
  );
  expect(tabs.entries.map(({ item }) => campaignTab(summary, item))).toEqual([
    { label: "Campaign Home", title: "Orders", icon: "home" },
    { label: "b.md", title: "notes/b.md", icon: "document" },
  ]);
});

it("deactivates only the departing campaign and keeps file tabs in order", () => {
  const a = open(open(noCampaignTabs, "first.md"), "last.md");
  const b = updateCampaignTabs(noCampaignTabs, {
    type: "open",
    item: { kind: "home", campaignId: "b" },
  });
  const after = updateWindowCampaignTabs({ w: a, b }, "w", { type: "leave" });
  expect(after.b).toBe(b);
  expect(after.w).toEqual({ entries: a.entries, active: null });
  expect(updateWindowCampaignTabs(after, "w", { type: "leave" })).toBe(after);
});
