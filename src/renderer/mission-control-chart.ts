import type {
  MissionControlMetricId,
  MissionControlMetricSeries,
  MissionControlMetricUnit,
  MissionControlSnapshot,
  MissionControlWindow,
} from "../bridge/index.js";

export type ChartCurveStyle = "linear" | "monotone";

export const CHART_CURVE_STYLES: readonly ChartCurveStyle[] = ["linear", "monotone"];

export type ChartSmoothingMode = "none" | "sma" | "ema" | "ema-noisy";

export const CHART_SMOOTHING_MODES: readonly ChartSmoothingMode[] = [
  "none",
  "sma",
  "ema",
  "ema-noisy",
];

export interface ChartPlotOptions {
  curve?: ChartCurveStyle;
  smoothing?: ChartSmoothingMode;
}

export interface ChartDimensions {
  width: number;
  height: number;
}

interface ChartPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

interface PlottedPoint {
  index: number;
  x: number;
  y: number;
  value: number;
  rawValue: number;
}

interface PathSegment {
  startIndex: number;
  path: string;
}

interface PlottedSeries {
  series: MissionControlMetricSeries;
  color: string;
  dashArray?: string;
  domainMax: number;
  segments: PathSegment[];
  areaSegments: PathSegment[];
  isolatedPoints: PlottedPoint[];
  pointsByIndex: (PlottedPoint | null)[];
}

interface AxisTick {
  position: number;
  label: string;
}

interface PlotGeometry {
  mode: "normalized" | "native";
  padding: ChartPadding;
  plotLeft: number;
  plotRight: number;
  plotTop: number;
  plotBottom: number;
  plotWidth: number;
  plotHeight: number;
  yAxisTitle: string;
  yTicks: AxisTick[];
  xTicks: AxisTick[];
  series: PlottedSeries[];
  xPositions: number[];
}

export const DEFAULT_CHART_DIMENSIONS: ChartDimensions = {
  width: 960,
  height: 440,
};

const SERIES_STYLE: Record<MissionControlMetricId, { color: string; dashArray?: string }> = {
  "estimated-token-spend": { color: "var(--mc-series-tokens, #0f62fe)" },
  "cpu-utilization": { color: "var(--mc-series-cpu, #009d9a)" },
  "disk-space": { color: "var(--mc-series-disk, #ee5396)" },
  "running-agents": { color: "var(--mc-series-agents, #8a3ffc)" },
  "working-agents": { color: "var(--mc-series-working, #198038)" },
  "event-tool-calls": { color: "var(--mc-series-tool-calls, #ff832b)" },
  "event-thoughts": { color: "var(--mc-series-thoughts, #1192e8)" },
  "event-acp-payloads": { color: "var(--mc-series-acp-payloads, #9f1853)" },
  "event-turns-started": { color: "var(--mc-series-turns-started, #005d5d)" },
  "event-turns-ended": { color: "var(--mc-series-turns-ended, #b28600)" },
};

const COUNT_LABELS: Partial<Record<MissionControlMetricId, { singular: string; plural: string }>> =
  {
    "running-agents": { singular: "agent", plural: "agents" },
    "working-agents": { singular: "agent", plural: "agents" },
    "event-tool-calls": { singular: "tool call", plural: "tool calls" },
    "event-thoughts": { singular: "thought", plural: "thoughts" },
    "event-acp-payloads": { singular: "payload", plural: "payloads" },
    "event-turns-started": { singular: "turn started", plural: "turns started" },
    "event-turns-ended": { singular: "turn ended", plural: "turns ended" },
  };

const FALLBACK_COLORS = [
  "var(--mc-series-tokens, #0f62fe)",
  "var(--mc-series-cpu, #009d9a)",
  "var(--mc-series-agents, #8a3ffc)",
  "#fa4d56",
  "#f1c21b",
  "#42be65",
];

export function seriesColor(id: MissionControlMetricId, index: number): string {
  return SERIES_STYLE[id]?.color ?? FALLBACK_COLORS[index % FALLBACK_COLORS.length] ?? "#0f62fe";
}

/**
 * Computes a clean, human-readable upper bound for auto-scaled axes so flatlines
 * stay grounded at 0 and curves retain gentle headroom.
 */
