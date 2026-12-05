import { describe, expect, it } from "vitest";
import {
  computeGeometry,
  DEFAULT_GEOMETRY_OPTIONS,
  dropEdgeAt,
  dropPreviewRect,
  fitSizes,
  nodeMinSize,
  resizeSizes,
  sashAriaValues,
  sashAttributes,
  sashKeyResize,
  sizesToShares,
} from "./mission-control-geometry.js";
import { presetLayout, toggleMaximize } from "./mission-control-layout.js";

describe("fitSizes", () => {
  it("follows shares when minimums fit and always sums to the total", () => {
    expect(fitSizes([0.5, 0.5], 101, [0, 0])).toEqual([51, 50]);
    expect(fitSizes([0.9, 0.1], 1000, [100, 200])).toEqual([800, 200]);
    expect(fitSizes([0.98, 0.01, 0.01], 1000, [100, 200, 200])).toEqual([600, 200, 200]);
    expect(fitSizes([], 100, [])).toEqual([]);
  });

  it("scales minimums down when they cannot all fit", () => {
    expect(fitSizes([0.5, 0.5], 300, [300, 100])).toEqual([225, 75]);
    expect(fitSizes([0.5, 0.5], 10, [0, 0])).toEqual([5, 5]);
    expect(fitSizes([0.5, 0.5], 0, [0, 0])).toEqual([0, 0]);
    expect(fitSizes([1, 0], 50, [0, 0])).toEqual([50, 0]);
  });
});

describe("computeGeometry", () => {
  const layout = presetLayout("default");

  it("places every group and sash of the default layout without gaps", () => {
    const geometry = computeGeometry(layout, { width: 1600, height: 900 });
    expect(geometry.groups.map((group) => group.id)).toEqual([
      "group-1",
      "group-2",
      "group-3",
      "group-4",
      "group-5",
    ]);
    const heartbeat = geometry.groups[4];
    expect(heartbeat?.rect).toEqual({ x: 1248, y: 0, width: 352, height: 900 });
    expect(heartbeat?.header.height).toBe(32);
    expect(heartbeat?.body).toEqual({ x: 1248, y: 32, width: 352, height: 868 });
    const area = geometry.groups.reduce(
      (sum, group) => sum + group.rect.width * group.rect.height,
      0,
    );
    expect(area).toBe(1600 * 900);
    expect(geometry.sashes.map((sash) => [sash.id, sash.orientation])).toEqual([
      ["split-3:0", "vertical"],
      ["split-2:0", "horizontal"],
      ["split-4:0", "vertical"],
      ["split-1:0", "vertical"],
    ]);
    const outer = geometry.sashes[3];
    expect(outer).toMatchObject({ position: 1248, start: 0, length: 900, sizes: [1248, 352] });
    expect(outer?.label).toBe("Resize Trends and Heartbeat");
  });

  it("stacks every group on narrow widths and grows to fit minimum heights", () => {
    const options = { ...DEFAULT_GEOMETRY_OPTIONS, stacked: true };
    const geometry = computeGeometry(layout, { width: 400, height: 300 }, options);
    expect(geometry.groups.every((group) => group.rect.x === 0 && group.rect.width === 400)).toBe(
      true,
    );
    expect(geometry.sashes.every((sash) => sash.orientation === "horizontal")).toBe(true);
    expect(geometry.height).toBe(nodeMinSize(layout, layout.root, "y", options));
    expect(geometry.height).toBeGreaterThan(300);
    expect(nodeMinSize(layout, layout.root, "x", options)).toBe(280);
    expect(nodeMinSize(layout, layout.root, "x", DEFAULT_GEOMETRY_OPTIONS)).toBe(
      Math.max(280 + 220, 240 + 240) + 200,
    );
  });

  it("shows only the maximized group, filling the workbench", () => {
    const geometry = computeGeometry(toggleMaximize(layout, "group-4"), {
      width: 800,
      height: 600,
    });
    expect(geometry.groups).toEqual([
      {
        id: "group-4",
        rect: { x: 0, y: 0, width: 800, height: 600 },
        header: { x: 0, y: 0, width: 800, height: 32 },
        body: { x: 0, y: 32, width: 800, height: 568 },
      },
    ]);
    expect(geometry.sashes).toEqual([]);
    expect(computeGeometry(layout, { width: -5, height: 10 }).width).toBe(0);
  });
});

