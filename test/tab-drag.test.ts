import type { DragEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { createHookHarness } from "./support/hook-harness.js";

const runtime = vi.hoisted(() => ({
  current: undefined as ReturnType<typeof createHookHarness> | undefined,
}));

vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness: create } = await import("./support/hook-harness.js");
  runtime.current = create();
  return { ...actual, ...runtime.current.hooks };
});

import {
  resolveTabDrop,
  TAB_DRAG_MIMES,
  type TabBox,
  useTabStripDrag,
} from "../src/renderer/tab-drag.js";

const threeBoxes: readonly TabBox[] = [
  { left: 0, width: 100 },
  { left: 100, width: 100 },
  { left: 200, width: 100 },
];

describe("resolveTabDrop", () => {
  it("returns undefined for invalid indices, fewer than two tabs, or hovering over the dragged tab", () => {
    expect(resolveTabDrop([], 0, 10)).toBeUndefined();
    expect(resolveTabDrop([{ left: 0, width: 100 }], 0, 80)).toBeUndefined();
    expect(resolveTabDrop(threeBoxes, -1, 150)).toBeUndefined();
    expect(resolveTabDrop(threeBoxes, 3, 150)).toBeUndefined();
    expect(resolveTabDrop(threeBoxes, 0, 50)).toBeUndefined();
    expect(resolveTabDrop(threeBoxes, 1, 140)).toBeUndefined();
    expect(resolveTabDrop(threeBoxes, 2, 250)).toBeUndefined();
  });

  it("places a tab moved rightward across immediate and further neighbors, or past the trailing edge", () => {
    // Immediate right neighbor swaps even on its leading half or center.
    expect(resolveTabDrop(threeBoxes, 0, 110)).toEqual({ to: 1, atIndex: 2, edge: "before" });
    expect(resolveTabDrop(threeBoxes, 0, 150)).toEqual({ to: 1, atIndex: 2, edge: "before" });
    // Further tab splits at its midpoint: before C on the left half, after C at center/right.
    expect(resolveTabDrop(threeBoxes, 0, 220)).toEqual({ to: 1, atIndex: 2, edge: "before" });
    expect(resolveTabDrop(threeBoxes, 0, 250)).toEqual({ to: 2, atIndex: 2, edge: "after" });
    expect(resolveTabDrop(threeBoxes, 0, 290)).toEqual({ to: 2, atIndex: 2, edge: "after" });
    expect(resolveTabDrop(threeBoxes, 0, 420)).toEqual({ to: 2, atIndex: 2, edge: "after" });
    // Dragging the last tab past the trailing edge is a no-op.
    expect(resolveTabDrop(threeBoxes, 2, 340)).toBeUndefined();
  });

  it("places a tab moved leftward across immediate and further neighbors, or before the leading edge", () => {
    // Immediate left neighbor swaps even on its trailing half or center.
    expect(resolveTabDrop(threeBoxes, 2, 190)).toEqual({ to: 1, atIndex: 1, edge: "before" });
    expect(resolveTabDrop(threeBoxes, 2, 150)).toEqual({ to: 1, atIndex: 1, edge: "before" });
    // Further tab splits at its midpoint: before A at left/center, between A and B on right half.
    expect(resolveTabDrop(threeBoxes, 2, 50)).toEqual({ to: 0, atIndex: 0, edge: "before" });
    expect(resolveTabDrop(threeBoxes, 2, 80)).toEqual({ to: 1, atIndex: 1, edge: "before" });
    expect(resolveTabDrop(threeBoxes, 2, -20)).toEqual({ to: 0, atIndex: 0, edge: "before" });
    // Dragging the first tab before the leading edge is a no-op.
    expect(resolveTabDrop(threeBoxes, 0, -10)).toBeUndefined();
  });
});

