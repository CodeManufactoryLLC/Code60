import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type {
  MissionControlEventRecord,
  MissionControlSnapshot,
  MissionControlWindow,
} from "../bridge/index.js";
import type { MissionControlDataState } from "./mission-control-data.js";
import {
  addPanel,
  findGroup,
  listGroups,
  PANEL_KINDS,
  type PanelInstance,
  presetLayout,
  toggleMaximize,
  type WorkbenchLayout,
} from "./mission-control-layout.js";
import {
  layoutMenuGroups,
  legacyTrendsConfig,
  type PanelRenderContext,
  renderMissionControlPanel,
  telemetryErrors,
} from "./mission-control-page.js";
import { eventLogText, logTimestamp, snapshotJson } from "./mission-control-panel-text.js";
import {
  inspectKey,
  MissionControlTrendsPanel,
  toggleMetric,
  toggleSolo,
  trendsSettings,
} from "./mission-control-trends-panel.js";
import {
  MissionControlWorkbench,
  panelHostId,
  rectStyle,
  tabId,
} from "./mission-control-workbench.js";
import {
  addPanelActions,
  applyTabKey,
  groupMenuActions,
  tabDropIndex,
  tabKeyAction,
} from "./mission-control-workbench-actions.js";

function snapshot(window: MissionControlWindow = "15m"): MissionControlSnapshot {
  const start = Date.parse("2026-11-28T12:00:00.000Z");
  return {
    generatedAt: new Date(start + 15_000).toISOString(),
    startedAt: new Date(start + 5_000).toISOString(),
    window,
    windowStartMs: start,
    windowEndMs: start + 15_000,
    sampleIntervalMs: 5_000,
    bucketMs: 5_000,
    timestamps: [start + 5_000, start + 10_000, start + 15_000],
    usageUnavailable: false,
    events: [event(1, start + 6_000, "tool_call"), event(2, start + 9_000, "turn_ended")],
    series: [
      {
        id: "cpu-utilization",
        label: "CPU utilization",
        shortLabel: "CPU",
        group: "overview",
        unit: "percent",
        scaleMode: "percent",
        values: [10, 20, 30],
        latest: 30,
        peak: 30,
      },
      {
        id: "event-tool-calls",
        label: "Tool calls",
        shortLabel: "Tools",
        group: "events",
        unit: "count",
        scaleMode: "auto",
        values: [0, 1, 0],
        latest: 0,
        peak: 1,
        total: 1,
      },
    ],
  } as MissionControlSnapshot;
}

function event(
  id: number,
  atMs: number,
  kind: MissionControlEventRecord["kind"],
): MissionControlEventRecord {
  return {
    id,
    atMs,
    kind,
    agent: id === 1 ? "claude" : null,
    surface: id === 1 ? "relay" : null,
    sessionId: null,
    updateType: null,
    status: id === 1 ? "running" : null,
    summary: id === 1 ? "Read file" : "",
  };
}

function state(overrides: Partial<MissionControlDataState> = {}): MissionControlDataState {
  return {
    snapshots: { "15m": snapshot(), "1h": snapshot("1h") },
    loading: {},
    errors: {},
    workflows: [],
    workflowsLoading: false,
    workflowsError: "",
    heartbeat: null,
    heartbeatLoading: false,
    heartbeatTriggering: false,
    heartbeatError: null,
    ...overrides,
  };
}

function context(overrides: Partial<PanelRenderContext> = {}): PanelRenderContext {
  return {
    active: false,
    visible: true,
    mounted: false,
    paused: false,
    pageWindow: "15m",
    state: state(),
    api: {},
    hasTerminalBridge: false,
    onConfigChange: () => {},
    onRunHeartbeat: () => {},
    ...overrides,
  };
}

function renderWorkbench(layout: WorkbenchLayout): string {
  return renderToStaticMarkup(
    <MissionControlWorkbench
      layout={layout}
      onLayoutChange={() => {}}
      renderPanel={(panel: PanelInstance, visible) => (
        <p>
          {panel.id}:{visible ? "shown" : "hidden"}
        </p>
      )}
    />,
  );
}

