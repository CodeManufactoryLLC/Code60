import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chatHistoryRailBox,
  chatHistoryResizeHandlers,
  chatHistoryWidthForKey,
  chatHistoryWidthKey,
  chatHistoryWidthStep,
  clampChatHistoryWidth,
  defaultChatHistoryWidth,
  loadChatHistoryWidth,
  maxChatHistoryWidth,
  minChatHistoryWidth,
  parseChatHistoryWidth,
  saveChatHistoryWidth,
} from "./chat-history-width.js";

afterEach(() => vi.unstubAllGlobals());

describe("chat history width", () => {
  it("falls back to the default for missing or unreadable stored widths", () => {
    for (const stored of [null, undefined, "", "wide", "NaN"])
      expect(parseChatHistoryWidth(stored)).toBe(defaultChatHistoryWidth);
  });

  it("keeps stored widths within the column limits", () => {
    expect(parseChatHistoryWidth("320")).toBe(320);
    expect(parseChatHistoryWidth("10")).toBe(minChatHistoryWidth);
    expect(parseChatHistoryWidth("5000")).toBe(maxChatHistoryWidth);
  });

  it("leaves the conversation room beside the column and rounds to whole pixels", () => {
    expect(clampChatHistoryWidth(300.6)).toBe(301);
    expect(clampChatHistoryWidth(540, 800)).toBe(440);
    // A narrow window still keeps the column usable rather than collapsing it.
    expect(clampChatHistoryWidth(400, 400)).toBe(minChatHistoryWidth);
  });

  it("moves the edge by one step per arrow key and jumps to the limits on Home and End", () => {
    expect(chatHistoryWidthForKey("ArrowRight", 256)).toBe(256 + chatHistoryWidthStep);
    expect(chatHistoryWidthForKey("ArrowLeft", 256)).toBe(256 - chatHistoryWidthStep);
    expect(chatHistoryWidthForKey("ArrowLeft", minChatHistoryWidth)).toBe(minChatHistoryWidth);
    expect(chatHistoryWidthForKey("Home", 400)).toBe(minChatHistoryWidth);
    expect(chatHistoryWidthForKey("End", 256)).toBe(maxChatHistoryWidth);
    expect(chatHistoryWidthForKey("End", 256, 900)).toBe(540);
    expect(chatHistoryWidthForKey("Enter", 256)).toBeNull();
  });

  it("remembers the width in browser storage", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    });
    expect(loadChatHistoryWidth()).toBe(defaultChatHistoryWidth);
    saveChatHistoryWidth(360);
    expect(store.get(chatHistoryWidthKey)).toBe("360");
    expect(loadChatHistoryWidth()).toBe(360);
  });

  it("keeps working when browser storage is unavailable", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(loadChatHistoryWidth()).toBe(defaultChatHistoryWidth);
    expect(() => saveChatHistoryWidth(300)).not.toThrow();
  });
});

describe("chat history resize handlers", () => {
  function harness(box: { left: number; width: number; available?: number } | null) {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    });
    const widths: number[] = [];
    const resizing: boolean[] = [];
    const handlers = chatHistoryResizeHandlers({
      width: 256,
      rail: () => (box ? { available: undefined, ...box } : null),
      onWidth: (width) => widths.push(width),
      onResizing: (value) => resizing.push(value),
    });
    const captured = new Set<number>();
    const target = {
      setPointerCapture: (id: number) => captured.add(id),
      hasPointerCapture: (id: number) => captured.has(id),
      releasePointerCapture: (id: number) => captured.delete(id),
    };
    const pointer = (clientX: number, button = 0) => ({
      button,
      pointerId: 1,
      clientX,
      currentTarget: target,
      preventDefault: vi.fn(),
    });
    return { store, widths, resizing, handlers, captured, pointer };
  }

  it("previews widths while dragging and saves the final width on release", () => {
    const { store, widths, resizing, handlers, captured, pointer } = harness({
      left: 100,
      width: 420,
      available: 1200,
    });
    handlers.onPointerMove(pointer(400));
    expect(widths).toEqual([]);
    handlers.onPointerDown(pointer(356, 2));
    expect(captured.size).toBe(0);
    const down = pointer(356);
    handlers.onPointerDown(down);
    expect(down.preventDefault).toHaveBeenCalled();
    expect(resizing).toEqual([true]);
    handlers.onPointerMove(pointer(520));
    handlers.onPointerMove(pointer(5000));
    expect(widths).toEqual([420, maxChatHistoryWidth]);
    expect(store.has(chatHistoryWidthKey)).toBe(false);
    handlers.onPointerUp(pointer(520));
    expect(captured.size).toBe(0);
    handlers.onPointerUp(pointer(520));
    handlers.onLostPointerCapture();
    expect(resizing).toEqual([true, false]);
    expect(store.get(chatHistoryWidthKey)).toBe("420");
  });

  it("saves keyboard steps and double-click resets, ignoring other keys", () => {
    const { store, widths, handlers } = harness(null);
    const other = { key: "Tab", preventDefault: vi.fn() };
    handlers.onKeyDown(other);
    expect(other.preventDefault).not.toHaveBeenCalled();
    const right = { key: "ArrowRight", preventDefault: vi.fn() };
    handlers.onKeyDown(right);
    expect(right.preventDefault).toHaveBeenCalled();
    expect(store.get(chatHistoryWidthKey)).toBe(String(256 + chatHistoryWidthStep));
    handlers.onDoubleClick();
    expect(widths).toEqual([256 + chatHistoryWidthStep, defaultChatHistoryWidth]);
    expect(store.get(chatHistoryWidthKey)).toBe(String(defaultChatHistoryWidth));
    // Before the column mounts, a released drag keeps the width it started with.
    handlers.onLostPointerCapture();
    expect(store.get(chatHistoryWidthKey)).toBe("256");
  });

  it("measures the column and the space it shares", () => {
    expect(chatHistoryRailBox(null)).toBeNull();
    expect(
      chatHistoryRailBox({
        getBoundingClientRect: () => ({ left: 10, width: 300 }),
        parentElement: { getBoundingClientRect: () => ({ width: 1000 }) },
      }),
    ).toEqual({ left: 10, width: 300, available: 1000 });
    expect(
      chatHistoryRailBox({
        getBoundingClientRect: () => ({ left: 0, width: 256 }),
        parentElement: null,
      }),
    ).toEqual({ left: 0, width: 256, available: undefined });
    // Inside the left app sidebar, measure available space from the workspace, not the sidebar wrapper.
    expect(
      chatHistoryRailBox({
        getBoundingClientRect: () => ({ left: 48, width: 320 }),
        parentElement: { getBoundingClientRect: () => ({ width: 320 }) },
        closest: (selector: string) =>
          selector === ".app-sidebar"
            ? {
                getBoundingClientRect: () => ({ left: 48, width: 320 }),
                parentElement: {
                  getBoundingClientRect: () => ({ left: 0, right: 1440, width: 1440 }),
                },
              }
            : null,
      }),
    ).toEqual({ left: 48, width: 320, available: 1392 });
  });
});
