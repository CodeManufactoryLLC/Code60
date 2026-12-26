// The chat workspace's kept worker chats, end to end through `useProjectWorkspace` and
// `ChatWorkspace`: which chats stay rendered, and how a released chat opens again.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApplicationClient, DesktopRun } from "../src/bridge/index.js";

type Harness = ReturnType<typeof import("./support/hook-harness.js").createHookHarness>;
const runtime = vi.hoisted(() => ({ current: undefined as Harness | undefined }));
// More prompts than a chat shows at first, so "Show earlier" has something to widen.
const history = vi.hoisted(() =>
  Array.from({ length: 400 }, (_, turn) => ({
    runId: "w1",
    at: "2026-01-01T00:00:00Z",
    type: "prompt",
    turn,
    text: `Prompt ${turn}`,
  })),
);
// Every hook call goes to the harness in `runtime.current`, so the workspace and each mounted
// worker chat keep their own hook state, as separate React components would.
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  const hooks = Object.fromEntries(
    Object.keys(runtime.current.hooks).map((name) => [
      name,
      (...args: unknown[]) => {
        if (!runtime.current) throw new Error("Hook runtime missing");
        const hooks = runtime.current.hooks as unknown as Record<
          string,
          (...args: unknown[]) => unknown
        >;
        return hooks[name]?.(...args);
      },
    ]),
  );
  return { ...actual, ...hooks };
});
vi.mock("../src/renderer/project-scope.js", async (original) => ({
  ...(await original<typeof import("../src/renderer/project-scope.js")>()),
  useProjectScope: vi.fn(),
}));
vi.mock("../src/renderer/files.js", () => ({ useFiles: vi.fn(() => ({})) }));
vi.mock("../src/renderer/transcripts.js", async (original) => ({
  ...(await original<typeof import("../src/renderer/transcripts.js")>()),
  useTranscripts: vi.fn(() => ({
    events: { w1: history },
    errors: {},
    pending: 0,
    read: async () => ({}),
    retry() {},
  })),
}));
vi.mock("../src/renderer/desktop-visibility.js", () => ({ useDesktopVisibility: vi.fn() }));
vi.mock("../src/renderer/custom-agents.js", () => ({
  useAssistantManager: () => ({ manager: undefined, editor: null }),
}));

import { useMainTabs } from "../src/renderer/work-area-tabs.js";
import { createHookHarness, elements } from "./support/hook-harness.js";

const { ChatWorkspace } = await import("../src/renderer/chat-workspace.js");
const { ProjectScope, useProjectScope } = await import("../src/renderer/project-scope.js");
const { useProjectWorkspace } = await import("../src/renderer/project-workspace.js");
const { initialTabs } = await import("../src/renderer/tabs.js");
const { WorkerChat } = await import("../src/renderer/worker-chat.js");
const { ChatTranscript } = await import("../src/renderer/chat-transcript.js");
const { ChatComposer } = await import("../src/renderer/chat-composer.js");
const { ChatPage } = await import("../src/renderer/chat-page.js");
const { ChatDraftHold } = await import("../src/renderer/chat-draft.js");
const { Activity } = await import("react");
type PageId = import("../src/renderer/tabs.js").PageId;
type ShownState = import("../src/renderer/shown-view.js").ShownState;

const ids = Array.from({ length: 9 }, (_, index) => `w${index + 1}`);
const relayIds = ["r1", "r2", "r3", "r4"];
const run = (id: string): DesktopRun =>
  ({
    ...(relayIds.includes(id) ? { relay: { conversationId: "relay", taskId: id } } : {}),
    record: { id, agent: "fake", status: "idle", turns: 1, worktree: `/w/${id}`, branch: id },
    view: {
      id,
      agent: "fake",
      branch: id,
      worktree: `/w/${id}`,
      status: "idle",
      turns: 1,
      pending: [],
      stopping: false,
    },
  }) as unknown as DesktopRun;

