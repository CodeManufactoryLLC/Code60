import { describe, expect, it, vi } from "vitest";
import type { TimelineItem } from "./chat-timeline.js";
import { finishedRow } from "./chat-transcript.js";
import {
  createRowSettler,
  FINISHED,
  type Intersect,
  type IntersectEntry,
  intersectionObserve,
  OFFSCREEN,
  OFFSCREEN_MARGIN,
  resizeObserve,
  SETTLED,
} from "./settled-rows.js";

type Entry = { target: FakeRow; width: number };

class FakeRow {
  readonly attributes = new Set<string>();
  isConnected = true;
  constructor(finished: boolean) {
    if (finished) this.attributes.add(FINISHED);
  }
  hasAttribute(name: string) {
    return this.attributes.has(name);
  }
  setAttribute(name: string) {
    this.attributes.add(name);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  get settled() {
    return this.attributes.has(SETTLED);
  }
  get offscreen() {
    return this.attributes.has(OFFSCREEN);
  }
}

/** Observers that report only when the test lays rows out, as the browser does after layout. */
function observers() {
  const made: { callback: (entries: Entry[]) => void; observed: Set<unknown> }[] = [];
  const proximity: {
    root: Element;
    callback: (entries: readonly IntersectEntry[]) => void;
    observed: Set<unknown>;
  }[] = [];
  const observe = (callback: (entries: readonly Entry[]) => void) => {
    const observed = new Set<unknown>();
    made.push({ callback, observed });
    return {
      observe: (target: unknown) => void observed.add(target),
      unobserve: (target: unknown) => void observed.delete(target),
      disconnect: () => observed.clear(),
    };
  };
  const intersect: Intersect = (root, callback) => {
    const observed = new Set<unknown>();
    proximity.push({ root, callback, observed });
    return {
      observe: (target: unknown) => void observed.add(target),
      unobserve: (target: unknown) => void observed.delete(target),
      disconnect: () => observed.clear(),
    };
  };
  return {
    observe: observe as unknown as Parameters<typeof createRowSettler>[0],
    intersect,
    rows: () => made[0],
    list: () => made[1],
    viewport: () => proximity.at(-1),
    /** Lays out every observed row at `width`, as a frame does. */
    layout(width = 600) {
      const rows = made[0];
      if (!rows) return;
      rows.callback([...rows.observed].map((target) => ({ target: target as FakeRow, width })));
    },
    resize(width: number) {
      const list = made[1];
      list?.callback([...list.observed].map((target) => ({ target: target as FakeRow, width })));
    },
    reportProximity(entries: readonly IntersectEntry[]) {
      proximity.at(-1)?.callback(entries);
    },
  };
}

const element = (row: FakeRow) => row as unknown as Element;

describe("createRowSettler", () => {
  it("settles a finished row only after its first layout", () => {
    const frames = observers();
    const settler = createRowSettler(frames.observe);
    const row = new FakeRow(true);
    settler.row(element(row));
    expect(row.settled).toBe(false);
    frames.layout();
    expect(row.settled).toBe(true);
    expect(frames.rows()?.observed.has(row)).toBe(false);
  });

  it("settles the streaming row once a newer row finishes it, without another layout", () => {
    const frames = observers();
    const settler = createRowSettler(frames.observe);
    const streaming = new FakeRow(false);
    settler.row(element(streaming));
    frames.layout();
    settler.update();
    expect(streaming.settled).toBe(false);
    streaming.setAttribute(FINISHED);
    settler.update();
    expect(streaming.settled).toBe(true);
  });

  it("waits for a row in a hidden conversation to be laid out", () => {
    const frames = observers();
    const settler = createRowSettler(frames.observe);
    const row = new FakeRow(true);
    settler.row(element(row));
    frames.layout(0);
    expect(row.settled).toBe(false);
    frames.layout(600);
    expect(row.settled).toBe(true);
  });

  it("lays every row out again when the column width changes, but not when it hides", () => {
    const frames = observers();
    const settler = createRowSettler(frames.observe);
    settler.list({} as Element);
    const rows = [new FakeRow(true), new FakeRow(true)];
    for (const row of rows) settler.row(element(row));
    frames.resize(600);
    frames.layout();
    expect(rows.every((row) => row.settled)).toBe(true);
    frames.resize(0);
    expect(rows.every((row) => row.settled)).toBe(true);
    frames.resize(600);
    expect(rows.every((row) => row.settled)).toBe(true);
    frames.resize(420);
    expect(rows.some((row) => row.settled)).toBe(false);
    frames.layout(420);
    expect(rows.every((row) => row.settled)).toBe(true);
  });

  it("marks only rows outside an active scrollport as off-screen and preserves state while hidden", () => {
    const frames = observers();
    const settler = createRowSettler(frames.observe, frames.intersect);
    const far = new FakeRow(true);
    const near = new FakeRow(true);
    // Child refs attach before the parent viewport effect runs.
    const forgetFar = settler.row(element(far));
    settler.viewport({} as Element);
    const later = new FakeRow(true);
    settler.row(element(near));
    settler.row(element(later));
    expect(frames.viewport()?.observed.size).toBe(3);

    frames.reportProximity([
      { target: far, isIntersecting: false, active: true },
      { target: near, isIntersecting: true, active: true },
      { target: later, isIntersecting: false, active: true },
    ]);
    expect(far.offscreen).toBe(true);
    expect(near.offscreen).toBe(false);
    expect(later.offscreen).toBe(true);

    // Hiding the conversation tab reports zero-sized rootBounds (`active: false`): visible rows
    // stay uncontained so showing the tab again never swaps containment on its first frame.
    frames.reportProximity([{ target: near, isIntersecting: false, active: false }]);
    expect(near.offscreen).toBe(false);

    // Scrolling brings `later` near the viewport, while a detached row is ignored.
    far.isConnected = false;
    frames.reportProximity([
      { target: far, isIntersecting: true, active: true },
      { target: later, isIntersecting: true, active: true },
    ]);
    expect(far.offscreen).toBe(true);
    expect(later.offscreen).toBe(false);

    forgetFar?.();
    expect(frames.viewport()?.observed.has(far)).toBe(false);
    settler.viewport(null);
    expect(near.offscreen).toBe(false);
  });

  it("forgets rows that unmount, and skips rows that left before their layout", () => {
    const frames = observers();
    const settler = createRowSettler(frames.observe, frames.intersect);
    settler.viewport({} as Element);
    const gone = new FakeRow(true);
    const forget = settler.row(element(gone));
    forget?.();
    expect(frames.rows()?.observed.has(gone)).toBe(false);
    expect(frames.viewport()?.observed.has(gone)).toBe(false);
    const detached = new FakeRow(true);
    settler.row(element(detached));
    detached.isConnected = false;
    frames.layout();
    expect(detached.settled).toBe(false);
    expect(settler.row(null)).toBeUndefined();
    settler.list(null);
    settler.disconnect();
    expect(frames.rows()?.observed.size).toBe(0);
    expect(frames.list()?.observed.size).toBe(0);
    expect(frames.viewport()?.observed.size).toBe(0);
  });
});

describe("finishedRow", () => {
  const block = { type: "message", text: "", key: "1" } as const;
  it("never skips the newest conversation row or current state", () => {
    const reply: TimelineItem = { kind: "reply", id: "r", index: 1, at: undefined, block };
    expect(finishedRow(reply, false)).toBe(true);
    expect(finishedRow(reply, true)).toBe(false);
    expect(finishedRow({ kind: "note", id: "n", index: 1, block }, false)).toBe(true);
    const prompt = { kind: "prompt", id: "p", block, at: undefined } as TimelineItem;
    expect(finishedRow(prompt, false)).toBe(true);
    expect(finishedRow({ ...prompt, pending: true } as TimelineItem, false)).toBe(false);
    const steps = { kind: "steps", id: "s", steps: [], timing: undefined, live: true };
    expect(finishedRow(steps as TimelineItem, false)).toBe(false);
    expect(finishedRow({ ...steps, live: false } as TimelineItem, false)).toBe(true);
    expect(finishedRow({ kind: "revision", id: "revision:1" }, false)).toBe(false);
    expect(finishedRow({ kind: "saved", id: "m", message: {} } as TimelineItem, false)).toBe(true);
  });
});

it("reads each row's laid-out inline size from the browser's observer", () => {
  let report: ((entries: unknown[]) => void) | undefined;
  class Observer {
    constructor(callback: (entries: unknown[]) => void) {
      report = callback;
    }
  }
  vi.stubGlobal("ResizeObserver", Observer);
  try {
    const seen: { width: number }[] = [];
    resizeObserve((entries) => seen.push(...entries));
    const target = {};
    report?.([
      { target, borderBoxSize: [{ inlineSize: 320 }], contentRect: { width: 300 } },
      { target, borderBoxSize: [], contentRect: { width: 300 } },
    ]);
    expect(seen.map((entry) => entry.width)).toEqual([320, 300]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("reads scrollport proximity and active rootBounds from IntersectionObserver", () => {
  let report: ((entries: unknown[]) => void) | undefined;
  let options: IntersectionObserverInit | undefined;
  class Observer {
    constructor(callback: (entries: unknown[]) => void, init?: IntersectionObserverInit) {
      report = callback;
      options = init;
    }
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  }
  vi.stubGlobal("IntersectionObserver", Observer);
  try {
    const root = {} as Element;
    const seen: IntersectEntry[] = [];
    intersectionObserve(root, (entries) => seen.push(...entries));
    expect(options).toEqual({ root, rootMargin: OFFSCREEN_MARGIN });
    const target = {} as FakeRow;
    report?.([
      { target, isIntersecting: false, rootBounds: { width: 640, height: 480 } },
      { target, isIntersecting: false, rootBounds: { width: 0, height: 0 } },
      { target, isIntersecting: true, rootBounds: null },
    ]);
    expect(seen).toEqual([
      { target, isIntersecting: false, active: true },
      { target, isIntersecting: false, active: false },
      { target, isIntersecting: true, active: false },
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});
