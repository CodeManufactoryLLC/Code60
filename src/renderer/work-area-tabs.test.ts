import { expect, it, vi } from "vitest";
import type { DesktopRun, OrchestrationChat } from "../bridge/index.js";
import { type ChatTabs, updateChatTabs } from "./chat-tabs.js";
import { emptyFileTabs, type FileTabs, updateFileTabs } from "./file-tabs.js";
import {
  chatMode,
  type DocumentHost,
  knownChats,
  stripChats,
  stripSelection,
  withMember,
  workAreaActions,
  workingChatIds,
} from "./work-area-tabs.js";

const tabs: ChatTabs = {
  entries: [
    { id: "a", kept: true },
    { id: "b", kept: false },
  ],
};
type Context = Parameters<typeof workAreaActions>[0];
const files = (...paths: string[]): FileTabs =>
  paths.reduce((state, path) => updateFileTabs(state, { type: "file", path }), emptyFileTabs());
const hostOf = (change: Partial<DocumentHost> = {}) => ({
  files: files("one.txt", "two.txt"),
  open: false,
  act: vi.fn(),
  setOpen: vi.fn(),
  ...change,
});

function setup(
  change: { tabs?: ChatTabs; open?: Context["open"]; host?: Partial<DocumentHost> | null } = {},
) {
  const host = change.host === null ? undefined : hostOf(change.host);
  const context = {
    tabs: change.tabs ?? tabs,
    shown: "a" as string | undefined,
    host,
    dispatch: vi.fn(),
    open: vi.fn(change.open ?? (async () => true)),
  };
  return { context, host: host ?? hostOf(), actions: workAreaActions(context) };
}

