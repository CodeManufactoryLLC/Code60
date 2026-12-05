import { describe, expect, it, vi } from "vitest";
import type { SashGeometry } from "./mission-control-geometry.js";
import { type SashFactory, WorkbenchSashes } from "./mission-control-sashes.js";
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
  const resize = vi.fn<(splitId: string, sizes: number[]) => void>();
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

describe("WorkbenchSashes", () => {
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

  it("resizes a drag from the sizes captured when it began", () => {
    const h = harness();
    h.sashes.sync(h.container, h.factory, [sash("split-1:0")]);
    const handlers = h.created[0]?.handlers;
    handlers?.drag(20);
    // The layout re-renders mid-drag; later deltas still count from the starting sizes.
    h.sashes.sync(h.container, h.factory, [sash("split-1:0", { sizes: [320, 280] })]);
    handlers?.drag(50);
    expect(h.resize.mock.calls).toEqual([
      ["split-1", [320, 280]],
      ["split-1", [350, 250]],
    ]);
    handlers?.end();
    handlers?.drag(10);
    expect(h.resize).toHaveBeenLastCalledWith("split-1", [330, 270]);
  });

  it("splits evenly on reset and resizes by keyboard", () => {
    const h = harness();
    h.sashes.sync(h.container, h.factory, [sash("split-1:0", { sizes: [200, 400] })]);
    const handlers = h.created[0]?.handlers;
    handlers?.reset();
    expect(h.resize).toHaveBeenLastCalledWith("split-1", [300, 300]);

    const right = key("ArrowRight");
    handlers?.key(right);
    expect(right.preventDefault).toHaveBeenCalled();
    expect(h.resize).toHaveBeenLastCalledWith("split-1", [216, 384]);

    const other = key("a");
    handlers?.key(other);
    expect(other.preventDefault).not.toHaveBeenCalled();
    expect(h.resize).toHaveBeenCalledTimes(2);
  });
});
