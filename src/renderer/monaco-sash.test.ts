import { describe, expect, it, vi } from "vitest";
import type { SashGeometry } from "./mission-control-geometry.js";

interface FakeSashEvent {
  startX: number;
  currentX: number;
  startY: number;
  currentY: number;
}

const created: FakeSash[] = [];

class FakeElement {
  attributes = new Map<string, string>();
  listeners = new Map<string, (event: unknown) => void>();
  removed = false;
  writes: string[] = [];
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  setAttribute(name: string, value: string) {
    this.writes.push(name);
    this.attributes.set(name, value);
  }
  addEventListener(type: string, listener: (event: unknown) => void) {
    this.listeners.set(type, listener);
  }
  removeEventListener(type: string) {
    this.listeners.delete(type);
  }
  remove() {
    this.removed = true;
  }
}

class FakeSash {
  el = new FakeElement();
  layouts = 0;
  disposed = false;
  listeners: Record<string, ((event: unknown) => void) | undefined> = {};
  unsubscribed = 0;
  constructor(
    readonly container: unknown,
    readonly provider: Record<string, () => number>,
    readonly options: { orientation: 0 | 1 },
  ) {
    created.push(this);
  }
  private event(name: string) {
    return (listener: (event: unknown) => void) => {
      this.listeners[name] = listener;
      return { dispose: () => (this.unsubscribed += 1) };
    };
  }
  onDidStart = this.event("start");
  onDidChange = this.event("change");
  onDidEnd = this.event("end");
  onDidReset = this.event("reset");
  layout() {
    this.layouts += 1;
  }
  dispose() {
    this.disposed = true;
  }
}

vi.mock("monaco-editor/base/browser/ui/sash/sash.js", () => ({ Sash: FakeSash }));

const { createSash } = await import("./monaco-sash.js");

function geometry(overrides: Partial<SashGeometry> = {}): SashGeometry {
  return {
    id: "split-1:0",
    splitId: "split-1",
    index: 0,
    orientation: "vertical",
    position: 300,
    start: 10,
    length: 500,
    sizes: [300, 300],
    mins: [100, 100],
    label: "Resize Trends and Heartbeat",
    ...overrides,
  };
}

describe("createSash", () => {
  it("lays a vertical sash out from the geometry and reports drags along x", () => {
    const handlers = { drag: vi.fn(), end: vi.fn(), reset: vi.fn(), key: vi.fn() };
    const handle = createSash({} as HTMLElement, geometry(), handlers);
    const sash = created.at(-1) as FakeSash;
    expect(sash.options.orientation).toBe(0);
    expect(sash.provider.getVerticalSashLeft?.()).toBe(300);
    expect(sash.provider.getVerticalSashTop?.()).toBe(10);
    expect(sash.provider.getVerticalSashHeight?.()).toBe(500);
    expect(sash.el.attributes.get("role")).toBe("separator");
    expect(sash.el.attributes.get("aria-label")).toBe("Resize Trends and Heartbeat");

    const move: FakeSashEvent = { startX: 100, currentX: 140, startY: 5, currentY: 90 };
    sash.listeners.change?.(move);
    sash.listeners.end?.(undefined);
    sash.listeners.reset?.(undefined);
    sash.el.listeners.get("keydown")?.({ key: "Home" });
    expect(handlers.drag).toHaveBeenCalledWith(40);
    expect(handlers.end).toHaveBeenCalledOnce();
    expect(handlers.reset).toHaveBeenCalledOnce();
    expect(handlers.key).toHaveBeenCalledWith({ key: "Home" });

    sash.el.writes = [];
    handle.update(geometry());
    expect(sash.el.writes).toEqual([]);
    expect(sash.layouts).toBe(0);

    handle.update(geometry({ position: 320, sizes: [320, 280] }));
    expect(sash.el.writes).toEqual(["aria-valuenow"]);
    expect(sash.provider.getVerticalSashLeft?.()).toBe(320);
    expect(sash.el.attributes.get("aria-valuenow")).toBe("53");
    expect(sash.layouts).toBe(1);

    // The tab next to a stationary divider can change without a resize.
    handle.update(
      geometry({ position: 320, sizes: [320, 280], label: "Resize Events and Heartbeat" }),
    );
    expect(sash.el.attributes.get("aria-label")).toBe("Resize Events and Heartbeat");
    expect(sash.el.attributes.get("title")).toContain("Resize Events and Heartbeat");
    expect(sash.layouts).toBe(1);

    handle.dispose();
    expect(sash.disposed).toBe(true);
    expect(sash.el.removed).toBe(true);
    expect(sash.unsubscribed).toBe(3);
    expect(sash.el.listeners.has("keydown")).toBe(false);
  });

  it("lays a horizontal sash out from the geometry and reports drags along y", () => {
    const handlers = { drag: vi.fn(), end: vi.fn(), reset: vi.fn(), key: vi.fn() };
    createSash({} as HTMLElement, geometry({ orientation: "horizontal" }), handlers);
    const sash = created.at(-1) as FakeSash;
    expect(sash.options.orientation).toBe(1);
    expect(sash.provider.getHorizontalSashTop?.()).toBe(300);
    expect(sash.provider.getHorizontalSashLeft?.()).toBe(10);
    expect(sash.provider.getHorizontalSashWidth?.()).toBe(500);
    sash.listeners.change?.({ startX: 0, currentX: 50, startY: 20, currentY: 5 });
    expect(handlers.drag).toHaveBeenCalledWith(-15);
  });
});