export function niceDomainMax(peak: number | null, unit: MissionControlMetricUnit): number {
  if (unit === "percent") return 100;
  const floor = unit === "count" ? 4 : 100;
  if (peak === null || !Number.isFinite(peak) || peak <= 0) return floor;
  const target = peak * 1.1;
  if (target <= floor) return floor;
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const normalized = target / magnitude;
  const step =
    normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10;
  const value = step * magnitude;
  return unit === "count" ? Math.max(floor, Math.ceil(value)) : value;
}

export function formatMetricValue(
  value: number | null,
  unit: MissionControlMetricUnit,
  mode: "exact" | "compact" | "axis" = "exact",
  metricId?: MissionControlMetricId,
): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (unit === "percent") {
    return mode === "axis" ? `${Math.round(value)}%` : `${value.toFixed(1)}%`;
  }
  if (unit === "count") {
    const rounded = Math.round(value);
    if (mode === "exact") {
      const noun = (metricId ? COUNT_LABELS[metricId] : undefined) ?? {
        singular: "agent",
        plural: "agents",
      };
      return `${rounded.toLocaleString("en-US")} ${rounded === 1 ? noun.singular : noun.plural}`;
    }
    return rounded.toLocaleString("en-US");
  }
  if (mode === "exact") {
    return `${Math.round(value).toLocaleString("en-US")} tok`;
  }
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)}B`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(abs >= 100_000 ? 0 : 1)}K`;
  return Math.round(value).toLocaleString("en-US");
}

const AXIS_TIME_WITH_SECONDS = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  hour12: true,
});

const AXIS_TIME_SHORT = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

const AXIS_TIME_DAY = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

const TOOLTIP_TIME_DAY = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  hour12: true,
});

function formatAxisTimestamp(ms: number, window: MissionControlWindow): string {
  const date = new Date(ms);
  if (
    window === "30s" ||
    window === "1m" ||
    window === "2m" ||
    window === "5m" ||
    window === "15m"
  ) {
    return AXIS_TIME_WITH_SECONDS.format(date);
  }
  if (window === "1h") return AXIS_TIME_SHORT.format(date);
  return AXIS_TIME_DAY.format(date);
}

export function formatTooltipTimestamp(ms: number, window: MissionControlWindow): string {
  const date = new Date(ms);
  if (window === "24h") return TOOLTIP_TIME_DAY.format(date);
  return AXIS_TIME_WITH_SECONDS.format(date);
}

function roundCoord(value: number): number {
  return Math.round(value * 100) / 100;
}

const SMA_WINDOW = 3;
const EMA_ALPHA = 0.35;

/** Identifies high-frequency metrics targeted by the "EMA (noisy metrics only)" setting. */
function isNoisySeries(entry: Pick<MissionControlMetricSeries, "id" | "group">): boolean {
  return entry.group === "events" || entry.id === "cpu-utilization";
}

/**
 * Applies optional causal signal smoothing across contiguous non-null runs,
 * preserving null gaps (pre-startup or sleep intervals) without bridging them.
 */
export function smoothSeriesValues(
  values: readonly (number | null)[],
  mode: Exclude<ChartSmoothingMode, "ema-noisy">,
): (number | null)[] {
  if (mode === "none") return [...values];
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (mode === "sma") {
    const windowBuf: number[] = [];
    for (let i = 0; i < values.length; i++) {
      const raw = values[i] ?? null;
      if (raw === null || !Number.isFinite(raw)) {
        windowBuf.length = 0;
        out[i] = null;
        continue;
      }
      windowBuf.push(raw);
      if (windowBuf.length > SMA_WINDOW) windowBuf.shift();
      let sum = 0;
      for (const sample of windowBuf) sum += sample;
      out[i] = sum / windowBuf.length;
    }
    return out;
  }

  let ema: number | null = null;
  for (let i = 0; i < values.length; i++) {
    const raw = values[i] ?? null;
    if (raw === null || !Number.isFinite(raw)) {
      ema = null;
      out[i] = null;
      continue;
    }
    ema = ema === null ? raw : EMA_ALPHA * raw + (1 - EMA_ALPHA) * ema;
    out[i] = ema;
  }
  return out;
}

/**
 * Builds an SVG path string for a contiguous run of points using either straight
 * line segments or Fritsch–Carlson monotone cubic Hermite splines (which pass
 * through every sample without overshooting zero baselines or local peaks).
 */
