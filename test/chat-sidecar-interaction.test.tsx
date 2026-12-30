import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApplicationClient } from "../src/bridge/index.js";

const runtime = vi.hoisted(() => ({
  current: undefined as
    | ReturnType<typeof import("./support/hook-harness.js").createHookHarness>
    | undefined,
  sashHandlers: undefined as import("../src/renderer/monaco-sash.js").SashHandlers | undefined,
  sashUpdates: [] as import("../src/renderer/mission-control-geometry.js").SashGeometry[],
  sashDisposed: 0,
}));

vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  return { ...actual, ...runtime.current.hooks };
});

vi.mock("../src/renderer/monaco-sash.js", () => ({
  createSash: (
    _container: HTMLElement,
    initial: import("../src/renderer/mission-control-geometry.js").SashGeometry,
    handlers: import("../src/renderer/monaco-sash.js").SashHandlers,
  ) => {
    runtime.sashHandlers = handlers;
    runtime.sashUpdates.push(initial);
    return {
      update(next: import("../src/renderer/mission-control-geometry.js").SashGeometry) {
        runtime.sashUpdates.push(next);
      },
      dispose() {
        runtime.sashDisposed += 1;
      },
    };
  },
}));

import { AnchoredMenu } from "../src/renderer/anchored-menu.js";
import type { WorkspaceSource } from "../src/renderer/campaigns/workspace-browser.js";
import { useWorkspaceFiles } from "../src/renderer/campaigns/workspace-browser.js";
import {
  ChatSidecarStrip,
  DEFAULT_SIDECAR_RATIO,
  SidecarNewTabPage,
  useSidecarSash,
} from "../src/renderer/chat-sidecar.js";
import { FilePanel } from "../src/renderer/file-panel.js";
import { emptyFileTabs, type FileTabs, updateFileTabs } from "../src/renderer/file-tabs.js";
import { type FileBrowser, FileInspector, FilesPage } from "../src/renderer/files.js";
import type { HtmlView } from "../src/renderer/html-preview.js";
import { RelayPanel } from "../src/renderer/relay-panel.js";
import { TAB_DRAG_MIMES } from "../src/renderer/tab-drag.js";
import { createHookHarness, elements } from "./support/hook-harness.js";

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("Chat Sidecar interactive behaviors", () => {
  beforeEach(() => {
    runtime.sashHandlers = undefined;
    runtime.sashUpdates = [];
    runtime.sashDisposed = 0;
  });

  afterEach(() => {
    runtime.current?.unmount();
    vi.unstubAllGlobals();
  });

  it("drives ChatSidecarStrip clicks, keyboard navigation, reordering, and + dropdown menu", () => {
    const harness = runtime.current!;
    const onAction = vi.fn();
    const onChooseNew = vi.fn();
    const scrollIntoView = vi.fn();
    const fakeList = {
      querySelector: vi.fn(() => ({ scrollIntoView })),
    } as unknown as HTMLDivElement;

    let tabs: FileTabs = updateFileTabs(emptyFileTabs(), { type: "browse" });
    tabs = updateFileTabs(tabs, { type: "changes" });

    const renderStrip = () =>
      harness.render(
        () => ChatSidecarStrip({ tabs, projectFiles: true, onAction, onChooseNew }),
        (tree) => {
          const tablist = elements(tree).find((el) => el.props.role === "tablist");
          const ref = tablist?.props.ref as { current: HTMLDivElement | null } | undefined;
          if (ref) ref.current = fakeList;
        },
      );

    let tree = renderStrip();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });

    const nodes = elements(tree);
    const tabButtons = nodes.filter((el) => el.props.role === "tab");
    const closeButtons = nodes.filter((el) => el.props.className === "chat-tab-close");
    const addButton = nodes.find((el) => el.props.className === "chat-tab-add")!;
    const tablist = nodes.find((el) => el.props.role === "tablist")!;

    // Selecting and closing tabs via click.
    (tabButtons[0]!.props.onClick as () => void)();
    expect(onAction).toHaveBeenCalledWith({ type: "select", id: 1 });
    (closeButtons[1]!.props.onClick as () => void)();
    expect(onAction).toHaveBeenCalledWith({ type: "close", id: 2 });
    onAction.mockClear();

    // Keyboard navigation, move, boundary no-op, Delete, and non-tab ignore.
    const focusFirst = vi.fn();
    const focusSecond = vi.fn();
    const firstEl = {
      getAttribute: (attr: string) => (attr === "role" ? "tab" : "1"),
      focus: focusFirst,
    };
    const secondEl = {
      getAttribute: (attr: string) => (attr === "role" ? "tab" : "2"),
      focus: focusSecond,
    };
    const currentTarget = {
      querySelectorAll: () => [firstEl, secondEl],
    };
    const fireKey = (target: unknown, key: string, altKey = false) => {
      const preventDefault = vi.fn();
      const stopPropagation = vi.fn();
      (tablist.props.onKeyDown as (event: unknown) => void)({
        target,
        currentTarget,
        key,
        altKey,
        preventDefault,
        stopPropagation,
      });
      return { preventDefault, stopPropagation };
    };

    // Non-tab element ignored.
    expect(fireKey({ getAttribute: () => null }, "Delete").preventDefault).not.toHaveBeenCalled();

    // Alt+ArrowLeft on first tab hits boundary ("none") without dispatching onAction.
    const boundary = fireKey(firstEl, "ArrowLeft", true);
    expect(boundary.preventDefault).toHaveBeenCalled();
    expect(onAction).not.toHaveBeenCalled();

    // Alt+ArrowRight moves first tab to index 1 and announces position.
    fireKey(firstEl, "ArrowRight", true);
    expect(onAction).toHaveBeenCalledWith({ type: "move", id: 1, to: 1 });

    // Drag-and-drop on the Sidecar strip reorders tabs as well.
    onAction.mockClear();
    const stripRoot = nodes.find((el) =>
      String(el.props.className ?? "").includes("chat-sidecar-tab-strip"),
    );
    if (!stripRoot) throw new Error("missing sidecar tab strip");
    (stripRoot.props.onDrop as (event: unknown) => void)({
      clientX: 20,
      currentTarget: {
        querySelectorAll: () => [
          { getBoundingClientRect: () => ({ left: 0, width: 100 }) },
          { getBoundingClientRect: () => ({ left: 100, width: 100 }) },
        ],
      },
      dataTransfer: {
        types: [TAB_DRAG_MIMES.sidecar],
        getData: (mime: string) => (mime === TAB_DRAG_MIMES.sidecar ? "2" : ""),
      },
      preventDefault: vi.fn(),
    });
    expect(onAction).toHaveBeenCalledWith({ type: "move", id: 2, to: 0 });

    // Delete closes focused tab.
    fireKey(secondEl, "Delete");
    expect(onAction).toHaveBeenCalledWith({ type: "close", id: 2 });

    // ArrowRight moves focus across tab strip; unmapped key does nothing.
    fireKey(firstEl, "ArrowRight");
    expect(focusSecond).toHaveBeenCalled();
    expect(fireKey(firstEl, "Escape").preventDefault).not.toHaveBeenCalled();

    // Clicking `+` toggles AnchoredMenu open/closed and dispatches menu item actions.
    const clickAdd = () =>
      (addButton.props.onClick as (event: unknown) => void)({
        currentTarget: { getBoundingClientRect: () => ({ right: 320, y: 0, bottom: 40 }) },
      });
    clickAdd();
    tree = renderStrip();
    let anchored = elements(tree).find((el) => el.type === AnchoredMenu);
    expect(anchored).toBeDefined();

    // Clicking `+` again while open closes the menu.
    const openAdd = elements(tree).find((el) => el.props.className === "chat-tab-add")!;
    (openAdd.props.onClick as (event: unknown) => void)({ currentTarget: {} });
    tree = renderStrip();
    expect(elements(tree).find((el) => el.type === AnchoredMenu)).toBeUndefined();

    // Reopen, run a menu item, and verify onClose handler.
    const closedAdd = elements(tree).find((el) => el.props.className === "chat-tab-add")!;
    (closedAdd.props.onClick as (event: unknown) => void)({
      currentTarget: { getBoundingClientRect: () => ({ right: 320, bottom: 40 }) },
    });
    tree = renderStrip();
    anchored = elements(tree).find((el) => el.type === AnchoredMenu)!;
    const items = anchored.props.items as { id: string; run(): void }[];
    items[0]!.run();
    expect(onChooseNew).toHaveBeenCalledWith("explorer");
    tree = renderStrip();
    expect(elements(tree).find((el) => el.type === AnchoredMenu)).toBeUndefined();

    // Reopen and close via AnchoredMenu's onClose callback.
    const addAgain = elements(tree).find((el) => el.props.className === "chat-tab-add")!;
    (addAgain.props.onClick as (event: unknown) => void)({
      currentTarget: { getBoundingClientRect: () => ({ right: 320, bottom: 40 }) },
    });
    tree = renderStrip();
    anchored = elements(tree).find((el) => el.type === AnchoredMenu)!;
    (anchored.props.onClose as () => void)();
    tree = renderStrip();
    expect(elements(tree).find((el) => el.type === AnchoredMenu)).toBeUndefined();
  });

  it("dispatches SidecarNewTabPage choices and FilePanel callbacks", () => {
    const harness = runtime.current!;
    const onPick = vi.fn();
    const newTabTree = harness.render(() => SidecarNewTabPage({ onPick }));
    const buttons = elements(newTabTree).filter((el) =>
      String(el.props.className ?? "").includes("chat-sidecar-choice"),
    );
    expect(buttons).toHaveLength(5);
    for (const button of buttons) (button.props.onClick as () => void)();
    expect(onPick.mock.calls.map(([kind]) => kind)).toEqual([
      "explorer",
      "terminal",
      "changes",
      "recall",
      "subagents",
    ]);

    // Exercise FilePanel's SidecarNewTabPage onPick and FilesPage onOpenFile callbacks.
    harness.unmount();
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    const onAction = vi.fn();
    const selectFile = vi.fn();
    const browser = {
      root: "/project",
      roots: [{ path: "/project", label: "project" }],
      directories: [],
      expanded: [],
      selected: null,
      hidden: false,
      preview: null,
      workspace: "w",
      error: "",
      selectFile,
    } as unknown as FileBrowser;

    const emptyPanel = harness.render(() =>
      FilePanel({
        tabs: emptyFileTabs(),
        onAction,
        browser,
        open: true,
        active: true,
        onOpenProject: vi.fn(),
      }),
    );
    const embeddedNewTab = elements((emptyPanel.props.children as () => unknown)()).find(
      (el) => el.type === SidecarNewTabPage,
    )!;
    (embeddedNewTab.props.onPick as (choice: "changes") => void)("changes");
    expect(onAction).toHaveBeenCalledWith({ type: "changes" });

    harness.unmount();
    const explorerPanel = harness.render(() =>
      FilePanel({
        tabs: updateFileTabs(emptyFileTabs(), { type: "browse" }),
        onAction,
        browser,
        open: true,
        active: true,
        onOpenProject: vi.fn(),
      }),
    );
    const filesPage = elements((explorerPanel.props.children as () => unknown)()).find(
      (el) => typeof el.props.onOpenFile === "function",
    )!;
    (filesPage.props.onOpenFile as (path: string) => void)("src/main.ts");
    expect(selectFile).toHaveBeenCalledWith("src/main.ts");
    expect(onAction).toHaveBeenCalledWith({ type: "file", path: "src/main.ts" });
  });

  it("synchronizes and resizes the dividing sash via useSidecarSash", async () => {
    const harness = runtime.current!;
    let resizeCallback: (() => void) | undefined;
    const disconnect = vi.fn();
    vi.stubGlobal("window", {});
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resizeCallback = callback;
        }
        observe() {}
        disconnect() {
          disconnect();
        }
      },
    );

    const container = { clientWidth: 1000, clientHeight: 800 } as unknown as HTMLDivElement;
    const ref = { current: container };

    expect(harness.render(() => useSidecarSash(ref, true))).toBe(DEFAULT_SIDECAR_RATIO);
    await settle();
    expect(harness.render(() => useSidecarSash(ref, true))).toBe(DEFAULT_SIDECAR_RATIO);
    expect(runtime.sashUpdates.at(-1)).toMatchObject({
      id: "chat-sidecar-sash",
      position: 620,
      length: 800,
    });

    // Keyboard resize via WorkbenchSashes updates the ratio.
    runtime.sashHandlers?.key({
      key: "Enter",
      shiftKey: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);
    expect(harness.render(() => useSidecarSash(ref, true))).toBe(0.5);

    // ResizeObserver firing with unchanged dimensions keeps box stable; narrow width clears sash.
    resizeCallback?.();
    Object.assign(container, { clientWidth: 500, clientHeight: 800 });
    resizeCallback?.();
    harness.render(() => useSidecarSash(ref, true));
    expect(runtime.sashDisposed).toBe(1);

    harness.unmount();
    expect(disconnect).toHaveBeenCalled();
  });

  it("forwards RelayPanel actions through onAction and falls back to setTabs", () => {
    const harness = runtime.current!;
    const onAction = vi.fn();
    const setTabs = vi.fn();
    const tree = harness.render(() =>
      RelayPanel({
        api: {} as ApplicationClient,
        conversationId: "conv-1",
        active: true,
        open: true,
        tabs: emptyFileTabs(),
        setTabs,
        onAction,
        snapshot: undefined,
      }),
    );
    const panel = elements(tree).find((el) => el.type === FilePanel)!;
    (panel.props.onAction as (action: { type: "changes" }) => void)({ type: "changes" });
    expect(onAction).toHaveBeenCalledWith({ type: "changes" });
    expect(setTabs).not.toHaveBeenCalled();

    harness.unmount();
    const fallbackTree = harness.render(() =>
      RelayPanel({
        api: {} as ApplicationClient,
        conversationId: "conv-1",
        active: true,
        open: true,
        tabs: emptyFileTabs(),
        setTabs,
        snapshot: undefined,
      }),
    );
    const fallbackPanel = elements(fallbackTree).find((el) => el.type === FilePanel)!;
    (fallbackPanel.props.onAction as (action: { type: "changes" }) => void)({ type: "changes" });
    expect(setTabs).toHaveBeenCalledOnce();
  });
});

