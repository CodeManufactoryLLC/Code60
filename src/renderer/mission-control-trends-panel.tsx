import { Settings } from "@carbon/icons-react";
import { Button, Checkbox, Dropdown, RadioButton, RadioButtonGroup } from "@carbon/react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  MISSION_CONTROL_METRIC_IDS,
  MISSION_CONTROL_WINDOWS,
  type MissionControlMetricId,
  type MissionControlMetricSeries,
  type MissionControlSnapshot,
  type MissionControlWindow,
} from "../bridge/index.js";
import {
  type ChartCurveStyle,
  type ChartDimensions,
  type ChartSmoothingMode,
  computePlotGeometry,
  DEFAULT_CHART_DIMENSIONS,
  formatMetricValue,
  formatTooltipTimestamp,
  nearestBucketIndex,
  seriesColor,
} from "./mission-control-chart.js";
import type { PanelConfig } from "./mission-control-layout.js";

export const WINDOW_LABELS: Record<MissionControlWindow, string> = {
  "30s": "Last 30s",
  "1m": "Last 1m",
  "2m": "Last 2m",
  "5m": "Last 5m",
  "15m": "Last 15m",
  "1h": "Last 1h",
  "24h": "Last 24h",
};

const CURVE_OPTIONS: readonly { value: ChartCurveStyle; label: string }[] = [
  { value: "linear", label: "Straight" },
  { value: "monotone", label: "Monotone curve" },
];

const SMOOTHING_OPTIONS: readonly { value: ChartSmoothingMode; label: string }[] = [
  { value: "none", label: "Off (raw)" },
  { value: "sma", label: "Moving average (3)" },
  { value: "ema", label: "EMA (all metrics)" },
  { value: "ema-noisy", label: "EMA (noisy metrics only)" },
];

/** The chart settings a Trends panel's config resolves to. */
export function trendsSettings(config: PanelConfig | undefined): {
  curve: ChartCurveStyle;
  smoothing: ChartSmoothingMode;
  metrics: Set<MissionControlMetricId>;
  customized: boolean;
} {
  const curve = config?.curve ?? "linear";
  const smoothing = config?.smoothing ?? "none";
  const metrics = new Set(config?.metrics ?? MISSION_CONTROL_METRIC_IDS);
  return {
    curve,
    smoothing,
    metrics,
    customized:
      curve !== "linear" ||
      smoothing !== "none" ||
      metrics.size !== MISSION_CONTROL_METRIC_IDS.length,
  };
}

/** Clicking a metric isolates it on its native axis; clicking the isolated one shows all again. */
export function toggleSolo(
  visible: ReadonlySet<MissionControlMetricId>,
  id: MissionControlMetricId,
  all: readonly MissionControlMetricSeries[],
): MissionControlMetricId[] {
  if (visible.size === 1 && visible.has(id)) return all.map((entry) => entry.id);
  return [id];
}

export function toggleMetric(
  visible: ReadonlySet<MissionControlMetricId>,
  id: MissionControlMetricId,
  checked: boolean,
): MissionControlMetricId[] {
  const next = new Set(visible);
  if (checked) next.add(id);
  else next.delete(id);
  return MISSION_CONTROL_METRIC_IDS.filter((metric) => next.has(metric));
}

/** The inspected bucket after a key press on the chart, or undefined when the key is not used. */
export function inspectKey(
  key: string,
  current: number | null,
  count: number,
): number | null | undefined {
  if (count === 0) return undefined;
  const last = count - 1;
  if (key === "ArrowLeft") return current === null ? last : Math.max(0, current - 1);
  if (key === "ArrowRight") return current === null ? 0 : Math.min(last, current + 1);
  if (key === "Home") return 0;
  if (key === "End") return last;
  if (key === "Escape") return null;
  return undefined;
}

