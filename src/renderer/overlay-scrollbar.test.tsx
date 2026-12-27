import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attachOverlayScrollbar,
  dragRatio,
  OverlayScrollbar,
  thumbGeometry,
} from "./overlay-scrollbar.js";

type Listener = (event: unknown) => void;

class FakeElement {
  readonly listeners = new Map<string, Listener[]>();
  readonly attributes = new Set<string>();
  readonly style: Record<string, string> = {};
  parentElement: FakeElement | null = null;
  children: FakeElement[] = [];
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  top = 0;
  captured: number | undefined;
  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  removeEventListener(type: string, listener: Listener) {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((entry) => entry !== listener),
    );
  }
  toggleAttribute(name: string, force?: boolean) {
    if (force ?? !this.attributes.has(name)) this.attributes.add(name);
    else this.attributes.delete(name);
  }
  setPointerCapture(id: number) {
    this.captured = id;
  }
  getBoundingClientRect() {
    return { top: this.top };
  }
  fire(type: string, event: Record<string, unknown> = {}) {
    for (const listener of this.listeners.get(type) ?? []) listener({ ...event, target: this });
  }
  count(type: string) {
    return this.listeners.get(type)?.length ?? 0;
  }
}

/** Observers that report only when the test says the browser would. */
function stubObservers() {
  const resizes: { observed: Set<unknown>; callback: () => void; disconnected: boolean }[] = [];
  const mutations: { callback: () => void; disconnected: boolean }[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observed = new Set<unknown>();
      disconnected = false;
      constructor(public callback: () => void) {
        resizes.push(this);
      }
      observe(target: unknown) {
        this.observed.add(target);
      }
      disconnect() {
        this.observed.clear();
        this.disconnected = true;
      }
    },
  );
  vi.stubGlobal(
    "MutationObserver",
    class {
      disconnected = false;
      constructor(public callback: () => void) {
        mutations.push(this);
      }
      observe() {}
      disconnect() {
        this.disconnected = true;
      }
    },
  );
  return { resizes, mutations };
}

function parts() {
  const scroller = new FakeElement();
  const anchor = new FakeElement();
  const track = new FakeElement();
  const thumb = new FakeElement();
  const content = new FakeElement();
  track.parentElement = anchor;
  scroller.children = [anchor, content];
  scroller.clientHeight = 400;
  scroller.scrollHeight = 1200;
  const attach = () =>
    attachOverlayScrollbar(
      scroller as unknown as HTMLElement,
      track as unknown as HTMLElement,
      thumb as unknown as HTMLElement,
    );
  return { scroller, anchor, track, thumb, content, attach };
}

afterEach(() => vi.unstubAllGlobals());

describe("thumbGeometry", () => {
  it("has no thumb while everything fits", () => {
    expect(thumbGeometry(0, 400, 400)).toBeNull();
    expect(thumbGeometry(0, 401, 400)).toBeNull();
    expect(thumbGeometry(0, 800, 0)).toBeNull();
  });

  it("sizes the thumb by the share that shows and places it by the scroll position", () => {
    expect(thumbGeometry(0, 1200, 400)).toEqual({ size: 400 / 3, offset: 0 });
    const end = thumbGeometry(800, 1200, 400);
    expect(end && end.offset + end.size).toBeCloseTo(400);
    // Past either end, the thumb stays on its track.
    expect(thumbGeometry(-50, 1200, 400)?.offset).toBe(0);
    const over = thumbGeometry(5000, 1200, 400);
    expect(over && over.offset + over.size).toBeCloseTo(400);
  });

  it("keeps a long list's thumb big enough to grab", () => {
    expect(thumbGeometry(0, 100000, 400)?.size).toBe(32);
  });

  it("moves the content by how far the thumb can travel", () => {
    expect(dragRatio(1200, 400, 100)).toBeCloseTo(800 / 300);
    expect(dragRatio(1200, 400, 400)).toBe(0);
  });
});