describe("Chat Sidecar Workspace tab", () => {
  afterEach(() => {
    runtime.current?.unmount();
    vi.unstubAllGlobals();
  });

  const source = (overrides: Partial<WorkspaceSource> = {}): WorkspaceSource => ({
    key: "2:campaign",
    title: "Ship it",
    version: 1,
    list: vi.fn(async (path: string) =>
      path === ""
        ? [
            { path: "notes", directory: true, modified: "" },
            { path: "tasks", directory: true, modified: "" },
            { path: "campaign.md", directory: false, modified: "" },
          ]
        : [{ path: "notes/plan.md", directory: false, modified: "" }],
    ),
    read: vi.fn(async (path: string) => ({ path, text: "# Plan", digest: "d", modified: "m" })),
    ...overrides,
  });

  it("lists the workspace while its tree shows and reads a file while its tab shows", async () => {
    const harness = runtime.current!;
    const workspace = source();
    let browser = harness.render(() => useWorkspaceFiles(workspace, true, null));
    expect(browser.root).toBe("2:campaign");
    expect(browser.roots).toEqual([{ path: "2:campaign", label: "Workspace: Ship it" }]);
    expect(browser.loading).toBe(true);
    await settle();
    browser = harness.render(() => useWorkspaceFiles(workspace, true, null));
    expect(browser.loading).toBe(false);
    expect(browser.directories.map(({ path }) => path)).toEqual([""]);
    expect(browser.directories[0]?.entries.map(({ name }) => name)).toEqual([
      "notes",
      "campaign.md",
    ]);
    browser.setExpanded(["notes"]);
    harness.render(() => useWorkspaceFiles(workspace, true, null));
    await settle();
    browser = harness.render(() => useWorkspaceFiles(workspace, true, null));
    expect(workspace.list).toHaveBeenLastCalledWith("notes");
    expect(browser.directories.map(({ path }) => path)).toEqual(["", "notes"]);

    // A file tab reads only that file, and keeps the folders listed.
    browser = harness.render(() => useWorkspaceFiles(workspace, true, "campaign.md"));
    await settle();
    browser = harness.render(() => useWorkspaceFiles(workspace, true, "campaign.md"));
    expect(workspace.read).toHaveBeenCalledWith("campaign.md");
    expect(browser.files?.preview).toMatchObject({ path: "campaign.md", text: "# Plan" });
    expect(browser.directories.map(({ path }) => path)).toEqual(["", "notes"]);

    // Another chat of the campaign keeps its own open folders; coming back finds them as left
    // while that chat's panel is kept.
    const both = ["", "assistant"];
    browser = harness.render(() => useWorkspaceFiles(workspace, true, null, "assistant", both));
    expect(browser.expanded).toEqual([]);
    browser.setExpanded(["inbox"]);
    browser = harness.render(() => useWorkspaceFiles(workspace, true, "campaign.md", "", both));
    expect(browser.expanded).toEqual(["notes"]);
    // A chat whose panel is gone keeps nothing; the shown chat keeps its own.
    browser = harness.render(() => useWorkspaceFiles(workspace, true, "campaign.md", "", [""]));
    expect(browser.expanded).toEqual(["notes"]);
    browser = harness.render(() => useWorkspaceFiles(workspace, true, null, "assistant", both));
    expect(browser.expanded).toEqual([]);
    browser = harness.render(() => useWorkspaceFiles(workspace, true, "campaign.md", "", both));
    expect(browser.expanded).toEqual(["notes"]);

    // A change in the campaign reads it again; a hidden tab reads nothing.
    const reads = vi.mocked(workspace.read).mock.calls.length;
    harness.render(() => useWorkspaceFiles({ ...workspace, version: 2 }, true, "campaign.md"));
    await settle();
    expect(workspace.read).toHaveBeenCalledTimes(reads + 1);
    const lists = vi.mocked(workspace.list).mock.calls.length;
    browser = harness.render(() => useWorkspaceFiles({ ...workspace, version: 3 }, false, null));
    await settle();
    expect(workspace.list).toHaveBeenCalledTimes(lists);
    expect(browser.files).toBeNull();
  });

  it("shows why a folder or file cannot be read", async () => {
    const harness = runtime.current!;
    const workspace = source({
      list: vi.fn(async () => {
        throw new Error("The folder was moved or deleted.");
      }),
      read: vi.fn(async () => {
        throw new Error("The file was moved or deleted.");
      }),
    });
    harness.render(() => useWorkspaceFiles(workspace, true, null));
    await settle();
    let browser = harness.render(() => useWorkspaceFiles(workspace, true, null));
    expect(browser.directories[0]).toMatchObject({
      path: "",
      entries: [],
      error: "The folder was moved or deleted.",
    });
    harness.render(() => useWorkspaceFiles(workspace, true, "gone.md"));
    await settle();
    browser = harness.render(() => useWorkspaceFiles(workspace, true, "gone.md"));
    expect(browser.files?.preview).toMatchObject({
      path: "gone.md",
      text: null,
      error: "The file was moved or deleted.",
    });
  });

  it("has no root without a campaign", () => {
    const browser = runtime.current!.render(() => useWorkspaceFiles(undefined, true, null));
    expect(browser).toMatchObject({ root: null, roots: [], files: null, loading: false });
  });

  it("shows the workspace tree, opens files as tabs and previews them", () => {
    const harness = runtime.current!;
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    const onAction = vi.fn();
    const selectFile = vi.fn();
    const workspaceBrowser = {
      root: "2:campaign",
      roots: [],
      preview: null,
      selectedFile: null,
      expanded: [],
      setExpanded: vi.fn(),
      files: null,
      directories: [],
      selectFile,
      error: "",
      loading: false,
      workspace: "workspace:2:campaign",
    } satisfies FileBrowser;
    const opener = {
      openWith: false,
      apps: vi.fn(),
      open: vi.fn(),
      preview: vi.fn(),
      fail: vi.fn(),
    };
    const projectBrowser = { ...workspaceBrowser, root: "/project" };
    const panel = (tabs: FileTabs, workspace = true) =>
      elements(
        (
          harness.render(() =>
            FilePanel({
              tabs,
              onAction,
              browser: projectBrowser,
              open: true,
              active: true,
              onOpenProject: vi.fn(),
              opener,
              ...(workspace ? { workspace: { browser: workspaceBrowser, opener } } : {}),
            }),
          ).props.children as () => unknown
        )(),
      );
    const newTab = panel(emptyFileTabs()).find((el) => el.type === SidecarNewTabPage)!;
    expect((newTab.props.choices as { kind: string }[]).map(({ kind }) => kind)).toContain(
      "workspace",
    );
    harness.unmount();
    const plainNewTab = panel(emptyFileTabs(), false).find((el) => el.type === SidecarNewTabPage)!;
    expect((plainNewTab.props.choices as { kind: string }[]).map(({ kind }) => kind)).not.toContain(
      "workspace",
    );

    harness.unmount();
    const tabs = updateFileTabs(updateFileTabs(emptyFileTabs(), { type: "browse" }), {
      type: "workspace",
    });
    const page = panel(tabs).find((el) => el.type === FilesPage)!;
    expect(page.props).toMatchObject({
      browser: workspaceBrowser,
      title: "Workspace",
      treeLabel: "Workspace files",
      opener,
    });
    (page.props.onOpenFile as (path: string) => void)("notes/plan.md");
    expect(selectFile).toHaveBeenCalledWith("notes/plan.md");
    expect(onAction).toHaveBeenCalledWith({ type: "workspace-file", path: "notes/plan.md" });

    harness.unmount();
    const fileTabs = updateFileTabs(tabs, { type: "workspace-file", path: "notes/plan.md" });
    const inspector = panel(fileTabs).find((el) => el.type === FileInspector)!;
    expect(inspector.props.browser).toBe(workspaceBrowser);

    // Either tree's HTML file shows as a page until Source is chosen; Preview shows it again.
    for (const [kind, choose] of [
      ["workspace-file", "workspace"],
      ["file", "browse"],
    ] as const) {
      harness.unmount();
      const path = "site/index.html";
      const treeTab = updateFileTabs(emptyFileTabs(), { type: choose });
      const fileTab = updateFileTabs(treeTab, { type: kind, path });
      const html = () =>
        panel(fileTab).find((el) => el.type === FileInspector)!.props.html as HtmlView;
      expect(html()).toMatchObject({ source: false, open: opener.preview });
      html().onSource(true);
      expect(html().source).toBe(true);
      const files = panel(treeTab).find((el) => el.type === FilesPage)!;
      (files.props.onPreviewFile as (path: string) => void)(path);
      expect(onAction).toHaveBeenLastCalledWith({ type: kind, path });
      expect(html().source).toBe(false);
    }

    harness.unmount();
    expect(JSON.stringify(panel(fileTabs, false).map((el) => el.props.children))).toContain(
      "This campaign's workspace is not available now.",
    );
  });
});

