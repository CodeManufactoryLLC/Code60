import type {
  MissionControlMetricId,
  MissionControlMetricSeries,
  MissionControlMetricUnit,
  MissionControlSnapshot,
  MissionControlWindow,
} from "../bridge/index.js";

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

export function computePlotGeometry(
  snapshot: MissionControlSnapshot,
  visibleIds: ReadonlySet<MissionControlMetricId>,
  dimensions: ChartDimensions = DEFAULT_CHART_DIMENSIONS,
): PlotGeometry {
  const width = Math.max(320, dimensions.width);
  const height = Math.max(240, dimensions.height);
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
          const linePath = currentRun
            .map((pt, idx) => `${idx === 0 ? "M" : "L"} ${pt.x} ${pt.y}`)
            .join(" ");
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
      if (raw === null || !Number.isFinite(raw)) {
        flushRun();
        continue;
      }
      const normalized = domainMax > 0 ? Math.max(0, Math.min(1, raw / domainMax)) : 0;
      const x = xPositions[i] ?? plotLeft;
      const y = roundCoord(plotBottom - normalized * plotHeight);
      const pt: PlottedPoint = { index: i, x, y, value: raw };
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