let root: Harness;
let scope: InstanceType<typeof ProjectScope>;
let page: PageId;
let live: Set<string>;
/** Runs the run lists still report; a run left out is missing. */
let listed: Set<string>;
/** Whether the project's run list has loaded into `projectViews`. */
let viewLoaded: boolean;
/** The project scopes open in this window, and the one on screen. */
let open: InstanceType<typeof ProjectScope>[];
let release: () => void;
let api: ApplicationClient;
let workspace: ReturnType<typeof useProjectWorkspace>;
const mounted = new Map<string, Harness>();
const trees = new Map<string, unknown>();

function state(): ShownState {
  const runs = [...ids, ...relayIds].filter((id) => listed.has(id)).map(run);
  const liveIds = [...ids, ...relayIds].filter((id) => live.has(id));
  return {
    snapshot: {
      database: "/db",
      directory: "/project",
      databaseEpoch: 1,
      projectId: "project",
      knownProjects: [
        {
          id: "project",
          instanceId: "project",
          unsaved: true,
          path: "/project",
          loaded: { workerIds: ids },
        },
      ],
      chat: { kind: "project", projectId: "project", plans: [] },
      chats: [],
      runs,
      liveIds,
      workers: [],
      reviews: [],
    },
    events: {},
    chatEventsByRun: {},
    projectGeneration: 1,
    projectViews: viewLoaded
      ? { project: { runs, events: {}, revision: 0, detail: { liveIds } } }
      : {},
  } as unknown as ShownState;
}

function Workspace() {
  const shown = state();
  const tabs = { ...initialTabs, active: page };
  workspace = useProjectWorkspace({
    api,
    state: shown,
    tabs,
    splash: false,
    navigationPending: false,
    setTabs: vi.fn(),
    setError: vi.fn(),
    notify: vi.fn(),
    setBusy: vi.fn(),
    onWorkerSelection: vi.fn(),
  });
  // The window's tabs, as the app holds them and hands them to Chats.
  const mainTabs = useMainTabs({
    shown: workspace.workerId,
    chatDisplayed: page === "chat",
    page: undefined,
    opens: 0,
    known: "",
    ready: false,
  });
  return ChatWorkspace({
    api,
    state: shown,
    project: workspace.project,
    tabs,
    mainTabs: {
      ...mainTabs,
      blank: { open: false, shown: false, set: vi.fn() },
      displayed: page === "chat" ? workspace.workerId : undefined,
      showPage: vi.fn(),
      showChats: vi.fn(),
      clear: vi.fn(),
    },
    splash: false,
    workerId: workspace.workerId,
    fileBrowser: {},
    transcripts: workspace.transcripts,
    openReview: vi.fn(),
    busy: false,
    openProjectSelector: vi.fn(),
    connectDatabase: vi.fn(),
    notify: vi.fn(),
    fileAction: vi.fn(),
    setError: vi.fn(),
    navigation: { projectPending: false, conversationPending: false },
    navigationRuns: [],
  } as unknown as Parameters<typeof ChatWorkspace>[0]);
}

/**
 * Renders the workspace and mounts or unmounts its worker chats until nothing changes. State an
 * effect sets shows on the next pass and may change the pass after it, so it stops only after
 * three passes agree.
 */
function render() {
  let previous = "";
  let same = 0;
  for (let pass = 0; pass < 12; pass++) {
    runtime.current = root;
    const chats = elements(root.render(Workspace)).filter((element) => element.type === WorkerChat);
    const keys = new Set<string>();
    for (const chat of chats) {
      const key = (chat as unknown as { key: string }).key;
      keys.add(key);
      const child = mounted.get(key) ?? createHookHarness();
      mounted.set(key, child);
      runtime.current = child;
      trees.set(
        key,
        child.render(() => WorkerChat(chat.props as never)),
      );
    }
    for (const [key, child] of mounted) {
      if (keys.has(key)) continue;
      runtime.current = child;
      child.unmount();
      mounted.delete(key);
      trees.delete(key);
    }
    runtime.current = root;
    const signature = JSON.stringify([...keys]);
    same = signature === previous ? same + 1 : 0;
    if (same === 2) return;
    previous = signature;
  }
}
const key = (id: string) => `${scope.viewKey}:${id}`;
// Project chats by run id, Relay chats by their `relay:` key.
const kept = () =>
  [...mounted.keys()].map((entry) =>
    entry.startsWith(`${scope.viewKey}:`) ? entry.slice(scope.viewKey.length + 1) : entry,
  );
