import { expect, it, vi } from "vitest";
import type { OrchestrationChat } from "../bridge/index.js";
import { ChatTabStrip } from "./chat-tab-strip.js";
import { PageTabStrip } from "./page-tab-strip.js";
import type { MainTabArea } from "./work-area-tabs.js";

// The strip is called as a function here, outside a render, so its memo runs at once.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useMemo: (create: () => unknown) => create(),
}));

const area = (change: Partial<MainTabArea> = {}): MainTabArea => ({
  tabs: {
    entries: [
      { id: "chat-1", kind: "chat", kept: true },
      { id: "chat-2", kind: "chat", kept: true },
      { id: "page:settings:appearance", kind: "page", kept: false },
    ],
  },
  dispatch: vi.fn(),
  intend: vi.fn(),
  blank: { open: true, shown: false, set: vi.fn() },
  displayed: "page:settings:appearance",
  showPage: vi.fn(),
  showChats: vi.fn(),
  clear: vi.fn(),
  ...change,
});
const chats = [
  { kind: "project", projectId: "p", run: { id: "chat-1" }, title: "Plan" },
] as unknown as OrchestrationChat[];

function strip(mainTabs: MainTabArea, open = vi.fn(async () => true)) {
  const element = PageTabStrip({
    mainTabs,
    chats,
    runs: [],
    customAgents: [],
    selectedId: "chat-1",
    navigation: { open },
  });
  expect(element.type).toBe(ChatTabStrip);
  return { props: element.props, open };
}

it("lists the window's chat and page tabs over a page, with no campaign documents", () => {
  const { props } = strip(area());
  expect(props.tabs.map((tab: { id: string; label: string }) => [tab.id, tab.label])).toEqual([
    ["chat-1", "Plan"],
    ["chat-2", "Chat"],
    ["page:settings:appearance", "Appearance"],
  ]);
  expect(props.documents).toEqual([]);
  expect(props.selected).toEqual({ kind: "tab", id: "page:settings:appearance" });
  expect(props.blank).toBe(true);
  // Documents are never listed here, so their choices do nothing.
  props.onDocument(1);
  props.onCloseDocument(1);
  props.onMoveDocument(1, 0);
});

it("brings back the chat behind the page, opens another, and closes or keeps a tab", () => {
  const mainTabs = area();
  const { props, open } = strip(mainTabs);
  props.onTab("chat-1");
  expect(mainTabs.showChats).toHaveBeenCalledOnce();
  props.onTab("chat-2");
  expect(open).toHaveBeenCalledWith({ kind: "conversation", id: "chat-2" });
  props.onKeepTab("page:settings:appearance");
  expect(mainTabs.dispatch).toHaveBeenCalledWith({ type: "keep", id: "page:settings:appearance" });
  props.onMoveTab("chat-2", 0);
  expect(mainTabs.dispatch).toHaveBeenCalledWith({ type: "move", id: "chat-2", to: 0 });
  props.onNewTab();
  expect(mainTabs.blank.set).toHaveBeenCalledWith({ open: true, shown: true });
});

it("shows nothing selected over the default page, where the strip offers only New tab", () => {
  const { props } = strip(area({ tabs: { entries: [] }, displayed: undefined }));
  expect(props.tabs).toEqual([]);
  expect(props.selected).toBeUndefined();
});
