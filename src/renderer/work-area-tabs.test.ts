import { expect, it, vi } from "vitest";
import type { CustomAgentSummary, DesktopRun, OrchestrationChat } from "../bridge/index.js";
import { type MainTabs, updateMainTabs } from "./chat-tabs.js";
import { handleIconUrl } from "./handle-icon.js";
import {
  chatIconUrls,
  chatMode,
  chatViewsHost,
  knownChats,
  stripSelection,
  stripTabs,
  withMember,
  workAreaActions,
  workingChatIds,
} from "./work-area-tabs.js";

const tabs: MainTabs = {
  entries: [
    { id: "a", kind: "chat", kept: true },
    { id: "b", kind: "chat", kept: false },
  ],
};
const appearance = { id: "page:settings:appearance", kind: "page", kept: false } as const;
const withPage: MainTabs = { entries: [...tabs.entries, appearance] };
type Context = Parameters<typeof workAreaActions>[0];
const blankOf = (change: { open?: boolean; shown?: boolean } = {}) => ({
  open: false,
  shown: false,
  set: vi.fn(),
  ...change,
});
const extraOf = (active: number | null = null) => ({
  tabs: [{ id: -1 }, { id: -2 }],
  active,
  act: vi.fn(),
});

function setup(
  change: {
    tabs?: MainTabs;
    displayed?: string | undefined;
    open?: Context["open"];
    blank?: ReturnType<typeof blankOf>;
    extra?: ReturnType<typeof extraOf>;
  } = {},
) {
  const blank = change.blank ?? blankOf();
  const extra = change.extra ?? extraOf();
  const context = {
    tabs: change.tabs ?? tabs,
    shown: "a" as string | undefined,
    displayed: "displayed" in change ? change.displayed : ("a" as string | undefined),
    blank,
    extra,
    dispatch: vi.fn(),
    open: vi.fn(change.open ?? (async () => true)),
    showPage: vi.fn(),
    showChats: vi.fn(),
    clear: vi.fn(),
  };
  return { context, blank, extra, actions: workAreaActions(context) };
}

it("names each open tab: a chat it cannot name is just Chat, a page has its name", () => {
  expect(stripTabs(withPage, [{ id: "a", label: "Plan", role: "orchestrator" }])).toEqual([
    { id: "a", kind: "chat", kept: true, label: "Plan" },
    { id: "b", kind: "chat", kept: false, label: "Chat" },
    {
      id: "page:settings:appearance",
      kind: "page",
      kept: false,
      label: "Appearance",
      icon: "settings",
    },
  ]);
  expect(
    stripTabs(
      tabs,
      [{ id: "a", label: "Plan", role: "orchestrator" }],
      new Set(["a"]),
      new Map([["a", "/icons/fox-blue.svg"]]),
    ),
  ).toEqual([
    {
      id: "a",
      kind: "chat",
      kept: true,
      label: "Plan",
      working: true,
      iconUrl: "/icons/fox-blue.svg",
    },
    { id: "b", kind: "chat", kept: false, label: "Chat", working: false },
  ]);
});

it("names a project's page tab for its project, and Projects while it has no name", () => {
  const projectTabs: MainTabs = {
    entries: [
      { id: "page:projects:p-1", kind: "page", kept: true },
      { id: "page:projects:p-2", kind: "page", kept: false },
    ],
  };
  expect(
    stripTabs(projectTabs, [], undefined, undefined, new Map([["page:projects:p-1", "alpha"]])),
  ).toEqual([
    { id: "page:projects:p-1", kind: "page", kept: true, label: "alpha", icon: "folder" },
    { id: "page:projects:p-2", kind: "page", kept: false, label: "Projects", icon: "folder" },
  ]);
});

it("resolves origami figures for project chats, Work Owners, assistants and workers", () => {
  const fox = { animal: "fox", color: "blue", name: "Blue Fox" } as const;
  const swan = { animal: "swan", color: "pink", name: "Pink Swan" } as const;
  const star = { shape: "ninja-star", color: "green", name: "Green Ninja Star" } as const;
  const chats = [
    { kind: "project", run: { id: "owner-1" }, campaign: { id: "c-1" }, handle: fox },
    { kind: "project", run: { id: "owner-2" }, campaign: { id: "c-2" } },
    { kind: "project", run: { id: "proj-1" }, handle: fox },
    { kind: "relay", conversationId: "asst-chat", customAgentId: "asst-1" },
    { kind: "relay", conversationId: "relay-1" },
  ] as unknown as OrchestrationChat[];
  const runs = [{ record: { id: "worker-1", handle: swan } }] as unknown as DesktopRun[];
  const customAgents = [{ id: "asst-1", handle: star }] as unknown as CustomAgentSummary[];
  const icons = chatIconUrls(chats, runs, customAgents);
  expect(icons.get("owner-1")).toBe(handleIconUrl(fox));
  expect(icons.has("owner-2")).toBe(false);
  expect(icons.get("proj-1")).toBe(handleIconUrl(fox));
  expect(icons.get("asst-chat")).toBe(handleIconUrl(star));
  expect(icons.get("worker-1")).toBe(handleIconUrl(swan));
  expect(icons.has("relay-1")).toBe(false);
});

