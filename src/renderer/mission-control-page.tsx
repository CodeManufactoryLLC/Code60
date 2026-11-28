import { Pause, Play } from "@carbon/icons-react";
import { Button, Checkbox, Dropdown, InlineNotification } from "@carbon/react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type ApplicationClient,
  MISSION_CONTROL_METRIC_IDS,
  MISSION_CONTROL_SAMPLE_INTERVAL_MS,
  MISSION_CONTROL_WINDOWS,
  type MissionControlMetricId,
  type MissionControlSnapshot,
  type MissionControlWindow,
} from "../bridge/index.js";
import {
  type ChartDimensions,
  computePlotGeometry,
  DEFAULT_CHART_DIMENSIONS,
  formatMetricValue,
  formatTooltipTimestamp,
  nearestBucketIndex,
  seriesColor,
} from "./mission-control-chart.js";
import { useDocumentVisible } from "./use-document-visible.js";

const WINDOW_LABELS: Record<MissionControlWindow, string> = {
  "30s": "Last 30s",
  "1m": "Last 1m",
  "2m": "Last 2m",
  "5m": "Last 5m",
  "15m": "Last 15m",
  "1h": "Last 1h",
  "24h": "Last 24h",
};

export function MissionControlPage({
  api,
  active,
}: {
  api: Pick<ApplicationClient, "missionControlSnapshot">;
  active: boolean;
}) {
  const visible = useDocumentVisible();
  const [windowRange, setWindowRange] = useState<MissionControlWindow>("15m");
  const [paused, setPaused] = useState(false);
  const [visibleMetrics, setVisibleMetrics] = useState<Set<MissionControlMetricId>>(
    () => new Set(MISSION_CONTROL_METRIC_IDS),
  );
  const [snapshot, setSnapshot] = useState<MissionControlSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inspectedIndex, setInspectedIndex] = useState<number | null>(null);
  const [dimensions, setDimensions] = useState<ChartDimensions>(DEFAULT_CHART_DIMENSIONS);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const requestSeq = useRef(0);
  const inFlight = useRef(false);

  const loadSnapshot = useCallback(
    async (targetWindow: MissionControlWindow, allowOverlap = false) => {
      if (!api.missionControlSnapshot) {
        setError("Mission Control telemetry is unavailable in this backend.");
        return;
      }
      if (!allowOverlap && inFlight.current) return;
      const seq = ++requestSeq.current;
      inFlight.current = true;
      setLoading(true);
      try {
        const next = await api.missionControlSnapshot({ window: targetWindow });
        if (seq !== requestSeq.current) return;
        setSnapshot(next);
        setError(null);
      } catch (cause) {
        if (seq !== requestSeq.current) return;
        setError(
          cause instanceof Error ? cause.message : "Could not load Mission Control telemetry.",
        );
      } finally {
        if (seq === requestSeq.current) {
          inFlight.current = false;
          setLoading(false);
        }
      }
    },
    [api],
  );

  // Immediate refresh whenever the page becomes active or the selected time window changes.
  useEffect(() => {
    if (!active) return;
    setInspectedIndex(null);
    void loadSnapshot(windowRange, true);
  }, [active, windowRange, loadSnapshot]);

  // Periodic live refresh while active, visible, and unpaused.
  useEffect(() => {
    if (!active || !visible || paused || !api.missionControlSnapshot) return;
    const intervalMs = Math.max(
      MISSION_CONTROL_SAMPLE_INTERVAL_MS,
      Math.min(5_000, snapshot?.bucketMs ?? 5_000),
    );
    const timer = setInterval(() => {
      void loadSnapshot(windowRange, false);
    }, intervalMs);
    return () => {
      clearInterval(timer);
    };
  }, [active, visible, paused, api, windowRange, snapshot?.bucketMs, loadSnapshot]);

  // Measure chart stage responsively without distorting SVG text labels.
  useEffect(() => {
    const element = stageRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const rect = element.getBoundingClientRect();
      const nextWidth = Math.max(320, Math.round(rect.width - 8));
      const nextHeight = Math.max(280, Math.round(rect.height - 12));
      setDimensions((prev) =>
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { width: nextWidth, height: nextHeight },
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const geometry = useMemo(() => {
    if (!snapshot) return null;
    return computePlotGeometry(snapshot, visibleMetrics, dimensions);
  }, [snapshot, visibleMetrics, dimensions]);

  const allSeries = snapshot?.series ?? [];
  const soloId = visibleMetrics.size === 1 ? [...visibleMetrics][0] : null;

  const setMetricVisible = (id: MissionControlMetricId, checked: boolean) => {
    setVisibleMetrics((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const toggleSoloMetric = (id: MissionControlMetricId) => {
    setVisibleMetrics((prev) => {
      if (prev.size === 1 && prev.has(id)) {
        return new Set(allSeries.map((entry) => entry.id));
      }
      return new Set([id]);
    });
  };

  const handlePointerMove = (event: PointerEvent<SVGSVGElement>) => {
    if (!geometry) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const localX = ((event.clientX - rect.left) / rect.width) * dimensions.width;
    const idx = nearestBucketIndex(localX, geometry);
    setInspectedIndex(idx);
  };

  const handleStageKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!snapshot || snapshot.timestamps.length === 0) return;
    const lastIndex = snapshot.timestamps.length - 1;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      setInspectedIndex((prev) => (prev === null ? lastIndex : Math.max(0, prev - 1)));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setInspectedIndex((prev) => (prev === null ? 0 : Math.min(lastIndex, prev + 1)));
    } else if (event.key === "Home") {
      event.preventDefault();
      setInspectedIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setInspectedIndex(lastIndex);
    } else if (event.key === "Escape") {
      setInspectedIndex(null);
    }
  };

  const clampedInspectedIndex =
    snapshot && inspectedIndex !== null && inspectedIndex < snapshot.timestamps.length
      ? inspectedIndex
      : null;

  const inspectedTimestamp =
    snapshot && clampedInspectedIndex !== null
      ? (snapshot.timestamps[clampedInspectedIndex] ?? null)
      : null;

  const inspectedX =
    geometry && clampedInspectedIndex !== null
      ? (geometry.xPositions[clampedInspectedIndex] ?? null)
      : null;

  const tooltipAlignRight =
    geometry !== null &&
    inspectedX !== null &&
    inspectedX > geometry.plotLeft + geometry.plotWidth * 0.62;

  const startedAtMs = snapshot ? Date.parse(snapshot.startedAt) : Number.NaN;
  const hasPreStartupSpan =
    snapshot !== null && Number.isFinite(startedAtMs) && startedAtMs > snapshot.windowStartMs;

  return (
    <main className="mission-control-page" aria-label="Mission Control">
      {error && (
        <div className="mission-control-notice">
          <InlineNotification
            kind="error"
            title="Telemetry error"
            subtitle={error}
            lowContrast
            hideCloseButton
          />
        </div>
      )}

      {snapshot?.usageUnavailable && (
        <div className="mission-control-notice">
          <InlineNotification
            kind="warning"
            title="Usage store unavailable"
            subtitle="Historical token estimates could not be read. Live CPU and running-agent sampling continues."
            lowContrast
            hideCloseButton
          />
        </div>
      )}

      <div className="mission-control-layout">
        <section
          className="mission-control-chart-panel"
          aria-label="Mission Control telemetry graph"
        >
          <div className="mission-control-chart-header">
            {geometry?.yAxisTitle && (
              <span className="mission-control-chart-scale">{geometry.yAxisTitle}</span>
            )}
            <div className="mission-control-controls">
              <Dropdown
                id="mission-control-window-select"
                className="mission-control-window-dropdown"
                size="sm"
                type="inline"
                titleText="Time window"
                hideLabel
                label={WINDOW_LABELS[windowRange]}
                items={[...MISSION_CONTROL_WINDOWS]}
                selectedItem={windowRange}
                itemToString={(item) => (item ? WINDOW_LABELS[item] : "")}
                onChange={({ selectedItem }) => {
                  if (selectedItem) setWindowRange(selectedItem);
                }}
              />

              <Button
                type="button"
                kind="ghost"
                size="sm"
                renderIcon={paused ? Play : Pause}
                onClick={() => setPaused((prev) => !prev)}
              >
                {paused ? "Resume" : "Pause"}
              </Button>
            </div>
          </div>

          <div
            ref={stageRef}
            className="mission-control-chart-stage"
            role="slider"
            aria-label="Inspect Mission Control telemetry timeline"
            aria-valuemin={0}
            aria-valuemax={Math.max(0, (snapshot?.timestamps.length ?? 1) - 1)}
            aria-valuenow={
              clampedInspectedIndex ?? Math.max(0, (snapshot?.timestamps.length ?? 1) - 1)
            }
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
                Enable at least one metric in the sidebar to display its trend line.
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
                    .join(", ")} over ${WINDOW_LABELS[windowRange]}`}
                  onPointerMove={handlePointerMove}
                  onPointerLeave={() => setInspectedIndex(null)}
                >
                  {/* Horizontal gridlines and Y-axis tick labels */}
                  {geometry.yTicks.map((tick) => (
                    <g key={`y-${tick.position}`}>
                      <line
                        x1={geometry.plotLeft}
                        y1={tick.position}
                        x2={geometry.plotRight}
                        y2={tick.position}
                        className="mission-control-gridline"
                      />
                      <text
                        x={geometry.plotLeft - 6}
                        y={tick.position + 4}
                        textAnchor="end"
                        className="mission-control-axis-label"
                      >
                        {tick.label}
                      </text>
                    </g>
                  ))}

                  {/* Base axis */}
                  <line
                    x1={geometry.plotLeft}
                    y1={geometry.plotBottom}
                    x2={geometry.plotRight}
                    y2={geometry.plotBottom}
                    className="mission-control-axis-line"
                  />

                  {/* X-axis timestamp ticks */}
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
                          idx === 0
                            ? "start"
                            : idx === geometry.xTicks.length - 1
                              ? "end"
                              : "middle"
                        }
                        className="mission-control-axis-label"
                      >
                        {tick.label}
                      </text>
                    </g>
                  ))}

                  {/* Subtle area fill when a single metric is isolated */}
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

                  {/* Plotted metric lines and isolated single-sample points */}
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

                  {/* Hover / keyboard inspection crosshair and highlighted sample dots */}
                  {clampedInspectedIndex !== null && inspectedX !== null && (
                    <g className="mission-control-inspection">
                      <line
                        x1={inspectedX}
                        y1={geometry.plotTop}
                        x2={inspectedX}
                        y2={geometry.plotBottom}
                        className="mission-control-crosshair"
                      />
                      {geometry.series.map((item) => {
                        const pt = item.pointsByIndex[clampedInspectedIndex];
                        if (!pt) return null;
                        return (
                          <circle
                            key={`active-${item.series.id}`}
                            cx={pt.x}
                            cy={pt.y}
                            r={4.5}
                            fill={item.color}
                            className="mission-control-point-dot"
                          />
                        );
                      })}
                    </g>
                  )}
                </svg>

                {clampedInspectedIndex !== null && inspectedTimestamp !== null && (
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
                        const raw = item.series.values[clampedInspectedIndex] ?? null;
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

        <aside className="mission-control-sidebar" aria-label="Tracked metrics">
          <div className="mission-control-sidebar-header">
            <span className="mission-control-sidebar-title">Metrics</span>
            {soloId && (
              <button
                type="button"
                className="mission-control-sidebar-reset"
                onClick={() => setVisibleMetrics(new Set(allSeries.map((entry) => entry.id)))}
              >
                Show all
              </button>
            )}
          </div>
          {(
            [
              { group: "overview", heading: null },
              { group: "events", heading: "Events" },
            ] as const
          ).map(({ group, heading }) => {
            const entries = allSeries
              .map((entry, index) => ({ entry, index }))
              .filter(({ entry }) => entry.group === group);
            if (entries.length === 0) return null;
            return (
              <div key={group} className="mission-control-metric-section">
                {heading && <div className="mission-control-sidebar-section-header">{heading}</div>}
                <ul className="mission-control-metric-list">
                  {entries.map(({ entry, index }) => {
                    const isVisible = visibleMetrics.has(entry.id);
                    const isSolo = soloId === entry.id;
                    const color = seriesColor(entry.id, index);
                    const rowStyle = { "--mc-swatch-color": color } as CSSProperties;
                    const peakText = formatMetricValue(entry.peak, entry.unit, "compact");
                    const primaryValue =
                      entry.group === "events" ? (entry.total ?? entry.latest) : entry.latest;
                    const subLabel =
                      entry.group === "events" ? `Peak ${peakText}/bucket` : `Peak ${peakText}`;

                    return (
                      <li
                        key={entry.id}
                        className="mission-control-metric-row"
                        data-metric={entry.id}
                        data-hidden={isVisible ? "false" : "true"}
                        style={rowStyle}
                      >
                        <Checkbox
                          id={`mc-metric-${entry.id}`}
                          className="mission-control-metric-checkbox"
                          labelText={`Toggle ${entry.label}`}
                          hideLabel
                          checked={isVisible}
                          onChange={(_event, { checked }) => setMetricVisible(entry.id, checked)}
                        />
                        <span className="mission-control-swatch" aria-hidden="true" />
                        <button
                          type="button"
                          className="mission-control-metric-label-button"
                          title={`${entry.label} — ${subLabel}. Click to ${isSolo ? "show all metrics" : "isolate on native axis"}.`}
                          onClick={() => toggleSoloMetric(entry.id)}
                        >
                          <span className="mission-control-metric-name">{entry.label}</span>
                          <span className="mission-control-metric-peak">{subLabel}</span>
                        </button>
                        <span className="mission-control-metric-value">
                          {formatMetricValue(primaryValue, entry.unit, "compact")}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </aside>
      </div>
    </main>
  );
}