describe("useTabStripDrag", () => {
  afterEach(() => {
    runtime.current?.unmount();
    vi.unstubAllGlobals();
  });

  function makeContainer(groups: Record<string, readonly TabBox[]>) {
    return {
      contains: (node: unknown) => (node as { inside?: boolean } | null)?.inside === true,
      querySelectorAll: (selector: string) => {
        const match = /data-tab-group="([^"]+)"/.exec(selector);
        const boxes = (match && groups[match[1] ?? ""]) ?? [];
        return boxes.map((box) => ({ getBoundingClientRect: () => box }));
      },
    } as unknown as HTMLElement;
  }

  function makeDataTransfer(initial: Record<string, string> = {}) {
    const store = new Map(Object.entries(initial));
    return {
      effectAllowed: "none",
      dropEffect: "none",
      get types() {
        return [...store.keys()];
      },
      setData(type: string, value: string) {
        store.set(type, value);
      },
      getData(type: string) {
        return store.get(type) ?? "";
      },
    };
  }

  it("reorders tabs within their own group, updates drop indicators, and ignores close-button or foreign drags", () => {
    const harness = runtime.current;
    if (!harness) throw new Error("missing hook harness");
    const frames: (() => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
      frames.push(cb);
      return frames.length;
    });

    const moveTab = vi.fn();
    const moveDoc = vi.fn();
    const render = (tabKeys = ["a", "b", "c"], docKeys = ["1", "2"]) =>
      harness.render(() =>
        useTabStripDrag({
          tab: { keys: tabKeys, move: moveTab },
          document: { keys: docKeys, move: moveDoc },
        }),
      );

    let drag = render();
    const container = makeContainer({
      tab: threeBoxes,
      document: [
        { left: 320, width: 100 },
        { left: 420, width: 100 },
      ],
    });

    // Starting a drag on the Close button cancels the drag immediately.
    const closePrevent = vi.fn();
    drag.itemProps("tab", "a", 0).onDragStart({
      target: { closest: (sel: string) => (sel === ".chat-tab-close" ? ({} as Element) : null) },
      dataTransfer: makeDataTransfer(),
      preventDefault: closePrevent,
    } as unknown as DragEvent<HTMLElement>);
    expect(closePrevent).toHaveBeenCalledOnce();

    // Unrelated external dragover/drop is ignored without preventDefault.
    const foreignPrevent = vi.fn();
    drag.stripProps.onDragOver({
      clientX: 150,
      currentTarget: container,
      dataTransfer: makeDataTransfer({ "text/plain": "hello" }),
      preventDefault: foreignPrevent,
    } as unknown as DragEvent<HTMLElement>);
    expect(foreignPrevent).not.toHaveBeenCalled();
    drag.stripProps.onDrop({
      clientX: 150,
      currentTarget: container,
      dataTransfer: makeDataTransfer({ "text/plain": "hello" }),
      preventDefault: foreignPrevent,
    } as unknown as DragEvent<HTMLElement>);
    expect(foreignPrevent).not.toHaveBeenCalled();

    // Start dragging tab "a" and verify deferred requestAnimationFrame dimming.
    const dt = makeDataTransfer();
    drag.itemProps("tab", "a", 0).onDragStart({
      target: { closest: () => null },
      dataTransfer: dt,
      preventDefault: vi.fn(),
    } as unknown as DragEvent<HTMLElement>);
    expect(dt.getData(TAB_DRAG_MIMES.tab)).toBe("a");
    expect(dt.effectAllowed).toBe("move");
    expect(render().itemProps("tab", "a", 0)["data-dragging"]).toBeUndefined();
    frames.shift()?.();
    drag = render();
    expect(drag.itemProps("tab", "a", 0)["data-dragging"]).toBe(true);
    expect(drag.itemProps("document", "1", 0)["data-dragging"]).toBeUndefined();

    // Dragover tab "b" marks tab "c" with data-drop="before"; repeating same slot keeps state stable.
    const overPrevent = vi.fn();
    const overEvent = {
      clientX: 150,
      currentTarget: container,
      dataTransfer: dt,
      preventDefault: overPrevent,
    } as unknown as DragEvent<HTMLElement>;
    drag.stripProps.onDragOver(overEvent);
    expect(overPrevent).toHaveBeenCalledOnce();
    expect(dt.dropEffect).toBe("move");
    drag = render();
    expect(drag.itemProps("tab", "c", 2)["data-drop"]).toBe("before");
    drag.stripProps.onDragOver(overEvent);
    expect(render().itemProps("tab", "c", 2)["data-drop"]).toBe("before");

    // Moving between child nodes inside the strip preserves the drop indicator; leaving clears it.
    drag.stripProps.onDragLeave({
      currentTarget: container,
      relatedTarget: { inside: true } as unknown as EventTarget,
    } as unknown as DragEvent<HTMLElement>);
    expect(render().itemProps("tab", "c", 2)["data-drop"]).toBe("before");
    drag.stripProps.onDragLeave({
      currentTarget: container,
      relatedTarget: { inside: false } as unknown as EventTarget,
    } as unknown as DragEvent<HTMLElement>);
    drag = render();
    expect(drag.itemProps("tab", "c", 2)["data-drop"]).toBeUndefined();
    expect(drag.itemProps("tab", "a", 0)["data-dragging"]).toBe(true);

    // Dropping past the last tab moves "a" to index 2 and clears drag state.
    const dropPrevent = vi.fn();
    drag.stripProps.onDrop({
      clientX: 290,
      currentTarget: container,
      dataTransfer: dt,
      preventDefault: dropPrevent,
    } as unknown as DragEvent<HTMLElement>);
    expect(dropPrevent).toHaveBeenCalledOnce();
    expect(moveTab).toHaveBeenCalledWith("a", 2, 3);
    expect(moveDoc).not.toHaveBeenCalled();
    expect(render().itemProps("tab", "a", 0)["data-dragging"]).toBeUndefined();
  });

  it("handles fallback dataTransfer resolution, single-tab groups, self-drops, and dragend before RAF", () => {
    const harness = runtime.current;
    if (!harness) throw new Error("missing hook harness");
    // Without requestAnimationFrame (SSR/Node fallback), drag state marks immediately.
    vi.stubGlobal("requestAnimationFrame", undefined);
    const moveSidecar = vi.fn();
    const render = (keys = ["10", "20"]) =>
      harness.render(() =>
        useTabStripDrag({
          sidecar: { keys, move: moveSidecar },
        }),
      );

    let drag = render(["10"]);
    const singleContainer = makeContainer({ sidecar: [{ left: 0, width: 100 }] });
    const singleDt = makeDataTransfer();
    drag.itemProps("sidecar", "10", 0).onDragStart({
      target: null,
      dataTransfer: singleDt,
      preventDefault: vi.fn(),
    } as unknown as DragEvent<HTMLElement>);
    expect(render(["10"]).itemProps("sidecar", "10", 0)["data-dragging"]).toBe(true);

    // Single-tab group does not preventDefault on dragover.
    const singleOverPrevent = vi.fn();
    render(["10"]).stripProps.onDragOver({
      clientX: 80,
      currentTarget: singleContainer,
      dataTransfer: singleDt,
      preventDefault: singleOverPrevent,
    } as unknown as DragEvent<HTMLElement>);
    expect(singleOverPrevent).not.toHaveBeenCalled();

    // Dragend clears active drag; late RAF callback after dragend does not re-mark dragging.
    const frames: (() => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
      frames.push(cb);
      return 1;
    });
    drag = render(["10", "20"]);
    drag.itemProps("sidecar", "10", 0).onDragStart({
      target: null,
      dataTransfer: makeDataTransfer(),
      preventDefault: vi.fn(),
    } as unknown as DragEvent<HTMLElement>);
    drag.itemProps("sidecar", "10", 0).onDragEnd();
    frames.shift()?.();
    expect(render(["10", "20"]).itemProps("sidecar", "10", 0)["data-dragging"]).toBeUndefined();

    // Synthetic drop resolved directly from dataTransfer payload: self-drop is a no-op, valid drop moves.
    const twoContainer = makeContainer({
      sidecar: [
        { left: 0, width: 100 },
        { left: 100, width: 100 },
      ],
    });
    const fallbackDt = makeDataTransfer({ [TAB_DRAG_MIMES.sidecar]: "10" });
    render(["10", "20"]).stripProps.onDrop({
      clientX: 40,
      currentTarget: twoContainer,
      dataTransfer: fallbackDt,
      preventDefault: vi.fn(),
    } as unknown as DragEvent<HTMLElement>);
    expect(moveSidecar).not.toHaveBeenCalled();

    render(["10", "20"]).stripProps.onDrop({
      clientX: 150,
      currentTarget: twoContainer,
      dataTransfer: fallbackDt,
      preventDefault: vi.fn(),
    } as unknown as DragEvent<HTMLElement>);
    expect(moveSidecar).toHaveBeenCalledWith("10", 1, 2);
  });
});