function show(id: string) {
  workspace.selectWorker(id);
  render();
}
const part = <T,>(id: string, type: unknown) =>
  elements(trees.get(key(id))).find((element) => element.type === type)?.props as T;

beforeEach(() => {
  root = createHookHarness();
  runtime.current = root;
  mounted.clear();
  trees.clear();
  page = "chat";
  live = new Set([...ids, ...relayIds]);
  listed = new Set([...ids, ...relayIds]);
  viewLoaded = true;
  release = () => {};
  api = {
    action: vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    ),
    openWebLink: vi.fn(),
  } as unknown as ApplicationClient;
  const saved = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (name: string) => saved.get(name) ?? null,
    setItem: (name: string, value: string) => saved.set(name, value),
    removeItem: (name: string) => saved.delete(name),
  });
  scope = new ProjectScope("/db", "/project", "instance");
  scope.activate();
  open = [scope];
  vi.mocked(useProjectScope).mockImplementation(
    () =>
      ({
        scope,
        retainedScopes: open,
        ...scope.snapshot(),
        setSelected: (change: never) => scope.set("selected", change),
        setWorkerSelection: (change: never) => scope.set("workerSelection", change),
        setChatRequest: (change: never) => scope.set("chatRequest", change),
        setGitSetupProject: (change: never) => scope.set("gitSetupProject", change),
      }) as unknown as ReturnType<typeof useProjectScope>,
  );
  render();
});

