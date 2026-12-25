import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ApplicationClient } from "../bridge/index.js";
import {
  createTerminalOutputRouter,
  createTrailing,
  handleTerminalKeyEvent,
  TerminalPanel,
} from "./terminal-panel.js";

describe("TerminalPanel", () => {
  it("renders accessible terminal header and starting viewport", () => {
    const markup = renderToStaticMarkup(
      <TerminalPanel
        api={{} as ApplicationClient}
        target={{ kind: "relay" }}
        label="Relay"
        visible
      />,
    );
    expect(markup).toContain('aria-label="Terminal for Relay"');
    expect(markup).toContain("Starting…");
    expect(markup).toContain('data-terminal-state="connecting"');
  });

  it("defers macOS Cmd+V to native browser paste without calling clipboard.readText (avoiding double paste)", () => {
    const preventDefault = vi.fn();
    const readText = vi.fn(async () => "echo hi\n");
    const paste = vi.fn();
    const handled = handleTerminalKeyEvent(
      {
        type: "keydown",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        key: "v",
        preventDefault,
      },
      {
        mac: true,
        hasSelection: () => false,
        getSelection: () => "",
        paste,
        clipboard: { readText, writeText: vi.fn() },
        isDisposed: () => false,
      },
    );
    expect(handled).toBe(false);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(readText).not.toHaveBeenCalled();
    expect(paste).not.toHaveBeenCalled();
  });

  it("handles non-macOS Ctrl+Shift+V with preventDefault and a single clipboard paste", async () => {
    const preventDefault = vi.fn();
    const readText = vi.fn(async () => "git init\n");
    const paste = vi.fn();
    const handled = handleTerminalKeyEvent(
      {
        type: "keydown",
        metaKey: false,
        ctrlKey: true,
        altKey: false,
        shiftKey: true,
        key: "V",
        preventDefault,
      },
      {
        mac: false,
        hasSelection: () => false,
        getSelection: () => "",
        paste,
        clipboard: { readText, writeText: vi.fn() },
        isDisposed: () => false,
      },
    );
    expect(handled).toBe(false);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(paste).toHaveBeenCalledWith("git init\n"));
    expect(paste).toHaveBeenCalledTimes(1);
  });

  it("copies terminal selection on macOS Cmd+C and bubbles global shortcuts", () => {
    const preventDefault = vi.fn();
    const writeText = vi.fn(async () => {});
    const copyResult = handleTerminalKeyEvent(
      {
        type: "keydown",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        key: "c",
        preventDefault,
      },
      {
        mac: true,
        hasSelection: () => true,
        getSelection: () => "selected text",
        paste: vi.fn(),
        clipboard: { readText: vi.fn(), writeText },
        isDisposed: () => false,
      },
    );
    expect(copyResult).toBe(false);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith("selected text");

    const globalShortcut = handleTerminalKeyEvent(
      {
        type: "keydown",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        key: "k",
        preventDefault: vi.fn(),
      },
      {
        mac: true,
        isAppShortcut: (press) => press.metaKey && press.key === "k",
        hasSelection: () => false,
        getSelection: () => "",
        paste: vi.fn(),
        clipboard: undefined,
        isDisposed: () => false,
      },
    );
    expect(globalShortcut).toBe(false);
  });

  it("tells the shell only the size a resize settles on", () => {
    const pending = new Map<number, () => void>();
    let next = 0;
    const timers = {
      set: (callback: () => void) => {
        pending.set(++next, callback);
        return next;
      },
      clear: (handle: unknown) => void pending.delete(handle as number),
    };
    const fire = () => {
      const callbacks = [...pending.values()];
      pending.clear();
      for (const callback of callbacks) callback();
    };
    const sent: number[] = [];
    const settled = createTrailing<number>((cols) => sent.push(cols), 100, timers);
    settled.push(80);
    settled.push(81);
    settled.push(82);
    expect(pending.size).toBe(1);
    fire();
    expect(sent).toEqual([82]);
    settled.push(90);
    settled.cancel();
    settled.cancel();
    fire();
    expect(sent).toEqual([82]);
    settled.push(91);
    fire();
    expect(sent).toEqual([82, 91]);
  });

  it("waits on the real clock by default", () => {
    vi.useFakeTimers();
    try {
      const run = vi.fn();
      const settled = createTrailing<number>(run, 100);
      settled.push(1);
      settled.push(2);
      vi.advanceTimersByTime(99);
      expect(run).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(run).toHaveBeenCalledExactlyOnceWith(2);
      settled.push(3);
      settled.cancel();
      vi.advanceTimersByTime(200);
      expect(run).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("createTerminalOutputRouter", () => {
  const data = (id: string, text: string) => ({ id, type: "data" as const, data: text });

  it("replays output that arrived for the new terminal while its open was pending", () => {
    const router = createTerminalOutputRouter();
    router.beginOpen();
    router.handle(data("other", "noise"));
    router.handle(data("mine", "hello "));
    expect(router.opened("mine")).toEqual([{ kind: "write", data: "hello " }]);
    expect(router.bufferedCount()).toBe(0);
    expect(router.handle(data("mine", "world"))).toEqual({ kind: "write", data: "world" });
    expect(router.handle(data("other", "noise"))).toBeNull();
  });

  it("buffers nothing after the shell exits", () => {
    const router = createTerminalOutputRouter();
    router.beginOpen();
    router.opened("mine");
    expect(router.handle({ id: "mine", type: "exit", code: 0, signal: null })).toEqual({
      kind: "exit",
      code: 0,
      signal: null,
    });
    expect(router.activeId()).toBeNull();
    for (let index = 0; index < 100; index += 1) router.handle(data("other", "x"));
    expect(router.bufferedCount()).toBe(0);
  });

  it("drops the buffer and stops buffering when the open fails", () => {
    const router = createTerminalOutputRouter();
    router.beginOpen();
    router.handle(data("other", "x"));
    expect(router.bufferedCount()).toBe(1);
    router.failed();
    expect(router.bufferedCount()).toBe(0);
    router.handle(data("other", "x"));
    expect(router.bufferedCount()).toBe(0);
  });

  it("reports a shell that exited while its open was pending (#685 L)", () => {
    const router = createTerminalOutputRouter();
    router.beginOpen();
    router.handle(data("mine", "bye"));
    router.handle({ id: "other", type: "exit", code: 1, signal: null });
    router.handle({ id: "mine", type: "exit", code: 0, signal: null });
    expect(router.opened("mine")).toEqual([
      { kind: "write", data: "bye" },
      { kind: "exit", code: 0, signal: null },
    ]);
    expect(router.activeId()).toBeNull();
  });

  it("ignores exit events for other terminals", () => {
    const router = createTerminalOutputRouter();
    router.beginOpen();
    router.opened("mine");
    expect(router.handle({ id: "other", type: "exit", code: 1, signal: null })).toBeNull();
    expect(router.activeId()).toBe("mine");
  });
});