describe("MissionControlWorkbench", () => {
  it("renders each group's tablist before its panels, placed from the geometry", () => {
    const layout = presetLayout("monitoring");
    const html = renderWorkbench(layout);
    expect(html.match(/role="tablist"/g)).toHaveLength(4);
    expect(html).toContain('aria-label="Group 2 (Events)"');
    expect(html).toContain(
      `id="${tabId("events-1")}" class="mission-control-tab-button" aria-selected="true" aria-controls="${panelHostId("events-1")}" tabindex="0"`,
    );
    expect(html).toContain(`id="${tabId("event-log-1")}"`);
    expect(html).toContain('aria-selected="false"');
    expect(html).toContain("events-1:shown");
    expect(html).toContain("event-log-1:hidden");
    expect(html).toContain('aria-label="Close Event log"');
    expect(html).toContain("Split Group 1 (Trends) right");
    expect(html).toContain("Maximize Group 1 (Trends)");
    // Tabs come before the panels they control, so focus order follows each group.
    expect(html.indexOf(tabId("event-log-1"))).toBeLessThan(html.indexOf("events-1:shown"));
    expect(html.indexOf("events-1:shown")).toBeLessThan(html.indexOf('aria-label="Group 3'));
    expect(html).toContain('data-stacked="false"');
    expect(html).toContain('data-dragging="false"');
    // Heartbeat is a singleton alone in its group, so it cannot split.
    expect(html).toMatch(
      /data-group="group-4"[\s\S]*?disabled=""[\s\S]*?Split Group 4 \([A-Za-z]+\) right/,
    );
  });

  it("shows only the maximized group and hides the other panels without unmounting them", () => {
    const html = renderWorkbench(toggleMaximize(presetLayout("default"), "group-4"));
    expect(html.match(/role="tablist"/g)).toHaveLength(1);
    expect(html).toContain("Restore");
    expect(html).toContain("terminal-1:shown");
    expect(html).toContain("trends-1:hidden");
    expect(html).toContain("heartbeat-1:hidden");
  });

  it("converts rectangles to absolute styles", () => {
    expect(rectStyle({ x: 1, y: 2, width: 3, height: 4 })).toEqual({
      left: 1,
      top: 2,
      width: 3,
      height: 4,
    });
  });
});

