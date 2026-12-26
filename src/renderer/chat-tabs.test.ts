import { expect, it } from "vitest";
import {
  displayedPageTab,
  emptyMainTabs,
  type MainTabAction,
  type MainTabs,
  pageTabChoice,
  pageTabKey,
  pageTabTarget,
  tabAfterClose,
  updateMainTabs,
} from "./chat-tabs.js";
import { initialTabs, updateTabs } from "./tabs.js";

const run = (actions: MainTabAction[], state: MainTabs = emptyMainTabs) =>
  actions.reduce(updateMainTabs, state);
const shape = (state: MainTabs) =>
  state.entries.map((tab) => (tab.kept ? tab.id.toUpperCase() : tab.id));

it("shows plainly chosen chats in one preview tab", () => {
  const state = run([
    { type: "show", id: "a" },
    { type: "show", id: "b", from: "a" },
    { type: "show", id: "c", from: "b" },
  ]);
  expect(shape(state)).toEqual(["c"]);
  expect(updateMainTabs(state, { type: "show", id: "c" })).toBe(state);
});

it("keeps a tab, after which the next plain choice opens beside it", () => {
  const state = run([
    { type: "show", id: "a" },
    { type: "keep", id: "a" },
    { type: "show", id: "b", from: "a" },
    { type: "show", id: "c", from: "b" },
  ]);
  expect(shape(state)).toEqual(["A", "c"]);
  expect(updateMainTabs(state, { type: "keep", id: "a" })).toBe(state);
  expect(updateMainTabs(state, { type: "keep", id: "missing" })).toBe(state);
});

