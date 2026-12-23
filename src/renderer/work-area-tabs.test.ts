import { expect, it, vi } from "vitest";
import type { DesktopRun, OrchestrationChat } from "../bridge/index.js";
import { type ChatTabs, updateChatTabs } from "./chat-tabs.js";
import { emptyFileTabs, type FileTabs, updateFileTabs } from "./file-tabs.js";
import { knownChats, stripChats, stripSelection, workAreaActions } from "./work-area-tabs.js";

const tabs: ChatTabs = {
  entries: [
    { id: "a", kept: true },
    { id: "b", kept: false },
  ],
};
type Context = Parameters<typeof workAreaActions>[0];
const files = (...paths: string[]): FileTabs =>
  paths.reduce((state, path) => updateFileTabs(state, { type: "file", path }), emptyFileTabs());

function setup(
  change: Partial<Pick<Context, "tabs" | "files" | "documentView" | "explorerOpen">> & {
    open?: Context["open"];
  } = {},
) {
  const { open = async () => true, ...rest } = change;
  const context = {
    tabs,
    shown: "a" as string | undefined,
    files: files("one.txt", "two.txt"),
    documentView: false,
    explorerOpen: false,
    dispatch: vi.fn(),
    open: vi.fn(open),
    fileAction: vi.fn(),
    setExplorerOpen: vi.fn(),
    setMaximized: vi.fn(),
    ...rest,
  };
  return { context, actions: workAreaActions(context) };
}

it("names each open chat tab, and a chat it cannot name is just Chat", () => {
  expect(stripChats(tabs, [{ id: "a", label: "Plan", role: "orchestrator" }])).toEqual([
    { id: "a", kept: true, label: "Plan" },
    { id: "b", kept: false, label: "Chat" },
  ]);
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
  expect(stripSelection("a", open, false)).toEqual({ kind: "chat", id: "a" });
  expect(stripSelection("a", open, true)).toEqual({ kind: "document", id: open.active });
  expect(stripSelection("a", emptyFileTabs(), true)).toEqual({ kind: "chat", id: "a" });
  expect(stripSelection(undefined, open, false)).toBeUndefined();
});

it("opens another chat's tab, and only leaves a document for the chat already on show", () => {
  const { context, actions } = setup();
  actions.openChat("b");
  expect(context.open).toHaveBeenCalledWith("b");
  expect(context.setExplorerOpen).not.toHaveBeenCalled();
  const document = setup({ documentView: true, explorerOpen: true });
  document.actions.openChat("a");
  expect(document.context.open).not.toHaveBeenCalled();
  expect(document.context.setMaximized).toHaveBeenCalledWith(false);
  expect(document.context.setExplorerOpen).toHaveBeenCalledWith(false);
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

it("fills the work area with a document, or selects it beside the chat when the panel is open", () => {
  const { context, actions } = setup();
  actions.openDocument(2);
  expect(context.fileAction).toHaveBeenCalledWith({ type: "select", id: 2 });
  expect(context.setExplorerOpen).toHaveBeenCalledWith(true);
  expect(context.setMaximized).toHaveBeenCalledWith(true);
  const beside = setup({ explorerOpen: true });
  beside.actions.openDocument(2);
  beside.actions.openFiles();
  expect(beside.context.fileAction).toHaveBeenLastCalledWith({ type: "explorer" });
  expect(beside.context.setMaximized).not.toHaveBeenCalled();
  const fresh = setup();
  fresh.actions.openFiles();
  expect(fresh.context.setMaximized).toHaveBeenCalledWith(true);
});

it("returns to the chat when the last document closes", () => {
  const view = { documentView: true, explorerOpen: true };
  const many = setup(view);
  many.actions.closeDocument(1);
  expect(many.context.fileAction).toHaveBeenCalledWith({ type: "close", id: 1 });
  expect(many.context.setMaximized).not.toHaveBeenCalled();
  const one = setup({ ...view, files: files("one.txt") });
  one.actions.closeDocument(1);
  expect(one.context.setMaximized).toHaveBeenCalledWith(false);
  expect(one.context.setExplorerOpen).toHaveBeenCalledWith(false);
});

it("toggles the panel beside the chat, and from a document brings the chat back beside it", () => {
  const closed = setup();
  closed.actions.togglePanel();
  expect(closed.context.setExplorerOpen).toHaveBeenCalledWith(true);
  const beside = setup({ explorerOpen: true });
  beside.actions.togglePanel();
  expect(beside.context.setExplorerOpen).toHaveBeenCalledWith(false);
  const document = setup({ documentView: true, explorerOpen: true });
  document.actions.togglePanel();
  expect(document.context.setMaximized).toHaveBeenCalledWith(false);
  expect(document.context.setExplorerOpen).not.toHaveBeenCalled();
});