it("marks chats and runs whose status is running or queued as working", () => {
  const chats = [
    { kind: "project", run: { id: "chat-1", status: "running" } },
    { kind: "project", run: { id: "chat-2", status: "waiting" } },
    { kind: "relay", conversationId: "relay-1", run: { id: "relay-run", status: "queued" } },
  ] as unknown as OrchestrationChat[];
  const runs = [
    { record: { id: "worker-1", status: "running" } },
    { record: { id: "worker-2", status: "completed" }, view: { status: "running" } },
    { record: { id: "worker-3", status: "idle" } },
  ] as unknown as DesktopRun[];
  expect([...workingChatIds(chats, runs)]).toEqual(["chat-1", "relay-run", "worker-1", "worker-2"]);
});

it("knows every chat a tab may point at: unarchived conversations and all runs", () => {
  const chats = [
    { kind: "project", run: { id: "chat-1" } },
    { kind: "project", run: { id: "old" }, archived: true },
    { kind: "relay", conversationId: "relay-1" },
    { kind: "project" },
  ] as unknown as OrchestrationChat[];
  const runs = [{ record: { id: "worker-1" } }] as unknown as DesktopRun[];
  expect([...knownChats(chats, runs)]).toEqual(["chat-1", "relay-1", "worker-1"]);
});

it("marks the chat as selected unless a campaign document or the New tab fills the work area", () => {
  expect(stripSelection("a")).toEqual({ kind: "tab", id: "a" });
  expect(stripSelection("page:inbox")).toEqual({ kind: "tab", id: "page:inbox" });
  expect(stripSelection("a", extraOf(-1))).toEqual({ kind: "document", id: -1 });
  expect(stripSelection("a", extraOf(), { shown: true })).toEqual({ kind: "blank" });
  expect(stripSelection("a", extraOf(-2), { shown: true })).toEqual({ kind: "document", id: -2 });
  expect(stripSelection("a", undefined, { shown: false })).toEqual({ kind: "tab", id: "a" });
  expect(stripSelection(undefined)).toBeUndefined();
});

it("opens another chat's tab, and only leaves what is over the chat already on show", () => {
  const { context, blank, actions } = setup();
  actions.openTab("b");
  expect(context.open).toHaveBeenCalledWith("b");
  expect(blank.set).not.toHaveBeenCalled();
  const over = setup({ blank: blankOf({ open: true, shown: true }), extra: extraOf(-1) });
  over.actions.openTab("a");
  expect(over.context.open).not.toHaveBeenCalled();
  expect(over.blank.set).toHaveBeenCalledWith({ open: true, shown: false });
  expect(over.extra.act).toHaveBeenCalledWith({ type: "leave" });
});

it("closes a tab that is not on show at once", () => {
  const { context, actions } = setup();
  actions.closeTab("b");
  expect(context.dispatch.mock.calls).toEqual([[{ type: "close", id: "b" }]]);
  expect(context.open).not.toHaveBeenCalled();
});

it("closes the shown chat's tab only once the tab taking its place is on show", async () => {
  const { context, actions } = setup();
  actions.closeTab("a");
  expect(context.open).toHaveBeenCalledWith("b");
  await vi.waitFor(() => expect(context.dispatch).toHaveBeenCalledWith({ type: "close", id: "a" }));
  const refused = setup({ open: async () => false });
  refused.actions.closeTab("a");
  await refused.context.open.mock.results[0]?.value;
  expect(refused.context.dispatch).not.toHaveBeenCalled();
});

it("closes the last tab too, which leaves the default page on show", () => {
  const last = setup({ tabs: updateMainTabs(tabs, { type: "close", id: "b" }) });
  last.actions.closeTab("a");
  expect(last.context.open).not.toHaveBeenCalled();
  expect(last.context.dispatch).toHaveBeenCalledWith({ type: "close", id: "a" });
  expect(last.context.clear).toHaveBeenCalledOnce();
});

it("opens a page tab on its page, and a chat tab from behind a page", () => {
  const { context, actions } = setup({ tabs: withPage });
  actions.openTab("page:settings:appearance");
  expect(context.showPage).toHaveBeenCalledWith("page:settings:appearance");
  expect(context.open).not.toHaveBeenCalled();
  const behind = setup({ tabs: withPage, displayed: "page:settings:appearance" });
  // The chat on show behind a page needs no opening: Chats comes back with it. Another opens.
  behind.actions.openTab("a");
  expect(behind.context.showChats).toHaveBeenCalledOnce();
  expect(behind.context.open).not.toHaveBeenCalled();
  behind.actions.openTab("b");
  expect(behind.context.open).toHaveBeenCalledWith("b");
  behind.actions.openTab("page:settings:appearance");
  expect(behind.context.showPage).not.toHaveBeenCalled();
});

