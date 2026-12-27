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
const ids = (state: MainTabs) => state.entries.map((tab) => tab.id);

it("opens each chosen chat in its own tab beside the current one, without duplicating open tabs", () => {
  const state = run([
    { type: "show", id: "a" },
    { type: "show", id: "b", from: "a" },
    { type: "show", id: "c", from: "a" },
  ]);
  expect(ids(state)).toEqual(["a", "c", "b"]);
  // An open chat chosen again focuses its existing tab: nothing is added.
  expect(updateMainTabs(state, { type: "show", id: "b" })).toBe(state);
  expect(ids(run([{ type: "show", id: "x", from: "gone" }], state))).toEqual(["a", "c", "b", "x"]);
});

it("closes and reorders tabs", () => {
  const state = run([
    { type: "show", id: "a" },
    { type: "show", id: "b", from: "a" },
    { type: "show", id: "c", from: "b" },
  ]);
  expect(ids(updateMainTabs(state, { type: "move", id: "a", to: 2 }))).toEqual(["b", "c", "a"]);
  expect(ids(updateMainTabs(state, { type: "move", id: "c", to: -4 }))).toEqual(["c", "a", "b"]);
  expect(updateMainTabs(state, { type: "move", id: "b", to: 1 })).toBe(state);
  expect(updateMainTabs(state, { type: "move", id: "missing", to: 0 })).toBe(state);
  expect(ids(updateMainTabs(state, { type: "close", id: "b" }))).toEqual(["a", "c"]);
  expect(updateMainTabs(state, { type: "close", id: "missing" })).toBe(state);
});

it("names the tab that takes a closed tab's place", () => {
  const state = run([
    { type: "show", id: "a" },
    { type: "show", id: "b", from: "a" },
  ]);
  expect(tabAfterClose(state, "a")).toBe("b");
  expect(tabAfterClose(state, "b")).toBe("a");
  expect(tabAfterClose(state, "missing")).toBeUndefined();
  expect(tabAfterClose(updateMainTabs(state, { type: "close", id: "a" }), "b")).toBeUndefined();
});

it("drops tabs of chats that are gone, but never the shown chat", () => {
  const state = run([
    { type: "show", id: "a" },
    { type: "show", id: "b", from: "a" },
    { type: "show", id: "c", from: "b" },
  ]);
  const known = new Set(["a"]);
  expect(ids(updateMainTabs(state, { type: "prune", known, shown: "c" }))).toEqual(["a", "c"]);
  expect(updateMainTabs(state, { type: "prune", known: new Set(["a", "b", "c"]) })).toBe(state);
});

it("holds chats and pages in one strip, keeping each opened destination in its own tab", () => {
  const state = run([
    { type: "show", id: "a" },
    { type: "show", id: pageTabKey("settings"), kind: "page", from: "a" },
    { type: "show", id: "b", from: "page:settings" },
    { type: "show", id: pageTabKey("inbox"), kind: "page", from: "b" },
  ]);
  expect(state.entries).toEqual([
    { id: "a", kind: "chat" },
    { id: "page:settings", kind: "page" },
    { id: "b", kind: "chat" },
    { id: "page:inbox", kind: "page" },
  ]);
  // Choosing a destination that already has a tab focuses it: nothing is added.
  expect(updateMainTabs(state, { type: "show", id: "page:settings", kind: "page" })).toBe(state);
});

it("reorders and closes page tabs like chat tabs, down to no tab at all", () => {
  const state = run([
    { type: "show", id: "a" },
    { type: "show", id: "page:settings", kind: "page", from: "a" },
  ]);
  expect(ids(updateMainTabs(state, { type: "move", id: "page:settings", to: 0 }))).toEqual([
    "page:settings",
    "a",
  ]);
  const one = updateMainTabs(state, { type: "close", id: "a" });
  expect(tabAfterClose(one, "page:settings")).toBeUndefined();
  expect(updateMainTabs(one, { type: "close", id: "page:settings" }).entries).toEqual([]);
});

it("never prunes a page tab, as pages are never archived", () => {
  const state = run([
    { type: "show", id: "a" },
    { type: "show", id: "page:settings", kind: "page", from: "a" },
  ]);
  expect(ids(updateMainTabs(state, { type: "prune", known: new Set() }))).toEqual([
    "page:settings",
  ]);
});

it("drops a project's page tab once its project is gone, and the bare Projects tab once projects exist", () => {
  const state = run([
    { type: "show", id: "a" },
    { type: "show", id: "page:projects", kind: "page", from: "a" },
    { type: "show", id: "page:projects:p-1", kind: "page", from: "page:projects" },
    { type: "show", id: "page:projects:gone", kind: "page", from: "page:projects:p-1" },
    { type: "show", id: "page:settings", kind: "page", from: "page:projects:gone" },
  ]);
  const known = new Set(["a"]);
  const projects = new Set(["page:projects:p-1"]);
  expect(ids(updateMainTabs(state, { type: "prune", known, projects }))).toEqual([
    "a",
    "page:projects:p-1",
    "page:settings",
  ]);
  // The page on show keeps its tab until another takes its place.
  expect(
    ids(updateMainTabs(state, { type: "prune", known, projects, page: "page:projects:gone" })),
  ).toContain("page:projects:gone");
  // With no project known, only the bare Projects tab is a project page tab that stays.
  expect(
    ids(updateMainTabs(state, { type: "prune", known, projects: new Set(["page:projects"]) })),
  ).toEqual(["a", "page:projects", "page:settings"]);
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

it("detects middle-clicks on page entries so they open their tab", () => {
  const entry = { getAttribute: (name: string) => (name === "data-page-tab-choice" ? "" : null) };
  const event = (type: string, button = 0) => ({
    type,
    button,
    composedPath: () => [{}, entry] as unknown as EventTarget[],
  });
  expect(pageTabChoice(event("click"))).toBe(false);
  expect(pageTabChoice(event("dblclick"))).toBe(false);
  expect(pageTabChoice(event("auxclick", 1))).toBe(true);
  expect(pageTabChoice(event("auxclick", 2))).toBe(false);
  expect(pageTabChoice({ ...event("auxclick", 1), composedPath: () => [] })).toBe(false);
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