describe("Chat Sidecar Campaign Home tab", () => {
  afterEach(() => {
    runtime.current?.unmount();
    vi.unstubAllGlobals();
  });

  it("opens from the New Tab page of a campaign chat, in a project's or Relay's own Sidecar", () => {
    const harness = runtime.current!;
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    const onAction = vi.fn();
    const home = "Campaign Home of Orders";
    const panel = harness.render(() =>
      FilePanel({
        tabs: emptyFileTabs(),
        onAction,
        browser: {} as FileBrowser,
        open: true,
        active: true,
        onOpenProject: vi.fn(),
        campaignHome: home,
      }),
    );
    const newTab = elements((panel.props.children as () => unknown)()).find(
      (el) => el.type === SidecarNewTabPage,
    )!;
    const choices = newTab.props.choices as { kind: string; label: string }[];
    expect(choices.map(({ label }) => label)).toEqual([
      "Campaign Home",
      "File Explorer",
      "Terminal",
      "Changes",
      "Memory Recall",
      "Subagents",
    ]);
    (newTab.props.onPick as (choice: "campaign-home") => void)("campaign-home");
    expect(onAction).toHaveBeenCalledWith({ type: "campaign-home" });

    // A campaign assistant's subagent keeps its tabs in Relay's panel, which shows the same Home.
    harness.unmount();
    const relay = harness.render(() =>
      RelayPanel({
        api: {} as ApplicationClient,
        conversationId: "conv-1",
        active: true,
        open: true,
        tabs: updateFileTabs(emptyFileTabs(), { type: "campaign-home" }),
        setTabs: vi.fn(),
        onAction,
        snapshot: undefined,
        campaignHome: home,
        campaignHomeStatus: "Loading campaign…",
      }),
    );
    const relayed = elements(relay).find((el) => el.type === FilePanel)?.props;
    expect(relayed?.campaignHome).toBe(home);
    expect(relayed?.campaignHomeStatus).toBe("Loading campaign…");
  });
});
