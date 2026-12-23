import { expect, it } from "vitest";
import {
  type ChatTabAction,
  type ChatTabs,
  emptyChatTabs,
  tabAfterClose,
  updateChatTabs,
} from "./chat-tabs.js";

const run = (actions: ChatTabAction[], state: ChatTabs = emptyChatTabs) =>
  actions.reduce(updateChatTabs, state);
const shape = (state: ChatTabs) =>
  state.entries.map((tab) => (tab.kept ? tab.id.toUpperCase() : tab.id));

it("shows plainly chosen chats in one preview tab", () => {
  const state = run([
    { type: "show", id: "a" },
    { type: "show", id: "b", from: "a" },
    { type: "show", id: "c", from: "b" },
  ]);
  expect(shape(state)).toEqual(["c"]);
  expect(updateChatTabs(state, { type: "show", id: "c" })).toBe(state);
});

it("keeps a tab, after which the next plain choice opens beside it", () => {
  const state = run([
    { type: "show", id: "a" },
    { type: "keep", id: "a" },
    { type: "show", id: "b", from: "a" },
    { type: "show", id: "c", from: "b" },
  ]);
  expect(shape(state)).toEqual(["A", "c"]);
  expect(updateChatTabs(state, { type: "keep", id: "a" })).toBe(state);
  expect(updateChatTabs(state, { type: "keep", id: "missing" })).toBe(state);
});

it("keeps a chat chosen to be kept in the preview tab's place", () => {
  const state = run([
    { type: "show", id: "a" },
    { type: "show", id: "b", from: "a", how: "keep" },
  ]);
  expect(shape(state)).toEqual(["B"]);
  expect(shape(updateChatTabs(state, { type: "show", id: "b", how: "keep" }))).toEqual(["B"]);
});

it("opens a chat in a new kept tab beside the current one, leaving the preview tab", () => {
  const state = run([
    { type: "show", id: "a" },
    { type: "keep", id: "a" },
    { type: "show", id: "b", from: "a" },
    { type: "show", id: "c", from: "a", how: "new" },
  ]);
  expect(shape(state)).toEqual(["A", "C", "b"]);
  // An open chat chosen again is only kept, never duplicated.
  expect(shape(updateChatTabs(state, { type: "show", id: "b", how: "new" }))).toEqual([
    "A",
    "C",
    "B",
  ]);
  expect(shape(run([{ type: "show", id: "x", from: "gone", how: "new" }], state))).toEqual([
    "A",
    "C",
    "b",
    "X",
  ]);
});

it("closes and reorders tabs", () => {
  const state = run([
    { type: "show", id: "a", how: "new" },
    { type: "show", id: "b", from: "a", how: "new" },
    { type: "show", id: "c", from: "b", how: "new" },
  ]);
  expect(shape(updateChatTabs(state, { type: "move", id: "a", to: 2 }))).toEqual(["B", "C", "A"]);
  expect(shape(updateChatTabs(state, { type: "move", id: "c", to: -4 }))).toEqual(["C", "A", "B"]);
  expect(updateChatTabs(state, { type: "move", id: "b", to: 1 })).toBe(state);
  expect(updateChatTabs(state, { type: "move", id: "missing", to: 0 })).toBe(state);
  expect(shape(updateChatTabs(state, { type: "close", id: "b" }))).toEqual(["A", "C"]);
  expect(updateChatTabs(state, { type: "close", id: "missing" })).toBe(state);
});

it("names the tab that takes a closed tab's place", () => {
  const state = run([
    { type: "show", id: "a", how: "new" },
    { type: "show", id: "b", from: "a", how: "new" },
  ]);
  expect(tabAfterClose(state, "a")).toBe("b");
  expect(tabAfterClose(state, "b")).toBe("a");
  expect(tabAfterClose(state, "missing")).toBeUndefined();
  expect(tabAfterClose(updateChatTabs(state, { type: "close", id: "a" }), "b")).toBeUndefined();
});

it("drops tabs of chats that are gone, but never the shown chat", () => {
  const state = run([
    { type: "show", id: "a", how: "new" },
    { type: "show", id: "b", from: "a", how: "new" },
    { type: "show", id: "c", from: "b", how: "new" },
  ]);
  const known = new Set(["a"]);
  expect(shape(updateChatTabs(state, { type: "prune", known, shown: "c" }))).toEqual(["A", "C"]);
  expect(updateChatTabs(state, { type: "prune", known: new Set(["a", "b", "c"]) })).toBe(state);
});