function buildRunPath(run: readonly PlottedPoint[], curve: ChartCurveStyle): string {
  const first = run[0];
  if (!first) return "";
  if (curve === "linear" || run.length <= 2) {
    return run.map((pt, idx) => `${idx === 0 ? "M" : "L"} ${pt.x} ${pt.y}`).join(" ");
  }

  const n = run.length;
  const slopes: number[] = new Array(n - 1).fill(0);
  const dx: number[] = new Array(n - 1).fill(0);
  for (let i = 0; i < n - 1; i++) {
    const p0 = run[i];
    const p1 = run[i + 1];
    if (!p0 || !p1) continue;
    const h = p1.x - p0.x;
    dx[i] = h;
    slopes[i] = h !== 0 ? (p1.y - p0.y) / h : 0;
  }

  const tangents: number[] = new Array(n).fill(0);
  tangents[0] = slopes[0] ?? 0;
  tangents[n - 1] = slopes[n - 2] ?? 0;
  for (let i = 1; i < n - 1; i++) {
    const prev = slopes[i - 1] ?? 0;
    const next = slopes[i] ?? 0;
    if (prev === 0 || next === 0 || prev * next <= 0) {
      tangents[i] = 0;
    } else {
      tangents[i] = (prev + next) / 2;
    }
  }

  for (let i = 0; i < n - 1; i++) {
    const d = slopes[i] ?? 0;
    if (d === 0) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
      continue;
    }
    const alpha = (tangents[i] ?? 0) / d;
    const beta = (tangents[i + 1] ?? 0) / d;
    const magnitudeSq = alpha * alpha + beta * beta;
    if (magnitudeSq > 9) {
      const tau = 3 / Math.sqrt(magnitudeSq);
      tangents[i] = tau * alpha * d;
      tangents[i + 1] = tau * beta * d;
    }
  }

  const parts: string[] = [`M ${first.x} ${first.y}`];
  for (let i = 0; i < n - 1; i++) {
    const p0 = run[i];
    const p1 = run[i + 1];
    if (!p0 || !p1) continue;
    const h = dx[i] ?? 0;
    const m0 = tangents[i] ?? 0;
    const m1 = tangents[i + 1] ?? 0;
    const cx1 = roundCoord(p0.x + h / 3);
    const cy1 = roundCoord(p0.y + (m0 * h) / 3);
    const cx2 = roundCoord(p1.x - h / 3);
    const cy2 = roundCoord(p1.y - (m1 * h) / 3);
    parts.push(`C ${cx1} ${cy1}, ${cx2} ${cy2}, ${p1.x} ${p1.y}`);
  }
  return parts.join(" ");
}

