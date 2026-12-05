import {
  MISSION_CONTROL_METRIC_IDS,
  MISSION_CONTROL_WINDOWS,
  type MissionControlMetricId,
  type MissionControlWindow,
} from "../bridge/index.js";
import {
  CHART_CURVE_STYLES,
  CHART_SMOOTHING_MODES,
  type ChartCurveStyle,
  type ChartSmoothingMode,
} from "./mission-control-chart.js";

/**
 * The Mission Control workbench layout: a tree of splits whose leaves are tabbed panel groups,
 * in the manner of VS Code editor groups. Every function here is pure so the tree, presets,
 * geometry and resize rules are testable without a DOM.
 */

export const PANEL_KINDS = [
  "trends",
  "workflows",
  "events",
  "terminal",
  "heartbeat",
  "snapshot-json",
  "event-log",
] as const;
export type PanelKind = (typeof PANEL_KINDS)[number];

export interface PanelKindInfo {
  title: string;
  description: string;
  /** Singletons own a single resource (the relay terminal) or would only repeat themselves. */
  singleton: boolean;
  minWidth: number;
  minHeight: number;
}

export const PANEL_KIND_INFO: Record<PanelKind, PanelKindInfo> = {
  trends: {
    title: "Trends",
    description: "Telemetry chart with its own time window and metrics",
    singleton: false,
    minWidth: 280,
    // Controls, the chart's 160px plot floor and its caption, so the axis never meets the caption.
    minHeight: 280,
  },
  workflows: {
    title: "Workflows",
    description: "Running and recent workflows",
    singleton: true,
    minWidth: 220,
    minHeight: 120,
  },
  events: {
    title: "Events",
    description: "Live agent event stream with filters",
    singleton: false,
    minWidth: 240,
    minHeight: 120,
  },
  terminal: {
    title: "Terminal",
    description: "Code60 workspace terminal",
    singleton: true,
    minWidth: 240,
    minHeight: 120,
  },
  heartbeat: {
    title: "Heartbeat",
    description: "Heartbeat runs and Run now",
    singleton: true,
    minWidth: 200,
    minHeight: 160,
  },
  "snapshot-json": {
    title: "Snapshot JSON",
    description: "Read-only JSON of the live telemetry snapshot",
    singleton: false,
    minWidth: 240,
    minHeight: 120,
  },
  "event-log": {
    title: "Event log",
    description: "Searchable plain-text log of live events",
    singleton: false,
    minWidth: 240,
    minHeight: 120,
  },
};

/** Per-panel settings. Only window-aware panels and Trends read them. */
export interface PanelConfig {
  window?: MissionControlWindow;
  metrics?: MissionControlMetricId[];
  curve?: ChartCurveStyle;
  smoothing?: ChartSmoothingMode;
}

export interface PanelInstance {
  id: string;
  kind: PanelKind;
  config?: PanelConfig;
}

/** `row` lays children side by side; `column` stacks them. */
export type SplitOrientation = "row" | "column";

export interface SplitNode {
  type: "split";
  id: string;
  orientation: SplitOrientation;
  children: LayoutNode[];
  /** One share per child, summing to 1. */
  proportions: number[];
}

export interface GroupNode {
  type: "group";
  id: string;
  panels: string[];
  active: string;
}

export type LayoutNode = SplitNode | GroupNode;

export interface WorkbenchLayout {
  version: 1;
  root: LayoutNode;
  panels: Record<string, PanelInstance>;
  activeGroup: string;
  maximizedGroup: string | null;
}

export type DockEdge = "center" | "left" | "right" | "top" | "bottom";

export const LAYOUT_STORAGE_KEY = "code60.missionControl.layout.v1";

// ---------------------------------------------------------------------------
// Queries

export function listGroups(node: LayoutNode): GroupNode[] {
  if (node.type === "group") return [node];
  return node.children.flatMap(listGroups);
}

export function findGroup(layout: WorkbenchLayout, groupId: string): GroupNode | null {
  return listGroups(layout.root).find((group) => group.id === groupId) ?? null;
}

export function groupOfPanel(layout: WorkbenchLayout, panelId: string): GroupNode | null {
  return listGroups(layout.root).find((group) => group.panels.includes(panelId)) ?? null;
}

export function panelsOfKind(layout: WorkbenchLayout, kind: PanelKind): PanelInstance[] {
  return Object.values(layout.panels).filter((panel) => panel.kind === kind);
}

