import { describe, expect, it } from "vitest";
import {
  activateGroup,
  activatePanel,
  addPanel,
  closeGroup,
  closePanel,
  dockPanel,
  findGroup,
  type GroupNode,
  groupLabel,
  groupOfPanel,
  LAYOUT_PRESETS,
  LAYOUT_STORAGE_KEY,
  type LayoutNode,
  type LayoutStorage,
  listGroups,
  loadLayout,
  movePanel,
  normalizeLayout,
  normalizeShares,
  PANEL_KINDS,
  panelTitle,
  parseLayout,
  presetLayout,
  reorderPanel,
  saveLayout,
  setProportions,
  splitGroup,
  toggleMaximize,
  updatePanelConfig,
  type WorkbenchLayout,
  windowsInUse,
} from "./mission-control-layout.js";

function groupPanels(layout: WorkbenchLayout): string[][] {
  return listGroups(layout.root).map((group) => group.panels);
}

function sumsToOne(node: LayoutNode): boolean {
  if (node.type === "group") return true;
  const total = node.proportions.reduce((sum, share) => sum + share, 0);
  return (
    Math.abs(total - 1) < 1e-9 &&
    node.children.length >= 2 &&
    node.proportions.length === node.children.length &&
    node.children.every(
      (child) =>
        (child.type === "group" || child.orientation !== node.orientation) && sumsToOne(child),
    )
  );
}

