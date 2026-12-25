import { describe, expect, it, vi } from "vitest";
import type { TimelineItem } from "./chat-timeline.js";
import { finishedRow } from "./chat-transcript.js";
import { createRowSettler, FINISHED, resizeObserve, SETTLED } from "./settled-rows.js";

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
}

/** Observers that report only when the test lays rows out, as the browser does after layout. */
function observers() {
  const made: { callback: (entries: Entry[]) => void; observed: Set<unknown> }[] = [];
  const observe = (callback: (entries: readonly Entry[]) => void) => {
    const observed = new Set<unknown>();
    made.push({ callback, observed });
    return {
      observe: (target: unknown) => void observed.add(target),
      unobserve: (target: unknown) => void observed.delete(target),
      disconnect: () => observed.clear(),
    };
  };
  return {
    observe: observe as unknown as Parameters<typeof createRowSettler>[0],
    rows: () => made[0],
    list: () => made[1],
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

  it("forgets rows that unmount, and skips rows that left before their layout", () => {
    const frames = observers();
    const settler = createRowSettler(frames.observe);
    const gone = new FakeRow(true);
    const forget = settler.row(element(gone));
    forget?.();
    expect(frames.rows()?.observed.has(gone)).toBe(false);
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