export function computePlotGeometry(
  snapshot: MissionControlSnapshot,
  visibleIds: ReadonlySet<MissionControlMetricId>,
  dimensions: ChartDimensions = DEFAULT_CHART_DIMENSIONS,
  options: ChartPlotOptions = {},
): PlotGeometry {
  const curve: ChartCurveStyle = options.curve ?? "linear";
  const smoothing: ChartSmoothingMode = options.smoothing ?? "none";
  const width = Math.max(320, dimensions.width);
  const height = Math.max(160, dimensions.height);
  const visibleSeries = snapshot.series.filter((entry) => visibleIds.has(entry.id));
  const soloSeries = visibleSeries.length === 1 ? visibleSeries[0] : null;
  const mode: "normalized" | "native" = soloSeries ? "native" : "normalized";

  const padding: ChartPadding = {
    top: 20,
    right: 12,
    bottom: 38,
    left: mode === "native" && soloSeries?.unit === "tokens" ? 36 : 30,
  };
  const plotLeft = padding.left;
  const plotRight = width - padding.right;
  const plotTop = padding.top;
  const plotBottom = height - padding.bottom;
  const plotWidth = Math.max(1, plotRight - plotLeft);
  const plotHeight = Math.max(1, plotBottom - plotTop);

  const count = snapshot.timestamps.length;
  const xPositions = snapshot.timestamps.map((_, index) => {
    if (count <= 1) return roundCoord(plotLeft + plotWidth / 2);
    return roundCoord(plotLeft + (index / (count - 1)) * plotWidth);
  });

  const yTickFractions = [0, 0.25, 0.5, 0.75, 1];
  const soloDomainMax = soloSeries
    ? soloSeries.scaleMode === "percent"
      ? 100
      : niceDomainMax(soloSeries.peak, soloSeries.unit)
    : 100;

  const yTicks: AxisTick[] = yTickFractions.map((fraction) => {
    const position = roundCoord(plotBottom - fraction * plotHeight);
    if (mode === "native" && soloSeries) {
      const value = soloDomainMax * fraction;
      return {
        position,
        label: formatMetricValue(value, soloSeries.unit, "axis"),
      };
    }
    return {
      position,
      label: `${Math.round(fraction * 100)}%`,
    };
  });

  const desiredXTicks = width < 560 ? 4 : width < 820 ? 5 : 6;
  const xTicks: AxisTick[] = [];
  if (count > 0) {
    const tickCount = Math.min(desiredXTicks, count);
    const seen = new Set<number>();
    for (let i = 0; i < tickCount; i++) {
      const idx = tickCount === 1 ? 0 : Math.round((i / (tickCount - 1)) * (count - 1));
      if (seen.has(idx)) continue;
      seen.add(idx);
      const ts = snapshot.timestamps[idx];
      const pos = xPositions[idx];
      if (ts !== undefined && pos !== undefined) {
        xTicks.push({
          position: pos,
          label: formatAxisTimestamp(ts, snapshot.window),
        });
      }
    }
  }

  const series: PlottedSeries[] = visibleSeries.map((entry, visibleIndex) => {
    const domainMax = entry.scaleMode === "percent" ? 100 : niceDomainMax(entry.peak, entry.unit);
    const effectiveSmoothing: Exclude<ChartSmoothingMode, "ema-noisy"> =
      smoothing === "ema-noisy" ? (isNoisySeries(entry) ? "ema" : "none") : smoothing;
    const smoothedValues = smoothSeriesValues(entry.values, effectiveSmoothing);
    const pointsByIndex: (PlottedPoint | null)[] = new Array(count).fill(null);
    const segments: PathSegment[] = [];
    const areaSegments: PathSegment[] = [];
    const isolatedPoints: PlottedPoint[] = [];

    let currentRun: PlottedPoint[] = [];
    const flushRun = () => {
      if (currentRun.length === 1) {
        const only = currentRun[0];
        if (only) isolatedPoints.push(only);
      } else if (currentRun.length >= 2) {
        const first = currentRun[0];
        const last = currentRun[currentRun.length - 1];
        if (first && last) {
          const linePath = buildRunPath(currentRun, curve);
          segments.push({ startIndex: first.index, path: linePath });
          areaSegments.push({
            startIndex: first.index,
            path: `${linePath} L ${last.x} ${roundCoord(plotBottom)} L ${first.x} ${roundCoord(plotBottom)} Z`,
          });
        }
      }
      currentRun = [];
    };

    for (let i = 0; i < count; i++) {
      const raw = entry.values[i] ?? null;
      const plotted = smoothedValues[i] ?? null;
      if (raw === null || !Number.isFinite(raw) || plotted === null || !Number.isFinite(plotted)) {
        flushRun();
        continue;
      }
      const normalized = domainMax > 0 ? Math.max(0, Math.min(1, plotted / domainMax)) : 0;
      const x = xPositions[i] ?? plotLeft;
      const y = roundCoord(plotBottom - normalized * plotHeight);
      const pt: PlottedPoint = { index: i, x, y, value: plotted, rawValue: raw };
      pointsByIndex[i] = pt;
      currentRun.push(pt);
    }
    flushRun();

    const style = SERIES_STYLE[entry.id];
    return {
      series: entry,
      color: seriesColor(entry.id, visibleIndex),
      ...(style?.dashArray ? { dashArray: style.dashArray } : {}),
      domainMax,
      segments,
      areaSegments,
      isolatedPoints,
      pointsByIndex,
    };
  });

  const yAxisTitle = mode === "native" && soloSeries ? soloSeries.label : "";

  return {
    mode,
    padding,
    plotLeft,
    plotRight,
    plotTop,
    plotBottom,
    plotWidth,
    plotHeight,
    yAxisTitle,
    yTicks,
    xTicks,
    series,
    xPositions,
  };
}

/** Finds the nearest bucket index for a pointer x coordinate inside the SVG. */
export function nearestBucketIndex(
  x: number,
  geometry: Pick<PlotGeometry, "plotLeft" | "plotWidth" | "xPositions">,
): number | null {
  const count = geometry.xPositions.length;
  if (count === 0) return null;
  if (count === 1) return 0;
  const clamped = Math.max(geometry.plotLeft, Math.min(geometry.plotLeft + geometry.plotWidth, x));
  const ratio = (clamped - geometry.plotLeft) / geometry.plotWidth;
  return Math.max(0, Math.min(count - 1, Math.round(ratio * (count - 1))));
}
