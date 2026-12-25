import { afterEach, describe, expect, it, vi } from "vitest";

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

import type { OrchestrationChat } from "../src/bridge/index.js";
import { UnreadStore } from "../src/renderer/unread.js";
import { openUnreadKey, UnreadTracker } from "../src/renderer/unread-tracker.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};

const chat = (id: string, finishedTurn = 0, extra: Partial<OrchestrationChat> = {}) =>
  ({
    kind: "project",
    run: { id, agent: "claude", status: "idle", turns: 1, pending: [] },
    replies: { count: finishedTurn, lastTurn: finishedTurn, finishedTurn },
    ...extra,
  }) as unknown as OrchestrationChat;

/** A window whose focus and visibility the test sets. */
function page(focused: boolean, visible = true) {
  vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal("document", {
    visibilityState: visible ? "visible" : "hidden",
    hasFocus: () => focused,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
}

afterEach(() => {
  harness().unmount();
  vi.unstubAllGlobals();
});

describe("unread tracker", () => {
  it("finds the open chat's key, with Relay kept under its conversation", () => {
    const relay = {
      ...chat("relay-run"),
      kind: "relay",
      conversationId: "relay-1",
    } as OrchestrationChat;
    expect(openUnreadKey([relay, chat("a")], "relay-run")).toBe("relay:relay-1");
    expect(openUnreadKey([relay, chat("a")], "a")).toBe("a");
    // A worker, or nothing, is open: no chat with a dot.
    expect(openUnreadKey([chat("a")], "worker-1")).toBeUndefined();
    expect(openUnreadKey([chat("a")], undefined)).toBeUndefined();
  });

  it("clears the open chat's dot while the window is focused, and only then (REQ-007, REQ-008)", () => {
    const store = new UnreadStore(() => undefined);
    const render = (chats: OrchestrationChat[], openId: string | undefined) =>
      harness().render(() => UnreadTracker({ chats, openId, store }));
    page(true);
    expect(render([chat("a"), chat("b")], "a")).toBeNull();
    // Replies in both: the open chat's is seen, the other's is not.
    render([chat("a", 1), chat("b", 1)], "a");
    expect(store.unread("a")).toBe(false);
    expect(store.unread("b")).toBe(true);
    // The window loses focus: a new reply in the open chat is not seen.
    page(false);
    render([chat("a", 2), chat("b", 1)], "a");
    expect(store.unread("a")).toBe(true);
    // Focus returns with it open: cleared.
    page(true);
    render([chat("a", 2), chat("b", 1)], "a");
    expect(store.unread("a")).toBe(false);
    // Minimized (hidden) counts as unseen too.
    page(true, false);
    render([chat("a", 3), chat("b", 1)], "a");
    expect(store.unread("a")).toBe(true);
    // Opening the other chat clears its dot, however it was opened.
    page(true);
    render([chat("a", 3), chat("b", 1)], "b");
    expect(store.unread("b")).toBe(false);
    expect(store.unread("a")).toBe(true);
  });
});
