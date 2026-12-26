import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  current: undefined as
    | ReturnType<typeof import("./support/hook-harness.js").createHookHarness>
    | undefined,
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  return { ...actual, ...runtime.current.hooks };
});

import type { ChatImage, OrchestrationChat, Snapshot } from "../src/bridge/index.js";
import type { RunEvent, RunStatus } from "../src/core/index.js";
import { ChatHistoryPanel } from "../src/renderer/chat-history-panel.js";
import { ImagePreview } from "../src/renderer/chat-image.js";
import { ChatTranscript } from "../src/renderer/chat-transcript.js";
import type { NavigationActions } from "../src/renderer/navigation-actions.js";
import { usePendingPrompt } from "../src/renderer/pending-prompt.js";
import { useShownView } from "../src/renderer/shown-view.js";
import { applyUpdate } from "../src/renderer/snapshot-state.js";
import { useStickToBottom } from "../src/renderer/stick-to-bottom.js";
import { useMainTabs } from "../src/renderer/work-area-tabs.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
const prompt = (turn: number, automatic = false) =>
  ({
    runId: "run",
    at: "2026-01-01",
    type: "prompt",
    turn,
    text: "text",
    ...(automatic ? { origin: "automatic" } : {}),
  }) as RunEvent;

afterEach(() => {
  harness().unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("pending prompt", () => {
  it("echoes a sent prompt until its record arrives", () => {
    let events = [prompt(1)];
    const render = () => harness().render(() => usePendingPrompt(events, "chat"));
    expect(render().pending).toBeUndefined();
    render().begin("Second");
    expect(render().pending).toEqual({ key: "chat", text: "Second", afterTurn: 1 });
    // An automatic worker update is not the user's prompt.
    events = [...events, prompt(2, true)];
    expect(render().pending?.text).toBe("Second");
    events = [...events, prompt(2)];
    render();
    expect(render().pending).toBeUndefined();
  });

  it("drops a refused prompt at once and an unrecorded accepted one after a grace period", () => {
    vi.useFakeTimers();
    const events = [prompt(1)];
    const render = () => harness().render(() => usePendingPrompt(events, "chat"));
    render().begin("Refused");
    render().settle(false);
    expect(render().pending).toBeUndefined();
    render().begin("Accepted");
    render().settle(true);
    vi.advanceTimersByTime(9_000);
    expect(render().pending?.text).toBe("Accepted");
    // Sending again restarts the wait instead of letting the old timer clear the new echo.
    render().begin("Again");
    vi.advanceTimersByTime(5_000);
    expect(render().pending?.text).toBe("Again");
    render().settle(true);
    vi.advanceTimersByTime(10_000);
    expect(render().pending).toBeUndefined();
  });

  it("never shows one conversation's echo in another", () => {
    const events = [prompt(1)];
    let key = "a";
    const render = () => harness().render(() => usePendingPrompt(events, key));
    render().begin("For A");
    expect(render().pending?.text).toBe("For A");
    key = "b";
    expect(render().pending).toBeUndefined();
    key = "a";
    expect(render().pending).toBeUndefined();
  });

  it("keeps sending latched after settle(true) until the run turns active or the prompt lands", () => {
    vi.useFakeTimers();
    let events = [prompt(1)];
    let status: RunStatus = "idle";
    const render = () => harness().render(() => usePendingPrompt(events, "chat", status));
    expect(render().sending).toBe(false);
    render().begin("Hello");
    expect(render().sending).toBe(true);
    // HTTP 200 settles before SSE delivers run.status="running" or the prompt event.
    render().settle(true);
    expect(render().sending).toBe(true);
    // Once the run transitions to running, the live run status takes over immediately.
    status = "running";
    expect(render().sending).toBe(false);
    expect(render().pending?.text).toBe("Hello");
    // Once the recorded prompt lands, pending clears synchronously without waiting for an effect.
    events = [...events, prompt(2)];
    expect(render().pending).toBeUndefined();
    expect(render().sending).toBe(false);

    // If a turn finishes before running is ever observed, recording the prompt also clears sending.
    status = "idle";
    render().begin("Quick");
    render().settle(true);
    expect(render().sending).toBe(true);
    events = [...events, prompt(3)];
    expect(render().sending).toBe(false);
    expect(render().pending).toBeUndefined();
  });
});

describe("stick to bottom hook", () => {
  const observers: { callback: () => void; observed: unknown[]; disconnected: boolean }[] = [];
  beforeEach(() => {
    observers.length = 0;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private entry: (typeof observers)[number];
        constructor(callback: () => void) {
          this.entry = { callback, observed: [], disconnected: false };
          observers.push(this.entry);
        }
        observe(node: unknown) {
          this.entry.observed.push(node);
        }
        disconnect() {
          this.entry.disconnected = true;
        }
      },
    );
  });
  function viewport() {
    let top = 0;
    const listeners = new Map<string, () => void>();
    return {
      scrollHeight: 1000,
      clientHeight: 400,
      get scrollTop() {
        return top;
      },
      set scrollTop(value: number) {
        top = Math.max(0, Math.min(this.scrollHeight - this.clientHeight, value));
      },
      listeners,
      addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
    };
  }

  it("opens at the bottom, follows growth, and reports when the reader leaves and returns", () => {
    const element = viewport();
    const content = {};
    let active = true;
    let key = "a";
    const render = () => harness().render(() => useStickToBottom(active, key));
    const first = render();
    expect(first.pinned).toBe(true);
    first.viewport(element as unknown as HTMLDivElement);
    first.content(content as HTMLDivElement);
    render();
    expect(element.scrollTop).toBe(600);
    expect(observers.at(-1)?.observed).toEqual([element, content]);
    element.scrollHeight = 1500;
    observers.at(-1)?.callback();
    expect(element.scrollTop).toBe(1100);
    // Synchronous sync keeps pinned readers at the bottom before paint without waiting for ResizeObserver.
    element.scrollHeight = 1800;
    render().sync();
    expect(element.scrollTop).toBe(1400);
    element.scrollTop = 200;
    element.listeners.get("scroll")?.();
    expect(render().pinned).toBe(false);
    element.scrollHeight = 2200;
    render().sync();
    expect(element.scrollTop).toBe(200);
    element.scrollHeight = 3000;
    observers.at(-1)?.callback();
    expect(element.scrollTop).toBe(200);
    render().pin();
    expect(element.scrollTop).toBe(2600);
    expect(render().pinned).toBe(true);
    render().unpin();
    expect(render().pinned).toBe(false);

    // Hiding detaches every listener; showing again restores the saved position.
    active = false;
    render();
    expect(observers.at(-1)?.disconnected).toBe(true);
    expect(element.listeners.size).toBe(0);
    element.scrollTop = 0;
    render().pin();
    active = true;
    render();
    expect(element.scrollTop).toBe(2600);
    // A different conversation starts at its own newest content.
    render().unpin();
    key = "b";
    render();
    expect(render().pinned).toBe(true);
    expect(element.scrollTop).toBe(2600);
  });
});