it("names each open chat tab, and a chat it cannot name is just Chat", () => {
  expect(stripChats(tabs, [{ id: "a", label: "Plan", role: "orchestrator" }])).toEqual([
    { id: "a", kept: true, label: "Plan" },
    { id: "b", kept: false, label: "Chat" },
  ]);
  expect(
    stripChats(tabs, [{ id: "a", label: "Plan", role: "orchestrator" }], new Set(["a"])),
  ).toEqual([
    { id: "a", kept: true, label: "Plan", working: true },
    { id: "b", kept: false, label: "Chat", working: false },
  ]);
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

it("marks the chat as selected unless a document fills the work area", () => {
  const open = files("one.txt");
  expect(stripSelection("a", hostOf({ files: open }))).toEqual({ kind: "chat", id: "a" });
  expect(stripSelection("a", hostOf({ files: open, open: true }))).toEqual({
    kind: "document",
    id: open.active,
  });
  expect(stripSelection("a", hostOf({ files: emptyFileTabs(), open: true }))).toEqual({
    kind: "chat",
    id: "a",
  });
  expect(stripSelection("a", undefined)).toEqual({ kind: "chat", id: "a" });
  expect(stripSelection(undefined, undefined)).toBeUndefined();
});

it("opens another chat's tab, and only leaves a document for the chat already on show", () => {
  const { context, host, actions } = setup();
  actions.openChat("b");
  expect(context.open).toHaveBeenCalledWith("b");
  expect(host.setOpen).not.toHaveBeenCalled();
  const document = setup({ host: { open: true } });
  document.actions.openChat("a");
  expect(document.context.open).not.toHaveBeenCalled();
  expect(document.host.setOpen).toHaveBeenCalledWith(false);
});

it("keeps a tab and closes one that is not on show at once", () => {
  const { context, actions } = setup();
  actions.keepChat("b");
  actions.closeChat("b");
  expect(context.dispatch.mock.calls).toEqual([
    [{ type: "keep", id: "b" }],
    [{ type: "close", id: "b" }],
  ]);
  expect(context.open).not.toHaveBeenCalled();
});

it("closes the shown chat's tab only once the tab taking its place is on show", async () => {
  const { context, actions } = setup();
  actions.closeChat("a");
  expect(context.open).toHaveBeenCalledWith("b");
  await vi.waitFor(() => expect(context.dispatch).toHaveBeenCalledWith({ type: "close", id: "a" }));
  const refused = setup({ open: async () => false });
  refused.actions.closeChat("a");
  await refused.context.open.mock.results[0]?.value;
  expect(refused.context.dispatch).not.toHaveBeenCalled();
  const last = setup({ tabs: updateChatTabs(tabs, { type: "close", id: "b" }) });
  last.actions.closeChat("a");
  expect(last.context.open).not.toHaveBeenCalled();
});

it("moves a chat tab and a document tab among their own kind", () => {
  const { context, host, actions } = setup();
  actions.moveChat("b", 0);
  actions.moveDocument(2, 0);
  expect(context.dispatch).toHaveBeenCalledWith({ type: "move", id: "b", to: 0 });
  expect(host.act).toHaveBeenCalledWith({ type: "move", id: 2, to: 0 });
});

it("fills the work area with the chosen document, or with a new tab", () => {
  const { host, actions } = setup();
  actions.openDocument(2);
  expect(host.act).toHaveBeenCalledWith({ type: "select", id: 2 });
  expect(host.setOpen).toHaveBeenCalledWith(true);
  const fresh = setup();
  fresh.actions.newDocument();
  expect(fresh.host.act).toHaveBeenCalledWith({ type: "blank" });
  expect(fresh.host.setOpen).toHaveBeenCalledWith(true);
});

it("returns to the chat when the last document closes", () => {
  const many = setup({ host: { open: true } });
  many.actions.closeDocument(1);
  expect(many.host.act).toHaveBeenCalledWith({ type: "close", id: 1 });
  expect(many.host.setOpen).not.toHaveBeenCalled();
  const one = setup({ host: { open: true, files: files("one.txt") } });
  one.actions.closeDocument(1);
  expect(one.host.setOpen).toHaveBeenCalledWith(false);
});

it("does nothing with documents for a chat that has none to open", () => {
  const { context, actions } = setup({ host: null });
  actions.openDocument(1);
  actions.closeDocument(1);
  actions.newDocument();
  actions.leaveDocument();
  actions.openChat("a");
  expect(context.open).not.toHaveBeenCalled();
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

it("shows a Workspace file over the chat and the session's documents alike", () => {
  const act = vi.fn();
  const setOpen = vi.fn();
  const hostAct = vi.fn();
  const host: DocumentHost = {
    files: updateFileTabs(emptyFileTabs(), { type: "explorer" }),
    open: true,
    act: hostAct,
    setOpen,
  };
  const extra = { tabs: [{ id: -1 }, { id: -2 }], active: -1, act };
  const actions = workAreaActions({
    tabs: { entries: [] },
    shown: "a",
    host,
    extra,
    dispatch: vi.fn(),
    open: vi.fn(),
  });
  expect(stripSelection("a", host, extra)).toEqual({ kind: "document", id: -1 });
  // Choosing one closes the session's document under it, so leaving it shows the chat.
  actions.openDocument(-2);
  expect(setOpen).toHaveBeenLastCalledWith(false);
  expect(act).toHaveBeenLastCalledWith({ type: "select", id: -2 });
  // A session document, a new tab and a chat each take the work area back from it.
  actions.openDocument(1);
  expect(act).toHaveBeenLastCalledWith({ type: "leave" });
  expect(hostAct).toHaveBeenLastCalledWith({ type: "select", id: 1 });
  act.mockClear();
  actions.newDocument();
  actions.leaveDocument();
  expect(act.mock.calls).toEqual([[{ type: "leave" }], [{ type: "leave" }]]);
  // Each kind is reordered among its own: the strip counts along all the documents.
  actions.moveDocument(-2, 1);
  expect(act).toHaveBeenLastCalledWith({ type: "move", id: -2, to: 0 });
  actions.moveDocument(1, 2);
  expect(hostAct).toHaveBeenLastCalledWith({ type: "move", id: 1, to: 0 });
  actions.closeDocument(-1);
  expect(act).toHaveBeenLastCalledWith({ type: "close", id: -1 });
});
