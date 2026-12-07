import {
  type DockEdge,
  type LayoutNode,
  listGroups,
  PANEL_KIND_INFO,
  panelTitle,
  type SplitNode,
  type SplitOrientation,
  type WorkbenchLayout,
} from "./mission-control-layout.js";

/**
 * Pixel geometry for the Mission Control workbench, computed from the layout tree the way VS
 * Code's grid does: every group and sash gets an absolute rectangle, so panels can stay mounted
 * in one flat list and never remount when they move between groups.
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GeometryOptions {
  /** Height of a group's tab strip. */
  tabHeight: number;
  /** Stack every split vertically (narrow windows). */
  stacked: boolean;
}

export interface GroupGeometry {
  id: string;
  rect: Rect;
  header: Rect;
  body: Rect;
}

export interface SashGeometry {
  id: string;
  splitId: string;
  /** The sash sits between child `index` and child `index + 1`. */
  index: number;
  /** A vertical sash resizes side-by-side children; a horizontal one resizes stacked children. */
  orientation: "vertical" | "horizontal";
  /** Centre of the sash on the resize axis. */
  position: number;
  /** Start and length of the sash along the other axis. */
  start: number;
  length: number;
  /** Child sizes along the resize axis, and their minimums. */
  sizes: number[];
  mins: number[];
  label: string;
}

export interface WorkbenchGeometry {
  width: number;
  height: number;
  groups: GroupGeometry[];
  sashes: SashGeometry[];
}

export const DEFAULT_GEOMETRY_OPTIONS: GeometryOptions = { tabHeight: 32, stacked: false };

/** Narrow workbenches stack every group so nothing needs horizontal scrolling. */
export const STACKED_BREAKPOINT_PX = 640;

function effectiveOrientation(node: SplitNode, options: GeometryOptions): SplitOrientation {
  return options.stacked ? "column" : node.orientation;
}

export function nodeMinSize(
  layout: WorkbenchLayout,
  node: LayoutNode,
  axis: "x" | "y",
  options: GeometryOptions,
): number {
  if (node.type === "group") {
    const kinds = node.panels.map((id) => layout.panels[id]?.kind).filter((kind) => !!kind);
    const mins = kinds.map((kind) =>
      axis === "x" ? PANEL_KIND_INFO[kind].minWidth : PANEL_KIND_INFO[kind].minHeight,
    );
    const content = Math.max(0, ...mins);
    return axis === "y" ? options.tabHeight + content : content;
  }
  const childMins = node.children.map((child) => nodeMinSize(layout, child, axis, options));
  const along = (effectiveOrientation(node, options) === "row") === (axis === "x");
  return along ? childMins.reduce((sum, value) => sum + value, 0) : Math.max(0, ...childMins);
}