it("keeps a chat chosen to be kept in the preview tab's place", () => {
  const state = run([
    { type: "show", id: "a" },
    { type: "show", id: "b", from: "a", how: "keep" },
  ]);
  expect(shape(state)).toEqual(["B"]);
  expect(shape(updateMainTabs(state, { type: "show", id: "b", how: "keep" }))).toEqual(["B"]);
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
  expect(shape(updateMainTabs(state, { type: "show", id: "b", how: "new" }))).toEqual([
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
  expect(shape(updateMainTabs(state, { type: "move", id: "a", to: 2 }))).toEqual(["B", "C", "A"]);
  expect(shape(updateMainTabs(state, { type: "move", id: "c", to: -4 }))).toEqual(["C", "A", "B"]);
  expect(updateMainTabs(state, { type: "move", id: "b", to: 1 })).toBe(state);
  expect(updateMainTabs(state, { type: "move", id: "missing", to: 0 })).toBe(state);
  expect(shape(updateMainTabs(state, { type: "close", id: "b" }))).toEqual(["A", "C"]);
  expect(updateMainTabs(state, { type: "close", id: "missing" })).toBe(state);
});

it("names the tab that takes a closed tab's place", () => {
  const state = run([
    { type: "show", id: "a", how: "new" },
    { type: "show", id: "b", from: "a", how: "new" },
  ]);
  expect(tabAfterClose(state, "a")).toBe("b");
  expect(tabAfterClose(state, "b")).toBe("a");
  expect(tabAfterClose(state, "missing")).toBeUndefined();
  expect(tabAfterClose(updateMainTabs(state, { type: "close", id: "a" }), "b")).toBeUndefined();
});

it("drops tabs of chats that are gone, but never the shown chat", () => {
  const state = run([
    { type: "show", id: "a", how: "new" },
    { type: "show", id: "b", from: "a", how: "new" },
    { type: "show", id: "c", from: "b", how: "new" },
  ]);
  const known = new Set(["a"]);
  expect(shape(updateMainTabs(state, { type: "prune", known, shown: "c" }))).toEqual(["A", "C"]);
  expect(updateMainTabs(state, { type: "prune", known: new Set(["a", "b", "c"]) })).toBe(state);
});

it("holds chats and pages in one strip that shares the one preview tab", () => {
  const state = run([
    { type: "show", id: "a" },
    { type: "show", id: pageTabKey("settings"), kind: "page", from: "a" },
  ]);
  // A plain choice of a page reuses the preview tab a chat was in, and the other way round.
  expect(state.entries).toEqual([{ id: "page:settings", kind: "page", kept: false }]);
  const kept = run(
    [
      { type: "keep", id: "page:settings" },
      { type: "show", id: "b", from: "page:settings" },
      { type: "show", id: pageTabKey("inbox"), kind: "page", from: "b", how: "new" },
    ],
    state,
  );
  expect(kept.entries).toEqual([
    { id: "page:settings", kind: "page", kept: true },
    { id: "b", kind: "chat", kept: false },
    { id: "page:inbox", kind: "page", kept: true },
  ]);
  // Choosing a destination that has a kept tab focuses it: nothing is added.
  expect(updateMainTabs(kept, { type: "show", id: "page:settings", kind: "page" })).toBe(kept);
});

it("reorders and closes page tabs like chat tabs, down to no tab at all", () => {
  const state = run([
    { type: "show", id: "a", how: "new" },
    { type: "show", id: "page:settings", kind: "page", from: "a", how: "new" },
  ]);
  expect(shape(updateMainTabs(state, { type: "move", id: "page:settings", to: 0 }))).toEqual([
    "PAGE:SETTINGS",
    "A",
  ]);
  const one = updateMainTabs(state, { type: "close", id: "a" });
  expect(tabAfterClose(one, "page:settings")).toBeUndefined();
  expect(updateMainTabs(one, { type: "close", id: "page:settings" }).entries).toEqual([]);
});

it("never prunes a page tab, as pages are never archived", () => {
  const state = run([
    { type: "show", id: "a", how: "new" },
    { type: "show", id: "page:settings", kind: "page", from: "a", how: "new" },
  ]);
  expect(shape(updateMainTabs(state, { type: "prune", known: new Set() }))).toEqual([
    "PAGE:SETTINGS",
  ]);
});

it("drops a project's page tab once its project is gone, and the bare Projects tab once projects exist", () => {
  const state = run([
    { type: "show", id: "a", how: "new" },
    { type: "show", id: "page:projects", kind: "page", from: "a", how: "new" },
    { type: "show", id: "page:projects:p-1", kind: "page", from: "page:projects", how: "new" },
    { type: "show", id: "page:projects:gone", kind: "page", from: "page:projects:p-1", how: "new" },
    { type: "show", id: "page:settings", kind: "page", from: "page:projects:gone", how: "new" },
  ]);
  const known = new Set(["a"]);
  const projects = new Set(["page:projects:p-1"]);
  expect(shape(updateMainTabs(state, { type: "prune", known, projects }))).toEqual([
    "A",
    "PAGE:PROJECTS:P-1",
    "PAGE:SETTINGS",
  ]);
  // The page on show keeps its tab until another takes its place.
  expect(
    shape(updateMainTabs(state, { type: "prune", known, projects, page: "page:projects:gone" })),
  ).toContain("PAGE:PROJECTS:GONE");
  // With no project known, only the bare Projects tab is a project page tab that stays.
  expect(
    shape(updateMainTabs(state, { type: "prune", known, projects: new Set(["page:projects"]) })),
  ).toEqual(["A", "PAGE:PROJECTS", "PAGE:SETTINGS"]);
  // Until the projects are known, every page tab stays.
  expect(updateMainTabs(state, { type: "prune", known: new Set(["a"]) })).toBe(state);
});

it("keys a page tab by the page an id opens, retired ids included, and a Settings section", () => {
  expect(pageTabKey("settings")).toBe("page:settings");
  expect(pageTabKey("system")).toBe("page:settings");
  expect(pageTabKey("automations")).toBe("page:schedules");
  expect(pageTabKey("settings", "appearance")).toBe("page:settings:appearance");
  // A section belongs to Settings alone.
  expect(pageTabKey("inbox", "appearance")).toBe("page:inbox");
  expect(pageTabTarget("page:settings:appearance")).toEqual({
    page: "settings",
    section: "appearance",
  });
  expect(pageTabTarget("page:inbox")).toEqual({ page: "inbox", section: null });
  expect(pageTabTarget("chat-1")).toBeUndefined();
  expect(pageTabTarget("page:nonsense")).toBeUndefined();
  // A section is read only on Settings, and only a real one.
  expect(pageTabTarget("page:inbox:appearance")).toBeUndefined();
  expect(pageTabTarget("page:settings:nonsense")).toBeUndefined();
});

it("names the page tab on show: none on Chats or with no tab open", () => {
  const settings = updateTabs(initialTabs, { type: "open", id: "system" });
  expect(displayedPageTab(settings, null)).toBe("page:settings");
  expect(displayedPageTab(settings, "appearance")).toBe("page:settings:appearance");
  expect(displayedPageTab(initialTabs, "appearance")).toBeUndefined();
  expect(displayedPageTab(updateTabs(settings, { type: "clear" }), null)).toBeUndefined();
});

it("reads what a click on a page entry asks of the tabs", () => {
  const entry = { getAttribute: (name: string) => (name === "data-page-tab-choice" ? "" : null) };
  const event = (type: string, change: { button?: number; metaKey?: boolean } = {}) => ({
    type,
    button: 0,
    metaKey: false,
    ctrlKey: false,
    ...change,
    composedPath: () => [{}, entry] as unknown as EventTarget[],
  });
  expect(pageTabChoice(event("click"))).toEqual({ how: undefined, open: false });
  expect(pageTabChoice(event("dblclick"))).toEqual({ how: "keep", open: false });
  expect(pageTabChoice(event("click", { metaKey: true }))).toEqual({ how: "new", open: false });
  expect(pageTabChoice(event("auxclick", { button: 1 }))).toEqual({ how: "new", open: true });
  expect(pageTabChoice(event("auxclick", { button: 2 }))).toBeUndefined();
  expect(pageTabChoice({ ...event("click"), composedPath: () => [] })).toBeUndefined();
});

it("keys a project's page tab by the project, so each project has a tab of its own", () => {
  expect(pageTabKey("projects", null, "p-1")).toBe("page:projects:p-1");
  expect(pageTabKey("projects")).toBe("page:projects");
  // A project belongs to the Projects page alone.
  expect(pageTabKey("inbox", null, "p-1")).toBe("page:inbox");
  expect(pageTabTarget("page:projects:p-1")).toEqual({
    page: "projects",
    section: null,
    project: "p-1",
  });
  // A stored ID may hold the separator itself.
  expect(pageTabTarget("page:projects:a:b")?.project).toBe("a:b");
  expect(pageTabTarget("page:projects")).toEqual({ page: "projects", section: null });
  expect(pageTabTarget("page:projects:")).toBeUndefined();
  expect(pageTabTarget("page:settings:p-1")).toBeUndefined();
  const projects = updateTabs(initialTabs, { type: "open", id: "projects" });
  expect(displayedPageTab(projects, null, "p-2")).toBe("page:projects:p-2");
  expect(displayedPageTab(projects, null)).toBe("page:projects");
});