describe("workbench actions", () => {
  it("offers split, maximize, move and close for a group, each applying a new layout", () => {
    const layout = presetLayout("monitoring");
    const apply = vi.fn();
    const groups = groupMenuActions(layout, "group-2", apply);
    const items = groups.flat();
    expect(items.map((item) => item.label)).toEqual([
      "Split right",
      "Split down",
      "Maximize group",
      "Move Events to new group right",
      "Move Events to new group below",
      "Move Events to Group 1 (Trends)",
      "Move Events to Group 3 (Workflows)",
      "Move Events to Group 4 (Heartbeat)",
      "Close Events",
      "Close group",
    ]);
    for (const item of items) item.run();
    const results = apply.mock.calls.map(([next]) => next as WorkbenchLayout);
    expect(listGroups(results[0]?.root ?? layout.root)).toHaveLength(5);
    expect(results[2]?.maximizedGroup).toBe("group-2");
    expect(findGroup(results[5] ?? layout, "group-1")?.panels).toEqual(["trends-1", "events-1"]);
    expect(results[8]?.panels["events-1"]).toBeUndefined();
    expect(findGroup(results[9] ?? layout, "group-2")).toBeNull();
    expect(groupMenuActions(layout, "missing", apply)).toEqual([]);
  });

  it("disables what a lone singleton tab cannot do", () => {
    const layout = toggleMaximize(presetLayout("monitoring"), "group-4");
    const items = groupMenuActions(layout, "group-4", vi.fn()).flat();
    const byId = Object.fromEntries(items.map((item) => [item.id, item]));
    expect(byId["split-right"]?.disabled).toBe(true);
    expect(byId["dock-right"]).toMatchObject({ disabled: true, reason: "Only tab in this group" });
    expect(byId["close-group"]?.disabled).toBe(true);
    expect(byId.maximize?.label).toBe("Restore group");
  });

  it("adds any panel kind, offering Show for an open singleton", () => {
    const add = vi.fn();
    const items = addPanelActions(presetLayout("terminal"), add);
    expect(items.map((item) => item.label)).toEqual([
      "Trends",
      "Show Workflows",
      "Events",
      "Show Terminal",
      "Heartbeat",
      "Snapshot JSON",
      "Event log",
    ]);
    for (const item of items) item.run();
    expect(add.mock.calls.map(([kind]) => kind)).toEqual([...PANEL_KINDS]);
  });

  it("maps tab keys and drop positions", () => {
    expect(tabKeyAction("ArrowRight", false, 2, 3, false)).toEqual({ type: "focus", index: 0 });
    expect(tabKeyAction("ArrowLeft", false, 0, 3, false)).toEqual({ type: "focus", index: 2 });
    expect(tabKeyAction("ArrowLeft", true, 1, 3, false)).toEqual({ type: "reorder", delta: -1 });
    expect(tabKeyAction("Home", false, 1, 3, false)).toEqual({ type: "focus", index: 0 });
    expect(tabKeyAction("End", false, 1, 3, false)).toEqual({ type: "focus", index: 2 });
    expect(tabKeyAction("Delete", false, 1, 3, false)).toEqual({ type: "close" });
    expect(tabKeyAction("Escape", false, 1, 3, true)).toEqual({ type: "restore" });
    expect(tabKeyAction("Escape", false, 1, 3, false)).toBeNull();
    expect(tabDropIndex(2, 140, 100, 60)).toBe(3);
    expect(tabDropIndex(2, 120, 100, 60)).toBe(2);
  });

  it("applies tab key actions and says which tab takes focus", () => {
    const base = addPanel(presetLayout("default"), "event-log", { groupId: "group-1" });
    const tabs = findGroup(base, "group-1")?.panels ?? [];
    expect(tabs).toHaveLength(2);
    const [trends = "", log = ""] = tabs;

    const focused = applyTabKey(base, "group-1", log, 1, { type: "focus", index: 0 });
    expect(findGroup(focused.layout, "group-1")?.active).toBe(trends);
    expect(focused.focus).toBe(trends);
    expect(applyTabKey(base, "group-1", log, 1, { type: "focus", index: 9 })).toEqual({
      layout: base,
      focus: undefined,
    });

    const moved = applyTabKey(base, "group-1", log, 1, { type: "reorder", delta: -1 });
    expect(findGroup(moved.layout, "group-1")?.panels).toEqual([log, trends]);
    expect(moved.focus).toBe(log);

    const closed = applyTabKey(base, "group-1", log, 1, { type: "close" });
    expect(closed.layout.panels[log]).toBeUndefined();
    expect(closed.focus).toBe(trends);
    const closedFirst = applyTabKey(base, "group-1", trends, 0, { type: "close" });
    expect(closedFirst.focus).toBe(log);

    const maximized = toggleMaximize(base, "group-1");
    const restored = applyTabKey(maximized, "group-1", log, 1, { type: "restore" });
    expect(restored.layout.maximizedGroup).toBeNull();
    expect(restored.focus).toBeUndefined();
  });

  it("switches between presets and resets", () => {
    const apply = vi.fn();
    const groups = layoutMenuGroups(apply);
    expect(groups.flat().map((item) => item.label)).toEqual([
      "Default layout",
      "Monitoring layout",
      "Terminal focus layout",
      "Reset layout",
    ]);
    for (const item of groups.flat()) item.run();
    expect(
      apply.mock.calls.map(([next]) => Object.keys((next as WorkbenchLayout).panels)[0]),
    ).toEqual(["trends-1", "trends-1", "terminal-1", "trends-1"]);
    expect(legacyTrendsConfig()).toEqual({});
  });
});

describe("panel rendering", () => {
  it("renders every panel kind from the shared data", () => {
    let layout = presetLayout("default");
    for (const kind of PANEL_KINDS) layout = addPanel(layout, kind);
    const html = Object.values(layout.panels)
      .map((panel) => renderToStaticMarkup(renderMissionControlPanel(panel, context())))
      .join("\n");
    expect(html).toContain("Mission Control telemetry graph");
    expect(html).toContain("No workflows yet");
    expect(html).toContain('aria-label="Live event stream"');
    expect(html).toContain("Read file");
    expect(html).toContain("No heartbeats yet");
    expect(html).toContain("Terminal is unavailable in this session.");
    expect(html).toContain('aria-label="Snapshot JSON"');
    expect(html).toContain('aria-label="Event log"');
    // Monaco loads only while the page is active.
    expect(html).toContain("Loading editor…");
    expect(html).not.toContain('mission-control-monaco"');
  });

  it("uses a panel's own window and waits when there is no data yet", () => {
    const panel: PanelInstance = {
      id: "snapshot-json-1",
      kind: "snapshot-json",
      config: { window: "24h" },
    };
    const html = renderToStaticMarkup(renderMissionControlPanel(panel, context()));
    expect(html).toContain("Last 24h");
    expect(html).toContain("Waiting for telemetry…");
    expect(
      renderToStaticMarkup(
        renderMissionControlPanel(
          { id: "event-log-1", kind: "event-log" },
          context({ pageWindow: "24h" }),
        ),
      ),
    ).toContain("No events in this window yet.");
    const terminal = renderToStaticMarkup(
      renderMissionControlPanel(
        { id: "terminal-1", kind: "terminal" },
        context({ hasTerminalBridge: true }),
      ),
    );
    expect(terminal).toContain("Open Mission Control to start a workspace terminal.");
  });

  it("collects distinct telemetry errors", () => {
    expect(
      telemetryErrors(state({ errors: { "15m": "Offline.", "1h": "Offline.", "24h": "Slow." } })),
    ).toEqual(["Offline.", "Slow."]);
  });
});