describe("resizing", () => {
  const sash = { orientation: "vertical" as const, index: 0, sizes: [300, 300], mins: [100, 200] };

  it("moves the sash within both neighbours' minimums", () => {
    expect(resizeSizes([300, 300], [100, 200], 0, 50)).toEqual([350, 250]);
    expect(resizeSizes([300, 300], [100, 200], 0, 500)).toEqual([400, 200]);
    expect(resizeSizes([300, 300], [100, 200], 0, -500)).toEqual([100, 500]);
    expect(resizeSizes([300, 300], [100, 200], 1, 50)).toEqual([300, 300]);
    expect(sizesToShares([300, 100])).toEqual([0.75, 0.25]);
    expect(sizesToShares([0, 0])).toEqual([0.5, 0.5]);
  });

  it("maps keys to steps, ends and an even split", () => {
    expect(sashKeyResize(sash, "ArrowRight", false)).toEqual([316, 284]);
    expect(sashKeyResize(sash, "ArrowLeft", true)).toEqual([236, 364]);
    expect(sashKeyResize(sash, "ArrowUp", false)).toBeNull();
    expect(sashKeyResize(sash, "Home", false)).toEqual([100, 500]);
    expect(sashKeyResize(sash, "End", false)).toEqual([400, 200]);
    expect(sashKeyResize({ ...sash, sizes: [100, 500] }, "Enter", false)).toEqual([300, 300]);
    expect(sashKeyResize({ ...sash, orientation: "horizontal" }, "ArrowDown", false)).toEqual([
      316, 284,
    ]);
    expect(sashKeyResize({ ...sash, orientation: "horizontal" }, "ArrowUp", false)).toEqual([
      284, 316,
    ]);
    expect(sashKeyResize(sash, "a", false)).toBeNull();
  });

  it("reports separator values as percentages of the pair", () => {
    expect(sashAriaValues(sash)).toEqual({ now: 50, min: 17, max: 67 });
    expect(sashAttributes({ ...sash, id: "split-1:0", label: "Resize A and B" })).toEqual({
      role: "separator",
      tabindex: "0",
      "aria-orientation": "vertical",
      "aria-label": "Resize A and B",
      "aria-valuenow": "50",
      "aria-valuemin": "17",
      "aria-valuemax": "67",
      title: "Resize A and B (Left/Right arrows; Enter or double-click to split evenly)",
      "data-sash": "split-1:0",
    });
    expect(
      sashAttributes({ ...sash, orientation: "horizontal", id: "s:0", label: "L" }).title,
    ).toContain("Up/Down");
    expect(sashAriaValues({ ...sash, sizes: [0, 0] })).toEqual({ now: 50, min: 0, max: 100 });
  });
});

describe("docking", () => {
  const rect = { x: 100, y: 100, width: 400, height: 200 };

  it("picks an edge in the outer quarter and the centre otherwise", () => {
    expect(dropEdgeAt(300, 200, rect)).toBe("center");
    expect(dropEdgeAt(120, 200, rect)).toBe("left");
    expect(dropEdgeAt(480, 200, rect)).toBe("right");
    expect(dropEdgeAt(300, 110, rect)).toBe("top");
    expect(dropEdgeAt(300, 290, rect)).toBe("bottom");
    expect(dropEdgeAt(0, 0, { ...rect, width: 0 })).toBe("center");
  });

  it("previews the half the docked panel would take", () => {
    expect(dropPreviewRect(rect, "left")).toEqual({ x: 100, y: 100, width: 200, height: 200 });
    expect(dropPreviewRect(rect, "right")).toEqual({ x: 300, y: 100, width: 200, height: 200 });
    expect(dropPreviewRect(rect, "top")).toEqual({ x: 100, y: 100, width: 400, height: 100 });
    expect(dropPreviewRect(rect, "bottom")).toEqual({ x: 100, y: 200, width: 400, height: 100 });
    expect(dropPreviewRect(rect, "center")).toEqual(rect);
  });
});