/** The windows every visible window-aware panel needs, so data loading fetches each once. */
export function windowsInUse(
  layout: WorkbenchLayout,
  fallback: MissionControlWindow,
): MissionControlWindow[] {
  const windows = new Set<MissionControlWindow>();
  for (const panel of Object.values(layout.panels)) {
    if (panel.kind === "trends" || panel.kind === "snapshot-json") {
      windows.add(panel.config?.window ?? fallback);
    } else if (panel.kind === "events" || panel.kind === "event-log") {
      windows.add(fallback);
    }
  }
  return MISSION_CONTROL_WINDOWS.filter((window) => windows.has(window));
}

/** A short, unique label for a group: its position and its active panel's title. */
export function groupLabel(layout: WorkbenchLayout, groupId: string): string {
  const groups = listGroups(layout.root);
  const index = groups.findIndex((group) => group.id === groupId);
  const group = groups[index];
  if (!group) return "Group";
  const active = layout.panels[group.active];
  return `Group ${index + 1}${active ? ` (${panelTitle(layout, active.id)})` : ""}`;
}

/** Tab title, numbered when several panels of one kind are open. */
export function panelTitle(layout: WorkbenchLayout, panelId: string): string {
  const panel = layout.panels[panelId];
  if (!panel) return "Panel";
  const info = PANEL_KIND_INFO[panel.kind];
  const ordered = listGroups(layout.root)
    .flatMap((group) => group.panels)
    .filter((id) => layout.panels[id]?.kind === panel.kind);
  const windowSuffix =
    (panel.kind === "trends" || panel.kind === "snapshot-json") && panel.config?.window
      ? ` · ${panel.config.window}`
      : "";
  if (ordered.length <= 1) return `${info.title}${windowSuffix}`;
  return `${info.title} ${ordered.indexOf(panelId) + 1}${windowSuffix}`;
}