/** Integer sizes that follow the shares, respect minimums where they fit, and sum to `total`. */
export function fitSizes(
  shares: readonly number[],
  total: number,
  mins: readonly number[],
): number[] {
  const count = shares.length;
  if (count === 0) return [];
  const space = Math.max(0, total);
  const minTotal = mins.reduce((sum, value) => sum + value, 0);
  let sizes: number[];
  if (minTotal >= space) {
    sizes =
      minTotal > 0 ? mins.map((min) => (min * space) / minTotal) : shares.map(() => space / count);
  } else {
    const fixed = new Array<boolean>(count).fill(false);
    sizes = shares.map((share) => share * space);
    for (let pass = 0; pass < count; pass += 1) {
      let changed = false;
      for (let index = 0; index < count; index += 1) {
        if (!fixed[index] && (sizes[index] ?? 0) < (mins[index] ?? 0)) {
          fixed[index] = true;
          changed = true;
        }
      }
      const fixedSpace = mins.reduce((sum, min, index) => sum + (fixed[index] ? min : 0), 0);
      const freeShares = shares.reduce((sum, share, index) => sum + (fixed[index] ? 0 : share), 0);
      const freeCount = fixed.filter((value) => !value).length;
      sizes = shares.map((share, index) => {
        if (fixed[index]) return mins[index] ?? 0;
        const portion = freeShares > 0 ? share / freeShares : 1 / Math.max(1, freeCount);
        return portion * (space - fixedSpace);
      });
      if (!changed) break;
    }
  }
  const floors = sizes.map((size) => Math.floor(size));
  let remainder = Math.round(space) - floors.reduce((sum, value) => sum + value, 0);
  const order = sizes
    .map((size, index) => ({ index, fraction: size - Math.floor(size) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (const { index } of order) {
    if (remainder <= 0) break;
    floors[index] = (floors[index] ?? 0) + 1;
    remainder -= 1;
  }
  return floors;
}

function firstTitle(layout: WorkbenchLayout, node: LayoutNode): string {
  const group = listGroups(node)[0];
  return group ? panelTitle(layout, group.active) : "panel";
}

function placeNode(
  layout: WorkbenchLayout,
  node: LayoutNode,
  rect: Rect,
  options: GeometryOptions,
  out: WorkbenchGeometry,
): void {
  if (node.type === "group") {
    const tab = Math.min(options.tabHeight, rect.height);
    out.groups.push({
      id: node.id,
      rect,
      header: { x: rect.x, y: rect.y, width: rect.width, height: tab },
      body: { x: rect.x, y: rect.y + tab, width: rect.width, height: rect.height - tab },
    });
    return;
  }
  const orientation = effectiveOrientation(node, options);
  const axis = orientation === "row" ? "x" : "y";
  const total = orientation === "row" ? rect.width : rect.height;
  const mins = node.children.map((child) => nodeMinSize(layout, child, axis, options));
  const sizes = fitSizes(node.proportions, total, mins);
  let offset = orientation === "row" ? rect.x : rect.y;
  node.children.forEach((child, index) => {
    const size = sizes[index] ?? 0;
    const childRect =
      orientation === "row"
        ? { x: offset, y: rect.y, width: size, height: rect.height }
        : { x: rect.x, y: offset, width: rect.width, height: size };
    placeNode(layout, child, childRect, options, out);
    offset += size;
    const next = node.children[index + 1];
    if (next) {
      out.sashes.push({
        id: `${node.id}:${index}`,
        splitId: node.id,
        index,
        orientation: orientation === "row" ? "vertical" : "horizontal",
        position: offset,
        start: orientation === "row" ? rect.y : rect.x,
        length: orientation === "row" ? rect.height : rect.width,
        sizes,
        mins,
        label: `Resize ${firstTitle(layout, child)} and ${firstTitle(layout, next)}`,
      });
    }
  });
}

export function computeGeometry(
  layout: WorkbenchLayout,
  size: { width: number; height: number },
  options: GeometryOptions = DEFAULT_GEOMETRY_OPTIONS,
): WorkbenchGeometry {
  const width = Math.max(0, Math.round(size.width));
  const minHeight = options.stacked ? nodeMinSize(layout, layout.root, "y", options) : 0;
  const height = Math.max(Math.round(size.height), minHeight);
  const out: WorkbenchGeometry = { width, height, groups: [], sashes: [] };
  const maximized = layout.maximizedGroup
    ? listGroups(layout.root).find((group) => group.id === layout.maximizedGroup)
    : undefined;
  const full = { x: 0, y: 0, width, height: Math.round(size.height) };
  if (maximized) placeNode(layout, maximized, full, options, out);
  else placeNode(layout, layout.root, { x: 0, y: 0, width, height }, options, out);
  return out;
}

// ---------------------------------------------------------------------------
// Resizing

/** Move the sash after child `index` by `delta` pixels, keeping both neighbours at their minimum. */
export function resizeSizes(
  sizes: readonly number[],
  mins: readonly number[],
  index: number,
  delta: number,
): number[] {
  const before = sizes[index];
  const after = sizes[index + 1];
  if (before === undefined || after === undefined) return [...sizes];
  const lower = -Math.max(0, before - (mins[index] ?? 0));
  const upper = Math.max(0, after - (mins[index + 1] ?? 0));
  const applied = Math.min(upper, Math.max(lower, delta));
  const next = [...sizes];
  next[index] = before + applied;
  next[index + 1] = after - applied;
  return next;
}

export function sizesToShares(sizes: readonly number[]): number[] {
  const total = sizes.reduce((sum, size) => sum + size, 0);
  return total > 0 ? sizes.map((size) => size / total) : sizes.map(() => 1 / sizes.length);
}

const SASH_KEY_STEP_PX = 16;
const SASH_KEY_LARGE_STEP_PX = 64;

/**
 * New child sizes for a key pressed on a focused sash (the ARIA window-splitter pattern), or
 * null when the key does nothing. Enter splits the two neighbours evenly.
 */
export function sashKeyResize(
  sash: Pick<SashGeometry, "orientation" | "index" | "sizes" | "mins">,
  key: string,
  shiftKey: boolean,
): number[] | null {
  const step = shiftKey ? SASH_KEY_LARGE_STEP_PX : SASH_KEY_STEP_PX;
  const decrease = sash.orientation === "vertical" ? "ArrowLeft" : "ArrowUp";
  const increase = sash.orientation === "vertical" ? "ArrowRight" : "ArrowDown";
  const before = sash.sizes[sash.index] ?? 0;
  const after = sash.sizes[sash.index + 1] ?? 0;
  let delta: number;
  if (key === decrease) delta = -step;
  else if (key === increase) delta = step;
  else if (key === "Home") delta = -before;
  else if (key === "End") delta = after;
  else if (key === "Enter") delta = Math.round((after - before) / 2);
  else return null;
  return resizeSizes(sash.sizes, sash.mins, sash.index, delta);
}

/** Separator values as percentages of the two neighbours' combined size. */
export function sashAriaValues(sash: Pick<SashGeometry, "index" | "sizes" | "mins">): {
  now: number;
  min: number;
  max: number;
} {
  const before = sash.sizes[sash.index] ?? 0;
  const after = sash.sizes[sash.index + 1] ?? 0;
  const pair = before + after;
  if (pair <= 0) return { now: 50, min: 0, max: 100 };
  const percent = (value: number) => Math.round((100 * value) / pair);
  return {
    now: percent(before),
    min: percent(Math.min(pair, sash.mins[sash.index] ?? 0)),
    max: percent(Math.max(0, pair - (sash.mins[sash.index + 1] ?? 0))),
  };
}

/** ARIA window-splitter attributes for a sash element, which Monaco leaves pointer-only. */
export function sashAttributes(
  sash: Pick<SashGeometry, "id" | "orientation" | "index" | "sizes" | "mins" | "label">,
): Record<string, string> {
  const values = sashAriaValues(sash);
  const keys = sash.orientation === "vertical" ? "Left/Right" : "Up/Down";
  return {
    role: "separator",
    tabindex: "0",
    "aria-orientation": sash.orientation,
    "aria-label": sash.label,
    "aria-valuenow": String(values.now),
    "aria-valuemin": String(values.min),
    "aria-valuemax": String(values.max),
    title: `${sash.label} (${keys} arrows; Enter or double-click to split evenly)`,
    "data-sash": sash.id,
  };
}

// ---------------------------------------------------------------------------
// Docking

/** Which part of a group a dragged tab is over: an outer quarter docks to that edge. */
export function dropEdgeAt(x: number, y: number, rect: Rect): DockEdge {
  if (rect.width <= 0 || rect.height <= 0) return "center";
  const fx = (x - rect.x) / rect.width;
  const fy = (y - rect.y) / rect.height;
  const distances: [DockEdge, number][] = [
    ["left", fx],
    ["right", 1 - fx],
    ["top", fy],
    ["bottom", 1 - fy],
  ];
  const [edge, distance] = distances.reduce((best, entry) => (entry[1] < best[1] ? entry : best));
  return distance < 0.25 ? edge : "center";
}

/** The area the dropped panel would take, for the drop preview. */
export function dropPreviewRect(rect: Rect, edge: DockEdge): Rect {
  const halfWidth = Math.round(rect.width / 2);
  const halfHeight = Math.round(rect.height / 2);
  switch (edge) {
    case "left":
      return { ...rect, width: halfWidth };
    case "right":
      return { ...rect, x: rect.x + rect.width - halfWidth, width: halfWidth };
    case "top":
      return { ...rect, height: halfHeight };
    case "bottom":
      return { ...rect, y: rect.y + rect.height - halfHeight, height: halfHeight };
    default:
      return rect;
  }
}