describe("attachOverlayScrollbar", () => {
  it("draws the thumb for the scroll position and hides the track when nothing scrolls", () => {
    const { resizes } = stubObservers();
    const { scroller, track, thumb, attach } = parts();
    attach();
    expect(track.attributes.has("hidden")).toBe(false);
    expect(track.style.blockSize).toBe("400px");
    expect(thumb.style.blockSize).toBe(`${400 / 3}px`);
    expect(thumb.style.transform).toBe("translateY(0px)");
    scroller.scrollTop = 800;
    scroller.fire("scroll");
    expect(thumb.style.transform).toBe(`translateY(${400 - 400 / 3}px)`);
    scroller.scrollHeight = 300;
    resizes[0]?.callback();
    expect(track.attributes.has("hidden")).toBe(true);
  });

  it("watches the area and what it holds, and again when its children change", () => {
    const { resizes, mutations } = stubObservers();
    const { scroller, anchor, content, attach } = parts();
    attach();
    // The anchor holding the scrollbar itself is not watched.
    expect([...(resizes[0]?.observed ?? [])]).toEqual([scroller, content]);
    const added = new FakeElement();
    scroller.children = [anchor, content, added];
    mutations[0]?.callback();
    expect([...(resizes[0]?.observed ?? [])]).toEqual([scroller, content, added]);
  });

  it("scrolls the area as the thumb is dragged, and stops when it is let go", () => {
    stubObservers();
    const { scroller, thumb, attach } = parts();
    attach();
    const prevented = vi.fn();
    thumb.fire("pointerdown", { button: 2, clientY: 10, pointerId: 1, preventDefault: prevented });
    expect(thumb.captured).toBeUndefined();
    thumb.fire("pointerdown", { button: 0, clientY: 10, pointerId: 7, preventDefault: prevented });
    expect(prevented).toHaveBeenCalledOnce();
    expect(thumb.captured).toBe(7);
    expect(thumb.attributes.has("data-dragging")).toBe(true);
    // 100px of thumb travel is 800 / (400 - 400/3) of the content's.
    thumb.fire("pointermove", { clientY: 110 });
    expect(scroller.scrollTop).toBeCloseTo(100 * dragRatio(1200, 400, 400 / 3));
    thumb.fire("pointerup");
    expect(thumb.attributes.has("data-dragging")).toBe(false);
    const rest = scroller.scrollTop;
    thumb.fire("pointermove", { clientY: 300 });
    expect(scroller.scrollTop).toBe(rest);
  });

  it("pages toward a click on the bare track, and ignores a click on the thumb or a second button", () => {
    stubObservers();
    const { scroller, track, thumb, attach } = parts();
    attach();
    scroller.scrollTop = 500;
    thumb.top = 200;
    track.fire("pointerdown", { button: 0, clientY: 250 });
    expect(scroller.scrollTop).toBe(500 + 0.9 * 400);
    track.fire("pointerdown", { button: 0, clientY: 100 });
    expect(scroller.scrollTop).toBe(500);
    track.fire("pointerdown", { button: 2, clientY: 100 });
    expect(scroller.scrollTop).toBe(500);
    for (const listener of track.listeners.get("pointerdown") ?? [])
      listener({ button: 0, clientY: 100, target: thumb });
    expect(scroller.scrollTop).toBe(500);
  });

  it("does nothing while there is nothing to scroll", () => {
    stubObservers();
    const { scroller, track, thumb, attach } = parts();
    scroller.scrollHeight = 400;
    attach();
    expect(track.attributes.has("hidden")).toBe(true);
    thumb.fire("pointerdown", { button: 0, clientY: 0, pointerId: 1, preventDefault: vi.fn() });
    expect(thumb.captured).toBeUndefined();
    track.fire("pointerdown", { button: 0, clientY: 0 });
    expect(scroller.scrollTop).toBe(0);
  });

  it("lets go of every listener and observer", () => {
    const { resizes, mutations } = stubObservers();
    const { scroller, track, thumb, attach } = parts();
    attach()();
    expect(resizes[0]?.disconnected).toBe(true);
    expect(mutations[0]?.disconnected).toBe(true);
    expect(scroller.count("scroll")).toBe(0);
    expect(track.count("pointerdown")).toBe(0);
    for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"])
      expect(thumb.count(type), type).toBe(0);
  });
});

it("renders a hidden track that the browser fills in, out of the accessibility tree", () => {
  expect(renderToStaticMarkup(<OverlayScrollbar />)).toBe(
    '<div class="overlay-scrollbar" aria-hidden="true"><div class="overlay-scrollbar-track" hidden=""><div class="overlay-scrollbar-thumb"></div></div></div>',
  );
});