describe("visual stability hooks", () => {
  it("holds the last resolved conversation in useShownView while a newly opened chat is arriving", () => {
    const relay = {
      kind: "relay",
      conversationId: "relay-conv",
      run: { id: "relay-run", status: "idle" },
      events: [],
      directory: null,
      updates: { paused: false, pending: 0 },
      error: null,
    } as unknown as OrchestrationChat;
    const assistant = {
      kind: "relay",
      customAgentId: "reviewer",
      conversationId: "reviewer-conv",
      run: { id: "reviewer-run", status: "idle" },
      events: [],
      directory: null,
      updates: { paused: false, pending: 0 },
      error: null,
    } as unknown as OrchestrationChat;
    const baseSnapshot = {
      revision: 1,
      database: "/db",
      databaseEpoch: 1,
      active: false,
      runs: [],
      liveIds: [],
      events: [],
      chats: [relay, assistant],
      knownProjects: [],
    } as unknown as Snapshot;
    let state = applyUpdate(undefined, baseSnapshot);
    let shown: string | undefined = "relay:reviewer";
    const render = () => harness().render(() => useShownView(state, shown));

    expect(render()?.snapshot.chat.conversationId).toBe("reviewer-conv");
    // Navigating to an assistant not yet in snapshot.chats keeps showing reviewer instead of flashing relay.
    shown = "relay:fresh";
    expect(render()?.snapshot.chat.conversationId).toBe("reviewer-conv");
    // Once the fresh assistant arrives in snapshot.chats, it takes over immediately.
    const fresh = {
      ...assistant,
      customAgentId: "fresh",
      conversationId: "fresh-conv",
      run: { id: "fresh-run", status: "idle" },
    } as unknown as OrchestrationChat;
    state = applyUpdate(state, { ...baseSnapshot, revision: 2, chats: [relay, assistant, fresh] });
    expect(render()?.snapshot.chat.conversationId).toBe("fresh-conv");
  });

  it("initializes useMainTabs with the shown tab synchronously on the first render", () => {
    const base = { opens: 0, known: "relay", ready: true };
    const result = harness().render(() =>
      useMainTabs({ ...base, shown: "relay", chatDisplayed: true, page: undefined }),
    );
    expect(result.tabs.entries).toEqual([{ id: "relay", kind: "chat", kept: false }]);
    harness().unmount();
    // A page on show is the first tab when Chats is not.
    const page = harness().render(() =>
      useMainTabs({ ...base, shown: "relay", chatDisplayed: false, page: "page:settings" }),
    );
    expect(page.tabs.entries).toEqual([{ id: "page:settings", kind: "page", kept: false }]);
  });

  it("gives a choice made for one chat to that chat only, so it never carries over to another", () => {
    let input = {
      shown: "a" as string | undefined,
      chatDisplayed: false,
      page: "page:settings" as string | undefined,
      opens: 0,
      known: "a\nb\nc",
      ready: true,
    };
    const render = () => harness().render(() => useMainTabs(input));
    const shape = () => {
      render();
      return render().tabs.entries.map(({ id, kept }) => (kept ? id.toUpperCase() : id));
    };
    expect(shape()).toEqual(["page:settings"]);
    // A search result asked for a new tab for chat "a", which never came on show (the New tab
    // stayed in front). The next chat opened, "b", is a plain choice: it takes the preview tab.
    render().intend("new", "a");
    input = { ...input, chatDisplayed: true, page: undefined, shown: "b", opens: 1 };
    expect(shape()).toEqual(["b"]);
    // A choice for no chat in particular goes to whichever chat shows next.
    render().intend("new", "");
    input = { ...input, shown: "c", opens: 2 };
    expect(shape()).toEqual(["b", "C"]);
  });

  it("drops the tab of a project that is gone, once the chat lists have loaded", () => {
    let input = {
      shown: undefined as string | undefined,
      chatDisplayed: false,
      page: "page:projects:gone" as string | undefined,
      opens: 0,
      known: "",
      projects: "page:projects:gone\npage:projects:p-1",
      ready: true,
    };
    const render = () => harness().render(() => useMainTabs(input));
    const shape = () => {
      render();
      return render().tabs.entries.map(({ id, kept }) => (kept ? id.toUpperCase() : id));
    };
    render().dispatch({ type: "keep", id: "page:projects:gone" });
    expect(shape()).toEqual(["PAGE:PROJECTS:GONE"]);
    // Its project is forgotten: the page shows the first project, and the old tab goes.
    input = { ...input, page: "page:projects:p-1", projects: "page:projects:p-1" };
    expect(shape()).toEqual(["page:projects:p-1"]);
  });

  it("follows the chat or page on show with one strip of tabs, and reopens a closed chat", () => {
    const listeners = new Map<string, (event: Event) => void>();
    vi.stubGlobal("document", {
      addEventListener: (type: string, listen: (event: Event) => void) =>
        listeners.set(type, listen),
      removeEventListener: (type: string) => listeners.delete(type),
    });
    let input = {
      shown: "a" as string | undefined,
      chatDisplayed: true,
      page: undefined as string | undefined,
      opens: 0,
      known: "a\nb",
      ready: true,
    };
    const render = () => harness().render(() => useMainTabs(input));
    // Effects change state after a render; the next render returns it.
    const shape = () => {
      render();
      return render().tabs.entries.map(({ id, kept }) => (kept ? id.toUpperCase() : id));
    };
    expect(shape()).toEqual(["a"]);
    // A page on show takes the preview tab; a chat chosen to be kept takes it back.
    input = { ...input, chatDisplayed: false, page: "page:settings" };
    expect(shape()).toEqual(["page:settings"]);
    render().intend("keep", "b");
    input = { ...input, chatDisplayed: true, page: undefined, shown: "b", opens: 1 };
    expect(shape()).toEqual(["B"]);
    // A middle click on a page entry opens its page in a new kept tab.
    const entry = {
      getAttribute: (name: string) => (name === "data-page-tab-choice" ? "" : null),
      hasAttribute: (name: string) => name === "data-page-tab-choice",
      click: vi.fn(),
    };
    const click = (type: string, change: { button?: number; isTrusted?: boolean } = {}) =>
      listeners.get(type)?.({
        type,
        button: 0,
        metaKey: false,
        ctrlKey: false,
        isTrusted: true,
        ...change,
        composedPath: () => [entry],
      } as unknown as Event);
    click("auxclick", { button: 1 });
    expect(entry.click).toHaveBeenCalledOnce();
    // The click it makes is not a person's, so it changes nothing.
    click("click", { isTrusted: false });
    input = { ...input, chatDisplayed: false, page: "page:inbox" };
    expect(shape()).toEqual(["B", "PAGE:INBOX"]);
    // A double-click on the entry of the page on show keeps its tab.
    click("click");
    input = { ...input, page: "page:usage" };
    expect(shape()).toEqual(["B", "PAGE:INBOX", "page:usage"]);
    click("dblclick");
    expect(shape()).toEqual(["B", "PAGE:INBOX", "PAGE:USAGE"]);
    // With its tab closed, the chat on show comes back with a tab when it is opened again.
    render().dispatch({ type: "close", id: "b" });
    input = { ...input, chatDisplayed: true, page: undefined };
    expect(shape()).toEqual(["PAGE:INBOX", "PAGE:USAGE", "b"]);
    render().dispatch({ type: "close", id: "b" });
    input = { ...input, opens: 2 };
    expect(shape()).toEqual(["PAGE:INBOX", "PAGE:USAGE", "b"]);
    // The shown chat is kept at once by a kept choice of it.
    render().intend("keep", "b");
    expect(shape()).toEqual(["PAGE:INBOX", "PAGE:USAGE", "B"]);
    harness().unmount();
    expect(listeners.size).toBe(0);
  });

  it("renders ChatTranscript rows on the first active frame instead of flashing blank", () => {
    let active = false;
    const render = () =>
      harness().render(() =>
        ChatTranscript({
          scrollKey: "chat",
          active,
          label: "Chat",
          items: [
            {
              kind: "prompt",
              id: "t1:p",
              index: 0,
              block: { key: "0", type: "prompt", text: "Hello" },
            },
          ],
          openLink: vi.fn(),
        }),
      );
    expect(elements(render()).some((node) => node.props["data-row"] === "t1:p")).toBe(false);
    active = true;
    // Rows appear on the very first active render without waiting for a post-paint effect.
    expect(elements(render()).some((node) => node.props["data-row"] === "t1:p")).toBe(true);
  });

  it("creates and revokes ImagePreview blob URLs before paint via useLayoutEffect", () => {
    const createObjectURL = vi.fn(() => "blob:preview-1");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    const image: ChatImage = {
      name: "shot.png",
      mimeType: "image/png",
      data: "iVBORw0KGgo=",
    };
    harness().render(() => ImagePreview({ image }));
    expect(createObjectURL).toHaveBeenCalledOnce();
    const second = harness().render(() => ImagePreview({ image }));
    expect(second.props.src).toBe("blob:preview-1");
    harness().unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:preview-1");
  });

  it("skips scanning eventsByRun in ChatHistoryPanel when server reply summaries exist, and falls back when absent", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    const nav = { pending: false, error: "", open: vi.fn() } as unknown as NavigationActions;
    const reply = (runId: string, turn: number): RunEvent =>
      ({ runId, at: "2026-01-01", type: "turnEnd", turn, stopReason: "end_turn" }) as RunEvent;
    const message = (runId: string): RunEvent =>
      ({ runId, at: "2026-01-01", type: "message", text: "Hi" }) as RunEvent;

    // A chat with a server `replies` summary should use it without scanning eventsByRun.
    const summarized = {
      kind: "project",
      projectId: "p1",
      run: { id: "c1", status: "idle", agent: "claude", pending: [] },
      replies: { count: 2 },
      workers: [],
    } as unknown as OrchestrationChat;
    const unsummarized = {
      kind: "project",
      projectId: "p1",
      run: { id: "c2", status: "idle", agent: "claude", pending: [] },
      workers: [],
    } as unknown as OrchestrationChat;
    const scannedEvents: RunEvent[] = [prompt(1), message("c2"), reply("c2", 1)];
    const render = (chats: OrchestrationChat[], eventsByRun: Record<string, readonly RunEvent[]>) =>
      harness().render(() =>
        ChatHistoryPanel({
          chatOpen: true,
          conversationVisible: true,
          chats,
          runs: [],
          loadedProjects: [
            { id: "p1", path: "/p1", active: true, chatIds: ["c1", "c2"], workerIds: [] },
          ],
          customAgents: [],
          selectedId: "other",
          database: "/db",
          eventsByRun,
          navigation: nav,
          onOpenProject: vi.fn(),
          onConnectDatabase: vi.fn(),
        }),
      );

    // With only summarized chats, even an entry in eventsByRun is skipped.
    const tree1 = render([summarized], { c1: scannedEvents });
    const sections1 = elements(tree1).find((node) => Array.isArray(node.props.sections))?.props
      .sections as { items: { id: string; unread: number }[] }[];
    expect(sections1.flatMap((s) => s.items).find((i) => i.id === "c1")?.unread).toBe(2);

    // With an unsummarized chat, fallback scans its eventsByRun entry.
    const tree2 = render([summarized, unsummarized], { c1: scannedEvents, c2: scannedEvents });
    const sections2 = elements(tree2).find((node) => Array.isArray(node.props.sections))?.props
      .sections as { items: { id: string; unread: number }[] }[];
    expect(sections2.flatMap((s) => s.items).find((i) => i.id === "c2")?.unread).toBe(1);
  });
});
