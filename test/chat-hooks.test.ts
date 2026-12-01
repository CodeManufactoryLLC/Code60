import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunEvent } from "../src/core/index.js";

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

import { usePendingPrompt } from "../src/renderer/pending-prompt.js";
import { useStickToBottom } from "../src/renderer/stick-to-bottom.js";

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
    element.scrollTop = 200;
    element.listeners.get("scroll")?.();
    expect(render().pinned).toBe(false);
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