it("closes the page on show for the tab beside it, chat or page", async () => {
  const page = setup({ tabs: withPage, displayed: "page:settings:appearance" });
  page.actions.closeTab("page:settings:appearance");
  expect(page.context.open).toHaveBeenCalledWith("b");
  await vi.waitFor(() =>
    expect(page.context.dispatch).toHaveBeenCalledWith({
      type: "close",
      id: "page:settings:appearance",
    }),
  );
  const chat = setup({
    tabs: { entries: [{ id: "a", kind: "chat", kept: true }, appearance] },
  });
  chat.actions.closeTab("a");
  expect(chat.context.showPage).toHaveBeenCalledWith("page:settings:appearance");
  expect(chat.context.dispatch).toHaveBeenCalledWith({ type: "close", id: "a" });
  expect(chat.context.open).not.toHaveBeenCalled();
});

it("closes the New tab for the last tab, or the default page, when its chat has no tab", () => {
  const none = setup({ tabs: { entries: [] }, blank: blankOf({ open: true, shown: true }) });
  none.actions.closeBlank();
  expect(none.blank.set).toHaveBeenLastCalledWith({ open: false, shown: false });
  expect(none.context.clear).toHaveBeenCalledOnce();
  const gone = setup({
    tabs: { entries: [appearance] },
    blank: blankOf({ open: true, shown: true }),
  });
  gone.actions.closeBlank();
  expect(gone.context.showPage).toHaveBeenCalledWith("page:settings:appearance");
  // Its chat's own tab takes the work area back, as before.
  const back = setup({ blank: blankOf({ open: true, shown: true }) });
  back.actions.closeBlank();
  expect(back.context.clear).not.toHaveBeenCalled();
  expect(back.context.showPage).not.toHaveBeenCalled();
});

it("moves a tab and a campaign document among their own kind", () => {
  const { context, extra, actions } = setup();
  actions.moveTab("b", 0);
  actions.moveDocument(-2, 0);
  expect(context.dispatch).toHaveBeenCalledWith({ type: "move", id: "b", to: 0 });
  expect(extra.act).toHaveBeenCalledWith({ type: "move", id: -2, to: 0 });
  actions.closeDocument(-1);
  expect(extra.act).toHaveBeenLastCalledWith({ type: "close", id: -1 });
});

it("opens one New tab, shows it again, and closes it", () => {
  const { context, blank, extra, actions } = setup({ extra: extraOf(-1) });
  actions.newTab();
  expect(extra.act).toHaveBeenCalledWith({ type: "leave" });
  // From a page or the default page, the New tab brings Chats back to fill.
  expect(context.showChats).toHaveBeenCalledOnce();
  expect(blank.set).toHaveBeenLastCalledWith({ open: true, shown: true });
  actions.showBlank();
  expect(blank.set).toHaveBeenLastCalledWith({ open: true, shown: true });
  actions.closeBlank();
  expect(blank.set).toHaveBeenLastCalledWith({ open: false, shown: false });
});

it("leaves the New tab for a campaign document", () => {
  const { blank, extra, actions } = setup({ blank: blankOf({ open: true, shown: true }) });
  actions.openDocument(-2);
  expect(blank.set).toHaveBeenCalledWith({ open: true, shown: false });
  expect(extra.act).toHaveBeenCalledWith({ type: "select", id: -2 });
});

it("runs the shown chat, pauses other open tabs and drops the rest", () => {
  expect(chatMode({ selected: true, open: true, busy: false })).toBe("visible");
  expect(chatMode({ selected: false, open: true, busy: false })).toBe("hidden");
  expect(chatMode({ selected: false, open: false, busy: false })).toBeUndefined();
});

it("keeps a chat running while work started in it is unfinished, even with its tab closed", () => {
  expect(chatMode({ selected: false, open: true, busy: true })).toBe("visible");
  expect(chatMode({ selected: false, open: false, busy: true })).toBe("visible");
});

it("changes a set of chats only when membership changes", () => {
  const set = new Set(["a"]);
  expect(withMember(set, "a", true)).toBe(set);
  expect(withMember(set, "b", false)).toBe(set);
  expect([...withMember(set, "b", true)]).toEqual(["a", "b"]);
  expect([...withMember(set, "a", false)]).toEqual([]);
});

it("gives a chat a Sidecar host only with a project or Relay", () => {
  expect(chatViewsHost(true, "project", "relay")).toBe("project");
  expect(chatViewsHost(false, "project", "relay")).toBe("relay");
  expect(chatViewsHost(false, "project", undefined)).toBeUndefined();
});