function nextId(layout: Pick<WorkbenchLayout, "root" | "panels">, prefix: string): string {
  const ids = new Set<string>([...Object.keys(layout.panels)]);
  const visit = (node: LayoutNode) => {
    ids.add(node.id);
    if (node.type === "split") node.children.forEach(visit);
  };
  visit(layout.root);
  let max = 0;
  for (const id of ids) {
    const match = new RegExp(`^${prefix}-(\\d+)$`).exec(id);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `${prefix}-${max + 1}`;
}

// ---------------------------------------------------------------------------
// Normalisation

function equalShares(count: number): number[] {
  return Array.from({ length: count }, () => 1 / count);
}

export function normalizeShares(shares: readonly number[], count: number): number[] {
  if (shares.length !== count) return equalShares(count);
  const clean = shares.map((share) => (Number.isFinite(share) && share > 0 ? share : 0));
  const total = clean.reduce((sum, share) => sum + share, 0);
  if (total <= 0) return equalShares(count);
  return clean.map((share) => share / total);
}

function normalizeNode(
  node: LayoutNode,
  panels: Record<string, PanelInstance>,
  seen: Set<string>,
): LayoutNode | null {
  if (node.type === "group") {
    const ids = node.panels.filter((id) => {
      if (!panels[id] || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (ids.length === 0) return null;
    const active = ids.includes(node.active) ? node.active : (ids[0] as string);
    return { type: "group", id: node.id, panels: ids, active };
  }
  const shares = normalizeShares(node.proportions, node.children.length);
  const children: LayoutNode[] = [];
  const proportions: number[] = [];
  node.children.forEach((child, index) => {
    const normalized = normalizeNode(child, panels, seen);
    if (!normalized) return;
    const share = shares[index] ?? 0;
    if (normalized.type === "split" && normalized.orientation === node.orientation) {
      normalized.children.forEach((grandchild, inner) => {
        children.push(grandchild);
        proportions.push(share * (normalized.proportions[inner] ?? 0));
      });
    } else {
      children.push(normalized);
      proportions.push(share);
    }
  });
  if (children.length === 0) return null;
  if (children.length === 1) return children[0] as LayoutNode;
  return {
    type: "split",
    id: node.id,
    orientation: node.orientation,
    children,
    proportions: normalizeShares(proportions, children.length),
  };
}

/**
 * Restore the tree's invariants: no empty groups or splits, no single-child splits, no split
 * nested in one of the same orientation, shares that sum to 1, each panel in exactly one group,
 * at most one instance of each singleton, and valid active and maximized groups.
 */
export function normalizeLayout(layout: WorkbenchLayout): WorkbenchLayout {
  const panels: Record<string, PanelInstance> = {};
  const singletons = new Set<PanelKind>();
  const ordered = listGroups(layout.root).flatMap((group) => group.panels);
  for (const id of ordered) {
    const panel = layout.panels[id];
    if (!panel || panels[id]) continue;
    if (PANEL_KIND_INFO[panel.kind].singleton) {
      if (singletons.has(panel.kind)) continue;
      singletons.add(panel.kind);
    }
    panels[id] = panel;
  }
  const root = normalizeNode(layout.root, panels, new Set()) ?? {
    type: "group" as const,
    id: listGroups(layout.root)[0]?.id ?? "group-1",
    panels: [],
    active: "",
  };
  const groups = listGroups(root);
  const groupIds = new Set(groups.map((group) => group.id));
  return {
    version: 1,
    root,
    panels,
    activeGroup: groupIds.has(layout.activeGroup) ? layout.activeGroup : (groups[0]?.id ?? ""),
    maximizedGroup:
      layout.maximizedGroup && groupIds.has(layout.maximizedGroup) ? layout.maximizedGroup : null,
  };
}

function mapGroups(node: LayoutNode, update: (group: GroupNode) => LayoutNode): LayoutNode {
  if (node.type === "group") return update(node);
  return { ...node, children: node.children.map((child) => mapGroups(child, update)) };
}

function withoutPanel(node: LayoutNode, panelId: string): LayoutNode {
  return mapGroups(node, (group) => {
    if (!group.panels.includes(panelId)) return group;
    const index = group.panels.indexOf(panelId);
    const panels = group.panels.filter((id) => id !== panelId);
    const active =
      group.active === panelId ? (panels[Math.min(index, panels.length - 1)] ?? "") : group.active;
    return { ...group, panels, active };
  });
}

// ---------------------------------------------------------------------------
// Operations

export function activatePanel(layout: WorkbenchLayout, panelId: string): WorkbenchLayout {
  const group = groupOfPanel(layout, panelId);
  if (!group) return layout;
  return {
    ...layout,
    activeGroup: group.id,
    root: mapGroups(layout.root, (node) =>
      node.id === group.id ? { ...node, active: panelId } : node,
    ),
  };
}

export function activateGroup(layout: WorkbenchLayout, groupId: string): WorkbenchLayout {
  return findGroup(layout, groupId) ? { ...layout, activeGroup: groupId } : layout;
}

/**
 * Open a panel as a tab in the target group (the active group by default). A singleton that is
 * already open is focused instead of duplicated.
 */
export function addPanel(
  layout: WorkbenchLayout,
  kind: PanelKind,
  options: { groupId?: string; config?: PanelConfig } = {},
): WorkbenchLayout {
  const existing = panelsOfKind(layout, kind)[0];
  if (existing && PANEL_KIND_INFO[kind].singleton) return activatePanel(layout, existing.id);
  const id = nextId(layout, kind);
  const panel: PanelInstance = options.config ? { id, kind, config: options.config } : { id, kind };
  const targetId =
    options.groupId && findGroup(layout, options.groupId)
      ? options.groupId
      : findGroup(layout, layout.activeGroup)
        ? layout.activeGroup
        : (listGroups(layout.root)[0]?.id ?? "group-1");
  const root =
    listGroups(layout.root).length === 0
      ? ({ type: "group", id: targetId, panels: [id], active: id } as GroupNode)
      : mapGroups(layout.root, (group) => {
          if (group.id !== targetId) return group;
          const at = group.panels.indexOf(group.active) + 1;
          const panels = [...group.panels];
          panels.splice(at > 0 ? at : panels.length, 0, id);
          return { ...group, panels, active: id };
        });
  return normalizeLayout({
    ...layout,
    root,
    panels: { ...layout.panels, [id]: panel },
    activeGroup: targetId,
  });
}

export function closePanel(layout: WorkbenchLayout, panelId: string): WorkbenchLayout {
  if (!layout.panels[panelId]) return layout;
  const { [panelId]: _removed, ...panels } = layout.panels;
  return normalizeLayout({ ...layout, root: withoutPanel(layout.root, panelId), panels });
}

export function closeGroup(layout: WorkbenchLayout, groupId: string): WorkbenchLayout {
  const group = findGroup(layout, groupId);
  if (!group) return layout;
  return group.panels.reduce(closePanel, layout);
}

export function updatePanelConfig(
  layout: WorkbenchLayout,
  panelId: string,
  patch: PanelConfig,
): WorkbenchLayout {
  const panel = layout.panels[panelId];
  if (!panel) return layout;
  return {
    ...layout,
    panels: { ...layout.panels, [panelId]: { ...panel, config: { ...panel.config, ...patch } } },
  };
}

/** Move a panel into a group as a tab, before `index` (the end by default). */
export function movePanel(
  layout: WorkbenchLayout,
  panelId: string,
  groupId: string,
  index?: number,
): WorkbenchLayout {
  const source = groupOfPanel(layout, panelId);
  const target = findGroup(layout, groupId);
  if (!source || !target) return layout;
  const sourceIndex = source.panels.indexOf(panelId);
  const removed = withoutPanel(layout.root, panelId);
  const root = mapGroups(removed, (group) => {
    if (group.id !== groupId) return group;
    const panels = [...group.panels];
    // `index` counts positions before the panel was removed from its own group.
    let at = index ?? panels.length;
    if (source.id === groupId && index !== undefined && sourceIndex < index) at -= 1;
    panels.splice(Math.max(0, Math.min(at, panels.length)), 0, panelId);
    return { ...group, panels, active: panelId };
  });
  return normalizeLayout({ ...layout, root, activeGroup: groupId });
}

/** Move a tab one place left (-1) or right (+1) within its group. */
export function reorderPanel(
  layout: WorkbenchLayout,
  panelId: string,
  delta: -1 | 1,
): WorkbenchLayout {
  const group = groupOfPanel(layout, panelId);
  if (!group) return layout;
  const from = group.panels.indexOf(panelId);
  const to = from + delta;
  if (to < 0 || to >= group.panels.length) return layout;
  const panels = [...group.panels];
  panels.splice(from, 1);
  panels.splice(to, 0, panelId);
  return {
    ...layout,
    root: mapGroups(layout.root, (node) => (node.id === group.id ? { ...node, panels } : node)),
  };
}

function edgeOrientation(edge: Exclude<DockEdge, "center">): SplitOrientation {
  return edge === "left" || edge === "right" ? "row" : "column";
}

function insertBeside(
  node: LayoutNode,
  targetId: string,
  created: GroupNode,
  edge: Exclude<DockEdge, "center">,
): LayoutNode {
  const orientation = edgeOrientation(edge);
  const before = edge === "left" || edge === "top";
  if (node.type === "group") {
    if (node.id !== targetId) return node;
    return {
      type: "split",
      id: `split-of-${created.id}`,
      orientation,
      children: before ? [created, node] : [node, created],
      proportions: [0.5, 0.5],
    };
  }
  const index = node.children.findIndex((child) => child.type === "group" && child.id === targetId);
  if (index >= 0 && node.orientation === orientation) {
    const children = [...node.children];
    const proportions = [...node.proportions];
    const half = (proportions[index] ?? 0) / 2;
    proportions[index] = half;
    const at = before ? index : index + 1;
    children.splice(at, 0, created);
    proportions.splice(at, 0, half);
    return { ...node, children, proportions };
  }
  return {
    ...node,
    children: node.children.map((child) => insertBeside(child, targetId, created, edge)),
  };
}

/**
 * Dock a panel against a group: `center` adds it as a tab, an edge splits the group and puts the
 * panel in a new group on that side.
 */
export function dockPanel(
  layout: WorkbenchLayout,
  panelId: string,
  groupId: string,
  edge: DockEdge,
): WorkbenchLayout {
  if (edge === "center") return movePanel(layout, panelId, groupId);
  const source = groupOfPanel(layout, panelId);
  const target = findGroup(layout, groupId);
  if (!source || !target) return layout;
  if (source.id === target.id && source.panels.length === 1) return layout;
  const created: GroupNode = {
    type: "group",
    id: nextId(layout, "group"),
    panels: [panelId],
    active: panelId,
  };
  // Insert first, so an emptied source group cannot take the target's place in the tree.
  const inserted = insertBeside(layout.root, groupId, created, edge);
  const root = mapGroups(inserted, (group) =>
    group.id === created.id ? group : (withoutPanel(group, panelId) as GroupNode),
  );
  return normalizeLayout({ ...layout, root, activeGroup: created.id });
}

/**
 * Split a group like VS Code: with several tabs the active one moves to a new group on that side;
 * a lone panel is duplicated unless it is a singleton.
 */
export function splitGroup(
  layout: WorkbenchLayout,
  groupId: string,
  edge: Exclude<DockEdge, "center">,
): WorkbenchLayout {
  const group = findGroup(layout, groupId);
  if (!group) return layout;
  if (group.panels.length > 1) return dockPanel(layout, group.active, groupId, edge);
  const panel = layout.panels[group.active];
  if (!panel || PANEL_KIND_INFO[panel.kind].singleton) return layout;
  const added = addPanel(layout, panel.kind, {
    groupId,
    ...(panel.config ? { config: { ...panel.config } } : {}),
  });
  const copy = findGroup(added, groupId)?.active;
  return copy ? dockPanel(added, copy, groupId, edge) : added;
}

function mapSplits(node: LayoutNode, update: (split: SplitNode) => SplitNode): LayoutNode {
  if (node.type === "group") return node;
  return update({ ...node, children: node.children.map((child) => mapSplits(child, update)) });
}

export function setProportions(
  layout: WorkbenchLayout,
  splitId: string,
  proportions: readonly number[],
): WorkbenchLayout {
  return {
    ...layout,
    root: mapSplits(layout.root, (split) =>
      split.id === splitId
        ? { ...split, proportions: normalizeShares(proportions, split.children.length) }
        : split,
    ),
  };
}

export function toggleMaximize(layout: WorkbenchLayout, groupId: string): WorkbenchLayout {
  if (!findGroup(layout, groupId)) return layout;
  return {
    ...layout,
    activeGroup: groupId,
    maximizedGroup: layout.maximizedGroup === groupId ? null : groupId,
  };
}

// ---------------------------------------------------------------------------
// Presets

export const LAYOUT_PRESETS = ["default", "monitoring", "terminal"] as const;
export type LayoutPreset = (typeof LAYOUT_PRESETS)[number];

export const LAYOUT_PRESET_LABELS: Record<LayoutPreset, string> = {
  default: "Default",
  monitoring: "Monitoring",
  terminal: "Terminal focus",
};

function group(id: string, panels: string[]): GroupNode {
  return { type: "group", id, panels, active: panels[0] as string };
}

function split(
  id: string,
  orientation: SplitOrientation,
  children: LayoutNode[],
  proportions: number[],
): SplitNode {
  return { type: "split", id, orientation, children, proportions };
}

export function presetLayout(preset: LayoutPreset, trends: PanelConfig = {}): WorkbenchLayout {
  const panel = (kind: PanelKind, config?: PanelConfig): PanelInstance =>
    config && Object.keys(config).length > 0
      ? { id: `${kind}-1`, kind, config }
      : { id: `${kind}-1`, kind };
  const panels = (...items: PanelInstance[]) =>
    Object.fromEntries(items.map((item) => [item.id, item]));
  let root: LayoutNode;
  let instances: Record<string, PanelInstance>;
  if (preset === "monitoring") {
    instances = panels(
      panel("trends", trends),
      panel("events"),
      panel("workflows"),
      panel("heartbeat"),
      panel("event-log"),
    );
    root = split(
      "split-1",
      "row",
      [
        split(
          "split-2",
          "column",
          [
            group("group-1", ["trends-1"]),
            split(
              "split-3",
              "row",
              [group("group-2", ["events-1", "event-log-1"]), group("group-3", ["workflows-1"])],
              [0.6, 0.4],
            ),
          ],
          [0.6, 0.4],
        ),
        group("group-4", ["heartbeat-1"]),
      ],
      [0.76, 0.24],
    );
  } else if (preset === "terminal") {
    instances = panels(
      panel("terminal"),
      panel("trends", trends),
      panel("event-log"),
      panel("workflows"),
    );
    root = split(
      "split-1",
      "row",
      [
        group("group-1", ["terminal-1"]),
        split(
          "split-2",
          "column",
          [group("group-2", ["trends-1"]), group("group-3", ["event-log-1", "workflows-1"])],
          [0.5, 0.5],
        ),
      ],
      [0.6, 0.4],
    );
  } else {
    instances = panels(
      panel("trends", trends),
      panel("workflows"),
      panel("events"),
      panel("terminal"),
      panel("heartbeat"),
    );
    root = split(
      "split-1",
      "row",
      [
        split(
          "split-2",
          "column",
          [
            split(
              "split-3",
              "row",
              [group("group-1", ["trends-1"]), group("group-2", ["workflows-1"])],
              [0.62, 0.38],
            ),
            split(
              "split-4",
              "row",
              [group("group-3", ["events-1"]), group("group-4", ["terminal-1"])],
              [0.5, 0.5],
            ),
          ],
          [0.5, 0.5],
        ),
        group("group-5", ["heartbeat-1"]),
      ],
      [0.78, 0.22],
    );
  }
  return normalizeLayout({
    version: 1,
    root,
    panels: instances,
    activeGroup: "group-1",
    maximizedGroup: null,
  });
}

// ---------------------------------------------------------------------------
// Parsing and storage

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseConfig(value: unknown): PanelConfig | undefined {
  if (!isRecord(value)) return undefined;
  const config: PanelConfig = {};
  if ((MISSION_CONTROL_WINDOWS as readonly unknown[]).includes(value.window)) {
    config.window = value.window as MissionControlWindow;
  }
  if (Array.isArray(value.metrics)) {
    config.metrics = value.metrics.filter((id): id is MissionControlMetricId =>
      (MISSION_CONTROL_METRIC_IDS as readonly unknown[]).includes(id),
    );
  }
  if ((CHART_CURVE_STYLES as readonly unknown[]).includes(value.curve)) {
    config.curve = value.curve as ChartCurveStyle;
  }
  if ((CHART_SMOOTHING_MODES as readonly unknown[]).includes(value.smoothing)) {
    config.smoothing = value.smoothing as ChartSmoothingMode;
  }
  return Object.keys(config).length > 0 ? config : undefined;
}

const ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;

function parseNode(value: unknown, depth: number): LayoutNode | null {
  if (!isRecord(value) || depth > 12 || typeof value.id !== "string") return null;
  if (!ID_PATTERN.test(value.id)) return null;
  if (value.type === "group") {
    if (!Array.isArray(value.panels)) return null;
    const panels = value.panels.filter((id): id is string => typeof id === "string");
    return {
      type: "group",
      id: value.id,
      panels,
      active: typeof value.active === "string" ? value.active : (panels[0] ?? ""),
    };
  }
  if (value.type === "split") {
    if (value.orientation !== "row" && value.orientation !== "column") return null;
    if (!Array.isArray(value.children) || value.children.length > 16) return null;
    const children = value.children.map((child) => parseNode(child, depth + 1));
    if (children.some((child) => child === null)) return null;
    const proportions = Array.isArray(value.proportions)
      ? value.proportions.map((share) => (typeof share === "number" ? share : 0))
      : [];
    return {
      type: "split",
      id: value.id,
      orientation: value.orientation,
      children: children as LayoutNode[],
      proportions,
    };
  }
  return null;
}

/** Parse stored layout JSON, or return null when it is not a usable version-1 layout. */
export function parseLayout(value: unknown): WorkbenchLayout | null {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.panels)) return null;
  const root = parseNode(value.root, 0);
  if (!root) return null;
  const panels: Record<string, PanelInstance> = {};
  for (const [id, raw] of Object.entries(value.panels)) {
    if (!isRecord(raw) || raw.id !== id || !ID_PATTERN.test(id)) continue;
    if (!(PANEL_KINDS as readonly unknown[]).includes(raw.kind)) continue;
    const config = parseConfig(raw.config);
    panels[id] = config
      ? { id, kind: raw.kind as PanelKind, config }
      : { id, kind: raw.kind as PanelKind };
  }
  const layout = normalizeLayout({
    version: 1,
    root,
    panels,
    activeGroup: typeof value.activeGroup === "string" ? value.activeGroup : "",
    maximizedGroup: typeof value.maximizedGroup === "string" ? value.maximizedGroup : null,
  });
  return Object.keys(layout.panels).length > 0 ? layout : null;
}

export interface LayoutStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): LayoutStorage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

export function loadLayout(
  fallback: () => WorkbenchLayout,
  storage: LayoutStorage | undefined = defaultStorage(),
): WorkbenchLayout {
  try {
    const stored = storage?.getItem(LAYOUT_STORAGE_KEY);
    if (stored) return parseLayout(JSON.parse(stored)) ?? fallback();
  } catch {
    // Unreadable or corrupt storage falls back to the preset.
  }
  return fallback();
}

export function saveLayout(
  layout: WorkbenchLayout,
  storage: LayoutStorage | undefined = defaultStorage(),
): void {
  try {
    storage?.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // Storage can be full or blocked; the layout still works for this visit.
  }
}
