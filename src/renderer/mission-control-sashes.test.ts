import { afterEach, describe, expect, it, vi } from "vitest";
import type { SashGeometry } from "./mission-control-geometry.js";
import { type ResizeSplit, type SashFactory, WorkbenchSashes } from "./mission-control-sashes.js";
import type { SashHandlers } from "./monaco-sash.js";

function sash(id: string, overrides: Partial<SashGeometry> = {}): SashGeometry {
  return {
    id,
    splitId: id.split(":")[0] ?? id,
    index: 0,
    orientation: "vertical",
    position: 300,
    start: 0,
    length: 400,
    sizes: [300, 300],
    mins: [100, 100],
    label: "Resize A and B",
    ...overrides,
  };
}

function harness() {
  const resize = vi.fn<ResizeSplit>();
  const created: { id: string; handlers: SashHandlers; update: ReturnType<typeof vi.fn> }[] = [];
  const disposed: string[] = [];
  const factory: SashFactory = (_container, initial, handlers) => {
    const update = vi.fn();
    created.push({ id: initial.id, handlers, update });
    return { update, dispose: () => disposed.push(initial.id) };
  };
  const container = {} as HTMLElement;
  return { resize, created, disposed, factory, container, sashes: new WorkbenchSashes(resize) };
}

function key(name: string, shiftKey = false) {
  return { key: name, shiftKey, preventDefault: vi.fn() } as unknown as KeyboardEvent;
}

function frameClock() {
  const pending = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    pending.set(++id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (handle: number) => pending.delete(handle));
  return () => {
    const callbacks = [...pending.values()];
    pending.clear();
    for (const callback of callbacks) callback(0);
  };
}

describe("WorkbenchSashes", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("creates, updates, replaces and disposes sashes as the geometry changes", () => {
    const h = harness();
    h.sashes.sync(h.container, h.factory, [sash("split-1:0"), sash("split-2:0")]);
    expect(h.created.map((entry) => entry.id)).toEqual(["split-1:0", "split-2:0"]);

    const moved = sash("split-1:0", { position: 320 });
    h.sashes.sync(h.container, h.factory, [
      moved,
      sash("split-2:0", { orientation: "horizontal" }),
    ]);
    expect(h.created[0]?.update).toHaveBeenCalledWith(moved);
    expect(h.disposed).toEqual(["split-2:0"]);
    expect(h.created.map((entry) => entry.id)).toEqual(["split-1:0", "split-2:0", "split-2:0"]);

    h.sashes.sync(h.container, h.factory, [moved]);
    expect(h.disposed).toEqual(["split-2:0", "split-2:0"]);
    h.sashes.dispose();
    expect(h.disposed).toEqual(["split-2:0", "split-2:0", "split-1:0"]);
  });

  it("previews once per frame from the drag origin and commits the latest move on release", () => {
    const paint = frameClock();
    const h = harness();
    h.sashes.sync(h.container, h.factory, [sash("split-1:0")]);
    const handlers = h.created[0]?.handlers;
    handlers?.drag(5);
    handlers?.drag(20);
    expect(h.resize.mock.calls).toEqual([]);
    paint();
    h.sashes.sync(h.container, h.factory, [sash("split-1:0", { sizes: [320, 280] })]);
    handlers?.drag(50);
    paint();
    handlers?.drag(60);
    handlers?.end();
    paint();
    expect(h.resize.mock.calls).toEqual([
      ["split-1", [320, 280], "preview"],
      ["split-1", [350, 250], "preview"],
      ["split-1", [360, 240], "commit"],
    ]);

    // A second drag can finish before its first frame.
    h.sashes.sync(h.container, h.factory, [sash("split-1:0", { sizes: [360, 240] })]);
    handlers?.drag(10);
    handlers?.end();
    paint();
    expect(h.resize.mock.calls.slice(3)).toEqual([["split-1", [370, 230], "commit"]]);
  });

  it("skips redundant previews at a minimum and keeps the drag on its own divider", () => {
    const paint = frameClock();
    const h = harness();
    h.sashes.sync(h.container, h.factory, [sash("split-1:0"), sash("split-2:0")]);
    const active = h.created[0]?.handlers;
    const other = h.created[1]?.handlers;
    active?.drag(220);
    paint();
    active?.drag(280);
    other?.drag(10);
    other?.end();
    paint();
    active?.drag(180);
    paint();
    active?.end();
    expect(h.resize.mock.calls).toEqual([
      ["split-1", [500, 100], "preview"],
      ["split-1", [480, 120], "preview"],
      ["split-1", [480, 120], "commit"],
    ]);
  });

  it("drops pending frames on replacement and disposal and starts fresh on the new axis", () => {
    const paint = frameClock();
    const h = harness();
    h.sashes.sync(h.container, h.factory, [sash("split-1:0")]);
    h.created[0]?.handlers.drag(20);
    h.sashes.sync(h.container, h.factory, [
      sash("split-1:0", { orientation: "horizontal", sizes: [150, 250] }),
    ]);
    paint();
    const replacement = h.created[1]?.handlers;
    replacement?.drag(-90);
    paint();
    replacement?.end();
    replacement?.drag(40);
    h.sashes.dispose();
    paint();
    expect(h.resize.mock.calls).toEqual([
      ["split-1", [100, 300], "preview"],
      ["split-1", [100, 300], "commit"],
    ]);
  });

  it("splits evenly on reset and resizes by keyboard", () => {
    const h = harness();
    h.sashes.sync(h.container, h.factory, [sash("split-1:0", { sizes: [200, 400] })]);
    const handlers = h.created[0]?.handlers;
    handlers?.reset();
    expect(h.resize).toHaveBeenLastCalledWith("split-1", [300, 300], "commit");

    const right = key("ArrowRight");
    handlers?.key(right);
    expect(right.preventDefault).toHaveBeenCalled();
    expect(h.resize).toHaveBeenLastCalledWith("split-1", [216, 384], "commit");

    const other = key("a");
    handlers?.key(other);
    expect(other.preventDefault).not.toHaveBeenCalled();
    expect(h.resize).toHaveBeenCalledTimes(2);
  });
});