function memoryStorage(initial: Record<string, string> = {}): LayoutStorage & {
  data: Record<string, string>;
} {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

describe("presets", () => {
  it("builds every preset as a valid normalized tree", () => {
    for (const preset of LAYOUT_PRESETS) {
      const layout = presetLayout(preset);
      expect(sumsToOne(layout.root)).toBe(true);
      expect(normalizeLayout(layout)).toEqual(layout);
      expect(findGroup(layout, layout.activeGroup)).not.toBeNull();
    }
  });

  it("keeps today's arrangement as the default and seeds the Trends config", () => {
    const layout = presetLayout("default", { curve: "monotone", smoothing: "ema" });
    expect(groupPanels(layout)).toEqual([
      ["trends-1"],
      ["events-1"],
      ["terminal-1"],
      ["heartbeat-1"],
    ]);
    expect(layout.panels["trends-1"]?.config).toEqual({ curve: "monotone", smoothing: "ema" });
    expect(presetLayout("default").panels["trends-1"]).toEqual({ id: "trends-1", kind: "trends" });
  });

  it("offers monitoring and terminal-focused arrangements", () => {
    expect(groupPanels(presetLayout("monitoring"))).toEqual([
      ["trends-1"],
      ["events-1", "event-log-1"],
      ["heartbeat-1"],
    ]);
    expect(groupPanels(presetLayout("terminal"))).toEqual([
      ["terminal-1"],
      ["trends-1"],
      ["event-log-1"],
    ]);
  });
});

describe("queries", () => {
  it("names tabs, numbering repeated kinds and showing pinned windows", () => {
    let layout = presetLayout("default");
    expect(panelTitle(layout, "trends-1")).toBe("Trends");
    layout = addPanel(layout, "trends", { groupId: "group-1", config: { window: "1h" } });
    expect(panelTitle(layout, "trends-1")).toBe("Trends 1");
    expect(panelTitle(layout, "trends-2")).toBe("Trends 2, 1h");
    expect(panelTitle(layout, "missing")).toBe("Panel");
    expect(groupLabel(layout, "group-2")).toBe("Group 2 (Events)");
    expect(groupLabel(layout, "missing")).toBe("Group");
  });

  it("lists each window that window-aware panels need once, in window order", () => {
    let layout = presetLayout("terminal");
    expect(windowsInUse(layout, "15m")).toEqual(["15m"]);
    layout = updatePanelConfig(layout, "trends-1", { window: "24h" });
    layout = addPanel(layout, "snapshot-json", { config: { window: "1m" } });
    expect(windowsInUse(layout, "15m")).toEqual(["1m", "15m", "24h"]);
    const onlyTerminal = closeGroup(closeGroup(layout, "group-2"), "group-3");
    expect(windowsInUse(onlyTerminal, "15m")).toEqual(["1m"]);
    expect(windowsInUse(closePanel(onlyTerminal, "snapshot-json-1"), "15m")).toEqual([]);
  });
});

describe("operations", () => {
  it("adds panels after the active tab, focusing an open singleton instead of duplicating it", () => {
    let layout = presetLayout("monitoring");
    layout = activateGroup(layout, "group-2");
    layout = addPanel(layout, "trends");
    expect(findGroup(layout, "group-2")?.panels).toEqual(["events-1", "trends-2", "event-log-1"]);
    expect(layout.activeGroup).toBe("group-2");
    const focused = addPanel(layout, "heartbeat");
    expect(Object.keys(focused.panels)).toHaveLength(Object.keys(layout.panels).length);
    expect(focused.activeGroup).toBe("group-3");
    expect(addPanel(layout, "terminal", { groupId: "missing" }).activeGroup).toBe("group-2");
    expect(activateGroup(layout, "missing")).toBe(layout);
  });

  it("opens every panel kind into an emptied workbench", () => {
    let layout = presetLayout("terminal");
    for (const id of Object.keys(layout.panels)) layout = closePanel(layout, id);
    expect(layout.root).toMatchObject({ type: "group", panels: [] });
    for (const kind of PANEL_KINDS) layout = addPanel(layout, kind);
    expect(groupPanels(layout)).toEqual([
      ["trends-1", "events-1", "terminal-1", "heartbeat-1", "snapshot-json-1", "event-log-1"],
    ]);
  });

  it("closes panels, picking the next tab and collapsing emptied groups", () => {
    let layout = presetLayout("monitoring");
    layout = activatePanel(layout, "events-1");
    layout = closePanel(layout, "events-1");
    expect(findGroup(layout, "group-2")).toMatchObject({
      panels: ["event-log-1"],
      active: "event-log-1",
    });
    layout = closePanel(layout, "event-log-1");
    expect(findGroup(layout, "group-2")).toBeNull();
    expect(sumsToOne(layout.root)).toBe(true);
    expect(closePanel(layout, "missing")).toBe(layout);
    expect(closeGroup(layout, "missing")).toBe(layout);
    expect(activatePanel(layout, "missing")).toBe(layout);
  });

  it("clears maximize when the maximized group closes", () => {
    let layout = toggleMaximize(presetLayout("default"), "group-2");
    expect(layout.maximizedGroup).toBe("group-2");
    expect(toggleMaximize(layout, "group-2").maximizedGroup).toBeNull();
    expect(toggleMaximize(layout, "missing")).toBe(layout);
    layout = closeGroup(layout, "group-2");
    expect(layout.maximizedGroup).toBeNull();
  });

  it("moves tabs between groups and within a group", () => {
    let layout = presetLayout("monitoring");
    layout = movePanel(layout, "heartbeat-1", "group-2", 1);
    expect(findGroup(layout, "group-2")).toMatchObject({
      panels: ["events-1", "heartbeat-1", "event-log-1"],
      active: "heartbeat-1",
    });
    expect(findGroup(layout, "group-3")).toBeNull();
    layout = movePanel(layout, "events-1", "group-2", 3);
    expect(findGroup(layout, "group-2")?.panels).toEqual([
      "heartbeat-1",
      "event-log-1",
      "events-1",
    ]);
    layout = movePanel(layout, "events-1", "group-2", 0);
    expect(findGroup(layout, "group-2")?.panels).toEqual([
      "events-1",
      "heartbeat-1",
      "event-log-1",
    ]);
    expect(movePanel(layout, "missing", "group-2")).toBe(layout);
    layout = reorderPanel(layout, "events-1", 1);
    expect(findGroup(layout, "group-2")?.panels).toEqual([
      "heartbeat-1",
      "events-1",
      "event-log-1",
    ]);
    expect(reorderPanel(layout, "heartbeat-1", -1)).toBe(layout);
    expect(reorderPanel(layout, "missing", 1)).toBe(layout);
  });

  it("docks a tab against each edge, reusing a matching split and wrapping otherwise", () => {
    const base = addPanel(presetLayout("terminal"), "heartbeat", { groupId: "group-3" });
    const right = dockPanel(base, "heartbeat-1", "group-1", "right");
    // group-1 sits in a row: the new group joins that row beside it.
    expect(right.root).toMatchObject({ type: "split", orientation: "row" });
    expect(groupPanels(right)).toEqual([
      ["terminal-1"],
      ["heartbeat-1"],
      ["trends-1"],
      ["event-log-1"],
    ]);
    expect(right.activeGroup).toBe("group-4");

    const below = dockPanel(base, "heartbeat-1", "group-1", "bottom");
    const first = (below.root as { children: LayoutNode[] }).children[0];
    expect(first).toMatchObject({ type: "split", orientation: "column" });
    expect(groupPanels(below)[0]).toEqual(["terminal-1"]);
    expect(groupPanels(below)[1]).toEqual(["heartbeat-1"]);

    const top = dockPanel(base, "event-log-1", "group-2", "top");
    expect(groupPanels(top)).toEqual([
      ["terminal-1"],
      ["event-log-1"],
      ["trends-1"],
      ["heartbeat-1"],
    ]);
    const left = dockPanel(base, "trends-1", "group-1", "left");
    expect(groupPanels(left)[0]).toEqual(["trends-1"]);
    expect(sumsToOne(left.root)).toBe(true);
    expect(dockPanel(base, "trends-1", "group-1", "center").activeGroup).toBe("group-1");
    expect(dockPanel(base, "terminal-1", "group-1", "left")).toBe(base);
    expect(dockPanel(base, "missing", "group-1", "left")).toBe(base);
  });

  it("docks into a lone root group", () => {
    let layout = addPanel(presetLayout("terminal"), "heartbeat", { groupId: "group-3" });
    layout = movePanel(layout, "trends-1", "group-1");
    layout = movePanel(layout, "event-log-1", "group-1");
    layout = movePanel(layout, "heartbeat-1", "group-1");
    expect(layout.root.type).toBe("group");
    layout = dockPanel(layout, "trends-1", "group-1", "right");
    expect(layout.root).toMatchObject({
      type: "split",
      orientation: "row",
      proportions: [0.5, 0.5],
    });
  });

  it("splits like VS Code: moves the active tab, duplicates a lone panel, keeps singletons", () => {
    let layout = presetLayout("monitoring");
    layout = splitGroup(layout, "group-2", "right");
    expect(groupPanels(layout)).toContainEqual(["events-1"]);
    expect(groupPanels(layout)).toContainEqual(["event-log-1"]);
    layout = updatePanelConfig(layout, "trends-1", { window: "5m" });
    layout = splitGroup(layout, "group-1", "bottom");
    const trends = Object.values(layout.panels).filter((panel) => panel.kind === "trends");
    expect(trends.map((panel) => panel.config?.window)).toEqual(["5m", "5m"]);
    expect(groupOfPanel(layout, "trends-2")?.id).not.toBe("group-1");
    expect(splitGroup(layout, "group-3", "right")).toBe(layout);
    expect(splitGroup(layout, "missing", "right")).toBe(layout);
  });

  it("stores proportions and per-panel config", () => {
    let layout = setProportions(presetLayout("default"), "split-1", [3, 1]);
    expect((layout.root as { proportions: number[] }).proportions).toEqual([0.75, 0.25]);
    layout = updatePanelConfig(layout, "trends-1", { window: "1h" });
    layout = updatePanelConfig(layout, "trends-1", { curve: "monotone" });
    expect(layout.panels["trends-1"]?.config).toEqual({ window: "1h", curve: "monotone" });
    expect(updatePanelConfig(layout, "missing", {})).toBe(layout);
  });
});

describe("normalizeLayout", () => {
  it("repairs shares, duplicates, orphans, extra singletons and stale references", () => {
    const g = (id: string, panels: string[], active = ""): GroupNode => ({
      type: "group",
      id,
      panels,
      active,
    });
    const layout = normalizeLayout({
      version: 1,
      root: {
        type: "split",
        id: "split-1",
        orientation: "row",
        proportions: [0, Number.NaN, 2],
        children: [
          g("group-1", ["terminal-1", "ghost"]),
          {
            type: "split",
            id: "split-2",
            orientation: "row",
            proportions: [1, 1],
            children: [
              g("group-2", ["terminal-2", "trends-1"], "trends-1"),
              g("group-3", ["trends-1"]),
            ],
          },
          {
            type: "split",
            id: "split-3",
            orientation: "column",
            proportions: [],
            children: [g("group-4", [])],
          },
        ],
      },
      panels: {
        "terminal-1": { id: "terminal-1", kind: "terminal" },
        "terminal-2": { id: "terminal-2", kind: "terminal" },
        "trends-1": { id: "trends-1", kind: "trends" },
        "orphan-1": { id: "orphan-1", kind: "events" },
      },
      activeGroup: "missing",
      maximizedGroup: "missing",
    });
    expect(groupPanels(layout)).toEqual([["terminal-1"], ["trends-1"]]);
    expect(Object.keys(layout.panels)).toEqual(["terminal-1", "trends-1"]);
    expect(layout.activeGroup).toBe("group-1");
    expect(layout.maximizedGroup).toBeNull();
    expect(sumsToOne(layout.root)).toBe(true);
    expect(normalizeShares([1], 2)).toEqual([0.5, 0.5]);
    expect(normalizeShares([0, 0], 2)).toEqual([0.5, 0.5]);
  });
});

describe("parseLayout and storage", () => {
  it("round-trips a layout through storage", () => {
    const storage = memoryStorage();
    const layout = updatePanelConfig(presetLayout("monitoring"), "trends-1", {
      window: "1h",
      metrics: ["cpu-utilization"],
      curve: "monotone",
      smoothing: "sma",
    });
    saveLayout(layout, storage);
    expect(Object.keys(storage.data)).toEqual([LAYOUT_STORAGE_KEY]);
    expect(loadLayout(() => presetLayout("default"), storage)).toEqual(layout);
  });

  it("falls back for missing, corrupt, foreign or failing storage", () => {
    const fallback = () => presetLayout("terminal");
    expect(loadLayout(fallback, memoryStorage())).toEqual(fallback());
    expect(loadLayout(fallback, undefined)).toEqual(fallback());
    expect(loadLayout(fallback, memoryStorage({ [LAYOUT_STORAGE_KEY]: "{" }))).toEqual(fallback());
    expect(
      loadLayout(fallback, memoryStorage({ [LAYOUT_STORAGE_KEY]: JSON.stringify({ version: 2 }) })),
    ).toEqual(fallback());
    const throwing: LayoutStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("full");
      },
    };
    expect(loadLayout(fallback, throwing)).toEqual(fallback());
    expect(() => saveLayout(fallback(), throwing)).not.toThrow();
    expect(() => saveLayout(fallback(), undefined)).not.toThrow();
  });

  it("loads a saved layout that names the removed Workflows panel, without it", () => {
    const saved = {
      version: 1,
      activeGroup: "group-2",
      maximizedGroup: null,
      root: {
        type: "split",
        id: "split-1",
        orientation: "row",
        proportions: [0.5, 0.25, 0.25],
        children: [
          { type: "group", id: "group-1", panels: ["trends-1"], active: "trends-1" },
          { type: "group", id: "group-2", panels: ["workflows-1"], active: "workflows-1" },
          { type: "group", id: "group-3", panels: ["workflows-2", "events-1"], active: "events-1" },
        ],
      },
      panels: {
        "trends-1": { id: "trends-1", kind: "trends" },
        "workflows-1": { id: "workflows-1", kind: "workflows" },
        "workflows-2": { id: "workflows-2", kind: "workflows" },
        "events-1": { id: "events-1", kind: "events" },
      },
    };
    const storage = memoryStorage({ [LAYOUT_STORAGE_KEY]: JSON.stringify(saved) });
    const layout = loadLayout(() => presetLayout("terminal"), storage);
    expect(groupPanels(layout)).toEqual([["trends-1"], ["events-1"]]);
    expect(findGroup(layout, layout.activeGroup)).not.toBeNull();
    expect(sumsToOne(layout.root)).toBe(true);
    // A layout of nothing else opens the default instead.
    const only = { ...saved, root: saved.root.children[1] };
    expect(
      loadLayout(
        () => presetLayout("terminal"),
        memoryStorage({ [LAYOUT_STORAGE_KEY]: JSON.stringify(only) }),
      ),
    ).toEqual(presetLayout("terminal"));
  });

  it("rejects malformed trees and drops unknown panels and config values", () => {
    expect(parseLayout(null)).toBeNull();
    expect(
      parseLayout({ version: 1, panels: {}, root: { type: "group", id: "g", panels: [] } }),
    ).toBeNull();
    expect(
      parseLayout({
        version: 1,
        panels: {},
        root: { type: "split", id: "s", orientation: "diagonal" },
      }),
    ).toBeNull();
    expect(parseLayout({ version: 1, panels: {}, root: { type: "box", id: "x" } })).toBeNull();
    expect(
      parseLayout({ version: 1, panels: {}, root: { type: "group", id: "Bad Id", panels: [] } }),
    ).toBeNull();
    expect(
      parseLayout({
        version: 1,
        panels: {},
        root: { type: "split", id: "s", orientation: "row", children: [{ type: "nope", id: "n" }] },
      }),
    ).toBeNull();
    expect(
      parseLayout({ version: 1, panels: {}, root: { type: "group", id: "g", panels: "trends-1" } }),
    ).toBeNull();
    const parsed = parseLayout({
      version: 1,
      activeGroup: 4,
      root: {
        type: "split",
        id: "split-1",
        orientation: "column",
        children: [
          { type: "group", id: "group-1", panels: ["trends-1", 7, "mystery-1"] },
          { type: "group", id: "group-2", panels: ["events-1"], active: "events-1" },
        ],
      },
      panels: {
        "trends-1": {
          id: "trends-1",
          kind: "trends",
          config: {
            window: "9y",
            metrics: ["cpu-utilization", "nope"],
            curve: "wavy",
            smoothing: 3,
          },
        },
        "events-1": { id: "events-1", kind: "events", config: { window: "nope" } },
        "mystery-1": { id: "mystery-1", kind: "mystery" },
        "wrong-1": { id: "other", kind: "events" },
        "raw-1": "text",
      },
    });
    expect(parsed?.panels).toEqual({
      "trends-1": { id: "trends-1", kind: "trends", config: { metrics: ["cpu-utilization"] } },
      "events-1": { id: "events-1", kind: "events" },
    });
    expect(parsed && groupPanels(parsed)).toEqual([["trends-1"], ["events-1"]]);
    expect(parsed?.activeGroup).toBe("group-1");
    expect(parsed?.root).toMatchObject({ proportions: [0.5, 0.5] });
  });
});