describe("Trends panel", () => {
  it("renders the chart with its own window, settings trigger and footer", () => {
    const html = renderToStaticMarkup(
      <MissionControlTrendsPanel
        panelId="trends-2"
        snapshot={snapshot("1h")}
        loading={false}
        config={{ window: "1h", curve: "monotone" }}
        window="1h"
        onConfigChange={() => {}}
      />,
    );
    expect(html).toContain('id="trends-2-window"');
    expect(html).toContain("Last 1h");
    expect(html).toContain('id="trends-2-settings-trigger"');
    expect(html).toContain('data-customized="true"');
    expect(html).toContain("<svg");
    expect(html).toContain("CPU utilization (30.0%)");
    expect(html).not.toContain("Live host and agent sampling began at");
  });

  it("shows loading, empty and no-metric states", () => {
    const render = (props: {
      snapshot: MissionControlSnapshot | null;
      loading: boolean;
      metrics?: [];
    }) =>
      renderToStaticMarkup(
        <MissionControlTrendsPanel
          panelId="trends-1"
          snapshot={props.snapshot}
          loading={props.loading}
          config={props.metrics ? { metrics: props.metrics } : undefined}
          window="15m"
          onConfigChange={() => {}}
        />,
      );
    expect(render({ snapshot: null, loading: true })).toContain("Loading live telemetry…");
    expect(render({ snapshot: null, loading: false })).toContain("Waiting for telemetry samples…");
    expect(render({ snapshot: snapshot(), loading: false, metrics: [] })).toContain(
      "Enable at least one metric in Settings",
    );
  });

  it("resolves settings and toggles metrics", () => {
    expect(trendsSettings(undefined)).toMatchObject({
      curve: "linear",
      smoothing: "none",
      customized: false,
    });
    expect(trendsSettings({ smoothing: "ema" }).customized).toBe(true);
    const all = snapshot().series;
    const visible = new Set(["cpu-utilization", "event-tool-calls"] as const);
    expect(toggleSolo(visible, "cpu-utilization", all)).toEqual(["cpu-utilization"]);
    expect(toggleSolo(new Set(["cpu-utilization"] as const), "cpu-utilization", all)).toEqual([
      "cpu-utilization",
      "event-tool-calls",
    ]);
    expect(toggleMetric(visible, "cpu-utilization", false)).toEqual(["event-tool-calls"]);
    expect(toggleMetric(new Set(), "cpu-utilization", true)).toEqual(["cpu-utilization"]);
  });

  it("moves the inspected sample with the keyboard", () => {
    expect(inspectKey("ArrowLeft", null, 3)).toBe(2);
    expect(inspectKey("ArrowLeft", 0, 3)).toBe(0);
    expect(inspectKey("ArrowRight", null, 3)).toBe(0);
    expect(inspectKey("ArrowRight", 2, 3)).toBe(2);
    expect(inspectKey("Home", 2, 3)).toBe(0);
    expect(inspectKey("End", 0, 3)).toBe(2);
    expect(inspectKey("Escape", 1, 3)).toBeNull();
    expect(inspectKey("a", 1, 3)).toBeUndefined();
    expect(inspectKey("Home", null, 0)).toBeUndefined();
  });
});

describe("panel text", () => {
  it("pretty-prints the snapshot and writes the event log oldest first", () => {
    expect(snapshotJson(null)).toBe("");
    expect(JSON.parse(snapshotJson(snapshot()))).toMatchObject({ window: "15m" });
    const at = new Date(2026, 10, 28, 19, 0, 2, 5).getTime();
    expect(logTimestamp(at)).toBe("2026-11-28 19:00:02.005");
    const text = eventLogText([event(2, at + 1_000, "turn_ended"), event(1, at, "tool_call")]);
    expect(text.split("\n")).toEqual([
      "2026-11-28 19:00:02.005  tool_call     claude/relay [running]  Read file",
      "2026-11-28 19:00:03.005  turn_ended    -",
    ]);
  });
});