export function MissionControlTrendsPanel({
  panelId,
  snapshot,
  loading,
  config,
  window,
  onConfigChange,
}: {
  panelId: string;
  snapshot: MissionControlSnapshot | null;
  loading: boolean;
  config: PanelConfig | undefined;
  window: MissionControlWindow;
  onConfigChange: (patch: PanelConfig) => void;
}) {
  const { curve, smoothing, metrics, customized } = useMemo(() => trendsSettings(config), [config]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [inspectedIndex, setInspectedIndex] = useState<number | null>(null);
  const [dimensions, setDimensions] = useState<ChartDimensions>(DEFAULT_CHART_DIMENSIONS);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const settingsRef = useRef<HTMLDivElement | null>(null);
  const settingsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const settingsId = `${panelId}-settings`;

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new window starts a fresh inspection.
  useEffect(() => setInspectedIndex(null), [window]);

  useEffect(() => {
    if (!settingsOpen) return;
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (!settingsRef.current?.contains(event.target as Node)) setSettingsOpen(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setSettingsOpen(false);
      settingsTriggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [settingsOpen]);

  // Measure the stage responsively without distorting SVG text labels.
  useEffect(() => {
    const element = stageRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const rect = element.getBoundingClientRect();
      const width = Math.max(200, Math.round(rect.width - 8));
      const height = Math.max(120, Math.round(rect.height - 8));
      setDimensions((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height },
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const geometry = useMemo(
    () =>
      snapshot ? computePlotGeometry(snapshot, metrics, dimensions, { curve, smoothing }) : null,
    [snapshot, metrics, dimensions, curve, smoothing],
  );

  const allSeries = snapshot?.series ?? [];
  const soloId = metrics.size === 1 ? [...metrics][0] : null;
  const count = snapshot?.timestamps.length ?? 0;
  const inspected = inspectedIndex !== null && inspectedIndex < count ? inspectedIndex : null;
  const inspectedTimestamp =
    snapshot && inspected !== null ? (snapshot.timestamps[inspected] ?? null) : null;
  const inspectedX =
    geometry && inspected !== null ? (geometry.xPositions[inspected] ?? null) : null;
  const tooltipAlignRight =
    geometry !== null &&
    inspectedX !== null &&
    inspectedX > geometry.plotLeft + geometry.plotWidth * 0.62;
  const startedAtMs = snapshot ? Date.parse(snapshot.startedAt) : Number.NaN;
  const hasPreStartupSpan =
    snapshot !== null && Number.isFinite(startedAtMs) && startedAtMs > snapshot.windowStartMs;

  const handlePointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!geometry || rect.width <= 0) return;
    setInspectedIndex(
      nearestBucketIndex(((event.clientX - rect.left) / rect.width) * dimensions.width, geometry),
    );
  };

  const handleStageKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = inspectKey(event.key, inspected, count);
    if (next === undefined) return;
    if (event.key !== "Escape") event.preventDefault();
    setInspectedIndex(next);
  };

  return (
    <section className="mission-control-graph-pane" aria-label="Mission Control telemetry graph">
      <div className="mission-control-graph-header">
        <span className="mission-control-chart-scale">{geometry?.yAxisTitle ?? ""}</span>
        <div className="mission-control-graph-controls">
          <Dropdown
            id={`${panelId}-window`}
            className="mission-control-window-dropdown"
            size="sm"
            type="inline"
            titleText="Time window"
            hideLabel
            label={WINDOW_LABELS[window]}
            items={[...MISSION_CONTROL_WINDOWS]}
            selectedItem={window}
            itemToString={(item) => (item ? WINDOW_LABELS[item] : "")}
            onChange={({ selectedItem }) =>
              selectedItem && onConfigChange({ window: selectedItem })
            }
          />
          <div className="mission-control-settings-anchor" ref={settingsRef}>
            <Button
              ref={settingsTriggerRef}
              id={`${panelId}-settings-trigger`}
              type="button"
              kind="ghost"
              size="sm"
              className="mission-control-settings-trigger"
              data-customized={customized ? "true" : "false"}
              renderIcon={Settings}
              aria-haspopup="dialog"
              aria-expanded={settingsOpen}
              aria-controls={settingsId}
              onClick={() => setSettingsOpen((open) => !open)}
            >
              Settings
            </Button>
            {settingsOpen && (
              <div
                id={settingsId}
                className="mission-control-settings-popover"
                role="dialog"
                aria-label="Chart settings"
              >
                <div className="mission-control-settings-header">
                  <span className="mission-control-settings-title">Chart settings</span>
                  {customized && (
                    <button
                      type="button"
                      className="mission-control-sidebar-reset"
                      onClick={() =>
                        onConfigChange({
                          curve: "linear",
                          smoothing: "none",
                          metrics: [...MISSION_CONTROL_METRIC_IDS],
                        })
                      }
                    >
                      Reset
                    </button>
                  )}
                </div>
                <div className="mission-control-settings-body">
                  <div className="mission-control-settings-options">
                    <RadioButtonGroup
                      name={`${panelId}-curve`}
                      legendText="Line style"
                      orientation="vertical"
                      valueSelected={curve}
                      onChange={(value) => onConfigChange({ curve: value as ChartCurveStyle })}
                    >
                      {CURVE_OPTIONS.map((option) => (
                        <RadioButton
                          key={option.value}
                          id={`${panelId}-curve-${option.value}`}
                          value={option.value}
                          labelText={option.label}
                        />
                      ))}
                    </RadioButtonGroup>
                    <RadioButtonGroup
                      name={`${panelId}-smoothing`}
                      legendText="Data smoothing"
                      orientation="vertical"
                      valueSelected={smoothing}
                      onChange={(value) =>
                        onConfigChange({ smoothing: value as ChartSmoothingMode })
                      }
                    >
                      {SMOOTHING_OPTIONS.map((option) => (
                        <RadioButton
                          key={option.value}
                          id={`${panelId}-smoothing-${option.value}`}
                          value={option.value}
                          labelText={option.label}
                        />
                      ))}
                    </RadioButtonGroup>
                  </div>
                  {allSeries.length > 0 && (
                    <section
                      className="mission-control-settings-series"
                      aria-label="Tracked metrics"
                    >
                      {(
                        [
                          { group: "overview", heading: "Metrics" },
                          { group: "events", heading: "Events" },
                        ] as const
                      ).map(({ group, heading }) => {
                        const entries = allSeries
                          .map((entry, index) => ({ entry, index }))
                          .filter(({ entry }) => entry.group === group);
                        if (entries.length === 0) return null;
                        return (
                          <div key={group} className="mission-control-metric-section">
                            <div className="mission-control-sidebar-section-header">
                              <span>{heading}</span>
                              {group === "overview" && soloId && (
                                <button
                                  type="button"
                                  className="mission-control-sidebar-reset"
                                  onClick={() =>
                                    onConfigChange({ metrics: allSeries.map((entry) => entry.id) })
                                  }
                                >
                                  Show all
                                </button>
                              )}
                            </div>
                            <ul className="mission-control-metric-list">
                              {entries.map(({ entry, index }) => (
                                <MetricRow
                                  key={entry.id}
                                  panelId={panelId}
                                  entry={entry}
                                  color={seriesColor(entry.id, index)}
                                  visible={metrics.has(entry.id)}
                                  solo={soloId === entry.id}
                                  onToggle={(checked) =>
                                    onConfigChange({
                                      metrics: toggleMetric(metrics, entry.id, checked),
                                    })
                                  }
                                  onSolo={() =>
                                    onConfigChange({
                                      metrics: toggleSolo(metrics, entry.id, allSeries),
                                    })
                                  }
                                />
                              ))}
                            </ul>
                          </div>
                        );
                      })}
                    </section>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      <div
        ref={stageRef}
        className="mission-control-chart-stage"
        role="slider"
        aria-label="Inspect Mission Control telemetry timeline"
        aria-valuemin={0}
        aria-valuemax={Math.max(0, count - 1)}
        aria-valuenow={inspected ?? Math.max(0, count - 1)}
        aria-valuetext={
          inspectedTimestamp !== null && snapshot
            ? formatTooltipTimestamp(inspectedTimestamp, snapshot.window)
            : "Latest sample"
        }
        tabIndex={0}
        onKeyDown={handleStageKeyDown}
        onBlur={() => setInspectedIndex(null)}
      >
        {!snapshot || !geometry ? (
          <div className="mission-control-empty">
            {loading ? "Loading live telemetry…" : "Waiting for telemetry samples…"}
          </div>
        ) : geometry.series.length === 0 ? (
          <div className="mission-control-empty">
            Enable at least one metric in Settings to display its trend line.
          </div>
        ) : (
          <>
            <svg
              className="mission-control-svg"
              viewBox={`0 0 ${dimensions.width} ${dimensions.height}`}
              preserveAspectRatio="none"
              role="img"
              aria-label={`Line chart showing ${geometry.series
                .map(
                  (item) =>
                    `${item.series.label} (${formatMetricValue(
                      item.series.group === "events"
                        ? (item.series.total ?? item.series.latest)
                        : item.series.latest,
                      item.series.unit,
                      "exact",
                      item.series.id,
                    )})`,
                )
                .join(", ")} over ${WINDOW_LABELS[window]}`}
              onPointerMove={handlePointerMove}
              onPointerLeave={() => setInspectedIndex(null)}
            >
              {geometry.yGridlines.map((position) => (
                <line
                  key={`y-${position}`}
                  x1={geometry.plotLeft}
                  y1={position}
                  x2={geometry.plotRight}
                  y2={position}
                  className="mission-control-gridline"
                />
              ))}
              <line
                x1={geometry.plotLeft}
                y1={geometry.plotBottom}
                x2={geometry.plotRight}
                y2={geometry.plotBottom}
                className="mission-control-axis-line"
              />
              {geometry.xTicks.map((tick, idx) => (
                <g key={`x-${tick.position}`}>
                  <line
                    x1={tick.position}
                    y1={geometry.plotBottom}
                    x2={tick.position}
                    y2={geometry.plotBottom + 5}
                    className="mission-control-axis-line"
                  />
                  <text
                    x={tick.position}
                    y={geometry.plotBottom + 20}
                    textAnchor={
                      idx === 0 ? "start" : idx === geometry.xTicks.length - 1 ? "end" : "middle"
                    }
                    className="mission-control-axis-label"
                  >
                    {tick.label}
                  </text>
                </g>
              ))}
              {geometry.mode === "native" &&
                geometry.series.map((item) =>
                  item.areaSegments.map((segment) => (
                    <path
                      key={`area-${item.series.id}-${segment.startIndex}`}
                      d={segment.path}
                      fill={item.color}
                      className="mission-control-area"
                    />
                  )),
                )}
              {geometry.series.map((item) => (
                <g key={`series-${item.series.id}`} data-series={item.series.id}>
                  {item.segments.map((segment) => (
                    <path
                      key={`line-${item.series.id}-${segment.startIndex}`}
                      d={segment.path}
                      stroke={item.color}
                      strokeDasharray={item.dashArray}
                      className="mission-control-line"
                    />
                  ))}
                  {item.isolatedPoints.map((pt) => (
                    <circle
                      key={`dot-${item.series.id}-${pt.index}`}
                      cx={pt.x}
                      cy={pt.y}
                      r={3.5}
                      fill={item.color}
                      className="mission-control-point-dot"
                    />
                  ))}
                </g>
              ))}
              {inspected !== null && inspectedX !== null && (
                <g className="mission-control-inspection">
                  <line
                    x1={inspectedX}
                    y1={geometry.plotTop}
                    x2={inspectedX}
                    y2={geometry.plotBottom}
                    className="mission-control-crosshair"
                  />
                  {geometry.series.map((item) => {
                    const pt = item.pointsByIndex[inspected];
                    return pt ? (
                      <circle
                        key={`active-${item.series.id}`}
                        cx={pt.x}
                        cy={pt.y}
                        r={4.5}
                        fill={item.color}
                        className="mission-control-point-dot"
                      />
                    ) : null;
                  })}
                </g>
              )}
            </svg>
            {inspected !== null && inspectedTimestamp !== null && (
              <div
                className="mission-control-tooltip"
                role="status"
                style={
                  tooltipAlignRight
                    ? { right: `${Math.max(16, dimensions.width - (inspectedX ?? 0) + 16)}px` }
                    : { left: `${Math.max(16, (inspectedX ?? 0) + 16)}px` }
                }
              >
                <div className="mission-control-tooltip-time">
                  {formatTooltipTimestamp(inspectedTimestamp, snapshot.window)}
                </div>
                <div className="mission-control-tooltip-rows">
                  {geometry.series.map((item) => {
                    const raw = item.series.values[inspected] ?? null;
                    const pt = item.pointsByIndex[inspected] ?? null;
                    const showSmoothed =
                      smoothing !== "none" &&
                      raw !== null &&
                      pt !== null &&
                      Math.abs(pt.value - raw) > 0.05;
                    const smoothedLabel =
                      pt === null
                        ? null
                        : item.series.unit === "count"
                          ? pt.value.toFixed(1)
                          : formatMetricValue(
                              pt.value,
                              item.series.unit,
                              "compact",
                              item.series.id,
                            );
                    return (
                      <div key={item.series.id} className="mission-control-tooltip-row">
                        <span className="mission-control-tooltip-label">
                          <span
                            className="mission-control-swatch"
                            style={{ "--mc-swatch-color": item.color } as CSSProperties}
                            aria-hidden="true"
                          />
                          <span>{item.series.shortLabel}</span>
                        </span>
                        <span className="mission-control-tooltip-value">
                          {raw === null
                            ? "Not sampled"
                            : formatMetricValue(raw, item.series.unit, "exact", item.series.id)}
                          {showSmoothed && smoothedLabel !== null && (
                            <span className="mission-control-tooltip-smoothed">
                              {" "}
                              ({smoothing === "sma" ? "avg" : "EMA"} {smoothedLabel})
                            </span>
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        )}
      </div>
      {hasPreStartupSpan && (
        <div className="mission-control-chart-footer">
          Live host and agent sampling began at{" "}
          {formatTooltipTimestamp(startedAtMs, snapshot.window)}. Earlier intervals display
          historical token spend only.
        </div>
      )}
    </section>
  );
}

function MetricRow({
  panelId,
  entry,
  color,
  visible,
  solo,
  onToggle,
  onSolo,
}: {
  panelId: string;
  entry: MissionControlMetricSeries;
  color: string;
  visible: boolean;
  solo: boolean;
  onToggle: (checked: boolean) => void;
  onSolo: () => void;
}) {
  const peakText = formatMetricValue(entry.peak, entry.unit, "compact");
  const primaryValue = entry.group === "events" ? (entry.total ?? entry.latest) : entry.latest;
  const subLabel = entry.group === "events" ? `Peak ${peakText}/bucket` : `Peak ${peakText}`;
  return (
    <li
      className="mission-control-metric-row"
      data-metric={entry.id}
      data-hidden={visible ? "false" : "true"}
      style={{ "--mc-swatch-color": color } as CSSProperties}
    >
      <Checkbox
        id={`${panelId}-metric-${entry.id}`}
        className="mission-control-metric-checkbox"
        labelText={`Toggle ${entry.label}`}
        hideLabel
        checked={visible}
        onChange={(_event, { checked }) => onToggle(checked)}
      />
      <span className="mission-control-swatch" aria-hidden="true" />
      <button
        type="button"
        className="mission-control-metric-label-button"
        title={`${entry.label}: ${subLabel}. Click to ${solo ? "show all metrics" : "isolate on native axis"}.`}
        onClick={onSolo}
      >
        <span className="mission-control-metric-name">{entry.label}</span>
        <span className="mission-control-metric-peak">{subLabel}</span>
      </button>
      <span className="mission-control-metric-value">
        {formatMetricValue(primaryValue, entry.unit, "compact")}
      </span>
    </li>
  );
}