describe("kept worker chats", () => {
  it("opening a ninth worker unmounts the least recently shown", () => {
    for (const id of ids.slice(0, 8)) show(id);
    expect(kept()).toEqual(ids.slice(0, 8));
    // Showing w1 again makes it the most recent, so w2 is now the oldest.
    show("w1");
    show("w9");
    expect(kept()).toHaveLength(8);
    expect(kept()).not.toContain("w2");
    expect(kept()).toContain("w1");
    expect(workspace.workerId).toBe("w9");
  });

  it("unmounts a hidden worker whose run ended, but not the one on screen", () => {
    show("w1");
    show("w2");
    live.delete("w1");
    live.delete("w2");
    render();
    expect(kept()).toEqual(["w2"]);
  });

  it("keeps the selected worker mounted while another page is active", () => {
    show("w1");
    page = "home";
    live.delete("w1");
    render();
    expect(kept()).toEqual(["w1"]);
    expect(part<{ present: boolean }>("w1", ChatComposer).present).toBe(false);
  });

  it("keeps a chat with a send in flight until the send settles", async () => {
    show("w1");
    const sent = part<{ onSend(text: string): Promise<boolean> }>("w1", ChatComposer).onSend(
      "Follow up",
    );
    render();
    show("w2");
    live.delete("w1");
    render();
    expect(kept()).toEqual(["w1", "w2"]);
    release();
    expect(await sent).toBe(true);
    render();
    expect(kept()).toEqual(["w2"]);
    // The accepted send cleared the draft before the chat was released.
    show("w1");
    expect(part<{ draft: string }>("w1", ChatComposer).draft).toBe("");
  });

  it("pauses kept chats that are not shown, and keeps one with unfinished work running", () => {
    show("w1");
    show("w2");
    const modes = () => {
      runtime.current = root;
      return Object.fromEntries(
        elements(root.render(Workspace))
          .filter((element) => element.type === Activity)
          .map((element) => {
            const child = element.props.children as { type: unknown; key: string | null };
            return [child.type === ChatPage ? "chat" : child.key, element.props.mode];
          }),
      );
    };
    // The conversation stays running under its shown worker; the worker not shown is paused.
    expect(modes()).toEqual({ chat: "visible", [key("w1")]: "hidden", [key("w2")]: "visible" });
    runtime.current = root;
    const page = elements(root.render(Workspace)).find((element) => element.type === ChatPage)
      ?.props as { onBusyChange(busy: boolean): void; onCopied(): void };
    page.onBusyChange(true);
    page.onCopied();
    part<{ onSend(text: string): Promise<boolean> }>("w1", ChatComposer).onSend("Follow up");
    render();
    expect(modes()[key("w1")]).toBe("visible");
    // Each kept chat's draft is held beside its view, so pausing the view never closes it.
    runtime.current = root;
    const holds = elements(root.render(Workspace)).filter(
      (element) => element.type === ChatDraftHold,
    );
    expect(holds.map((hold) => (hold.props as { draftKey: string }).draftKey)).toEqual(
      expect.arrayContaining(["code60.workerDraft:w1", "code60.workerDraft:w2"]),
    );
    const held = createHookHarness();
    runtime.current = held;
    expect(held.render(() => ChatDraftHold(holds[0]?.props as never))).toBeNull();
    held.unmount();
    runtime.current = root;
  });
  it("reopens a released chat at the latest messages, with its draft", () => {
    // Recency, not a run's end, releases w1 here, so its transcript and draft must come back.
    show("w1");
    const props = () => part<{ earlier: number; onShowEarlier(): void }>("w1", ChatTranscript);
    const first = mounted.get(key("w1"));
    const fresh = props().earlier;
    expect(fresh).toBeGreaterThan(0);
    // Widen the window and start a reply: state a kept chat would keep.
    props().onShowEarlier();
    part<{ onEdit(text: string): void }>("w1", ChatComposer).onEdit("Half-written");
    render();
    expect(props().earlier).toBeLessThan(fresh);
    for (const id of ids.slice(1)) show(id);
    expect(kept()).not.toContain("w1");
    show("w1");
    // A new mount: the first window again, at the latest messages, and the saved draft.
    expect(mounted.get(key("w1"))).not.toBe(first);
    expect(props().earlier).toBe(fresh);
    expect(part<{ draft: string }>("w1", ChatComposer).draft).toBe("Half-written");
  });

  it("counts hidden Relay chats and project chats toward one cap", () => {
    for (const id of relayIds) show(id);
    for (const id of ids.slice(0, 4)) show(id);
    expect(kept()).toHaveLength(8);
    show("w5");
    // The ninth chat releases the oldest of either kind: the first Relay chat shown.
    expect(kept()).toHaveLength(8);
    expect(kept()).not.toContain("relay:r1");
    expect(kept()).toEqual(expect.arrayContaining(["relay:r2", "w1", "w5"]));
  });

  it("unmounts a hidden worker whose run left the run list, but not the one on screen", () => {
    show("w1");
    show("w2");
    listed.delete("w1");
    render();
    expect(kept()).toEqual(["w2"]);
    expect(workspace.project.keptWorkers.map((chat) => chat.id)).toEqual(["w2"]);
  });

  it("keeps hidden workers while their project's run list has not loaded", () => {
    show("w1");
    show("w2");
    viewLoaded = false;
    live.delete("w1");
    render();
    // Nothing is known about w1 until the run list loads, so its end does not release it yet.
    expect(kept()).toEqual(["w1", "w2"]);
    viewLoaded = true;
    render();
    expect(kept()).toEqual(["w2"]);
  });

  it("releases a closed project's hidden chats", () => {
    const first = scope;
    show("w1");
    const second = new ProjectScope("/db", "/other", "other");
    second.activate();
    open = [first, second];
    scope = second;
    render();
    // w1 is the first project's selected worker, so it stays while that project is open.
    expect([...mounted.keys()]).toEqual([`${first.viewKey}:w1`]);
    open = [second];
    render();
    expect([...mounted.keys()]).toEqual([]);
    expect(workspace.project.keptWorkers).toEqual([]);
  });
});
