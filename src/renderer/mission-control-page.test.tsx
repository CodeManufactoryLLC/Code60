import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { MissionControlMetricId, MissionControlSnapshot } from "../bridge/index.js";
import {
  computePlotGeometry,
  formatMetricValue,
  nearestBucketIndex,
  niceDomainMax,
} from "./mission-control-chart.js";
import { MissionControlPage } from "./mission-control-page.js";

function sampleSnapshot(): MissionControlSnapshot {
  const start = Date.parse("2026-11-28T12:00:00.000Z");
  const timestamps = Array.from({ length: 6 }, (_, i) => start + (i + 1) * 5_000);
  return {
    generatedAt: new Date(start + 30_000).toISOString(),
    startedAt: new Date(start + 10_000).toISOString(),
    window: "5m",
    windowStartMs: start,
    windowEndMs: start + 30_000,
    sampleIntervalMs: 5_000,
    bucketMs: 5_000,
    timestamps,
    usageUnavailable: false,
    series: [
      {
        id: "estimated-token-spend",
        label: "Estimated token spend (total)",
        shortLabel: "Token spend",
        group: "overview",
        unit: "tokens",
        scaleMode: "auto",
        values: [0, 500, 1_500, 1_500, 4_200, 5_000],
        latest: 5_000,
        peak: 5_000,
      },
      {
        id: "cpu-utilization",
        label: "CPU utilization",
        shortLabel: "CPU",
        group: "overview",
        unit: "percent",
        scaleMode: "percent",
        values: [null, null, 24.5, 42.0, 38.5, 51.2],
        latest: 51.2,
        peak: 51.2,
      },
      {
        id: "disk-space",
        label: "Disk space used",
        shortLabel: "Disk used",
        group: "overview",
        unit: "percent",
        scaleMode: "percent",
        values: [null, null, 61.0, 61.0, 61.2, 61.2],
        latest: 61.2,
        peak: 61.2,
      },
      {
        id: "running-agents",
        label: "Running agents",
        shortLabel: "Running agents",
        group: "overview",
        unit: "count",
        scaleMode: "auto",
        values: [null, null, 1, 3, 2, 2],
        latest: 2,
        peak: 3,
      },
      {
        id: "working-agents",
        label: "Working agents",
        shortLabel: "Working agents",
        group: "overview",
        unit: "count",
        scaleMode: "auto",
        values: [null, null, 1, 2, 1, 1],
        latest: 1,
        peak: 2,
      },
      {
        id: "event-tool-calls",
        label: "Tool calls",
        shortLabel: "Tool calls",
        group: "events",
        unit: "count",
        scaleMode: "auto",
        values: [null, null, 2, 5, 0, 1],
        latest: 1,
        peak: 5,
        total: 8,
      },
      {
        id: "event-thoughts",
        label: "Thoughts",
        shortLabel: "Thoughts",
        group: "events",
        unit: "count",
        scaleMode: "auto",
        values: [null, null, 1, 3, 1, 0],
        latest: 0,
        peak: 3,
        total: 5,
      },
      {
        id: "event-acp-payloads",
        label: "ACP payloads",
        shortLabel: "ACP payloads",
        group: "events",
        unit: "count",
        scaleMode: "auto",
        values: [null, null, 6, 14, 2, 3],
        latest: 3,
        peak: 14,
        total: 25,
      },
      {
        id: "event-turns-started",
        label: "Turns started",
        shortLabel: "Turns started",
        group: "events",
        unit: "count",
        scaleMode: "auto",
        values: [null, null, 1, 1, 0, 0],
        latest: 0,
        peak: 1,
        total: 2,
      },
      {
        id: "event-turns-ended",
        label: "Turns ended",
        shortLabel: "Turns ended",
        group: "events",
        unit: "count",
        scaleMode: "auto",
        values: [null, null, 0, 1, 1, 0],
        latest: 0,
        peak: 1,
        total: 2,
      },
    ],
  };
}

describe("mission-control-chart geometry and formatting", () => {
  it("normalizes multi-metric series onto 0–100% scale and switches to native Y-axis when one metric is isolated", () => {
    const snap = sampleSnapshot();

    const multi = computePlotGeometry(
      snap,
      new Set<MissionControlMetricId>([
        "estimated-token-spend",
        "cpu-utilization",
        "disk-space",
        "running-agents",
        "working-agents",
      ]),
    );
    expect(multi.mode).toBe("normalized");
    expect(multi.yAxisTitle).toBe("");
    expect(multi.yTicks.map((t) => t.label)).toEqual(["0%", "25%", "50%", "75%", "100%"]);
    expect(multi.xTicks.every((t) => /\b(AM|PM)\b/i.test(t.label))).toBe(true);
    expect(multi.series).toHaveLength(5);

    // Pre-startup null buckets must not be plotted into pointsByIndex.
    const cpu = multi.series.find((s) => s.series.id === "cpu-utilization");
    expect(cpu?.pointsByIndex[0]).toBeNull();
    expect(cpu?.pointsByIndex[1]).toBeNull();
    expect(cpu?.pointsByIndex[2]?.value).toBe(24.5);
    expect(cpu?.segments).toHaveLength(1);

    // Isolating token spend switches Y-axis directly to native token units.
    const soloTokens = computePlotGeometry(
      snap,
      new Set<MissionControlMetricId>(["estimated-token-spend"]),
    );
    expect(soloTokens.mode).toBe("native");
    expect(soloTokens.yAxisTitle).toBe("Estimated token spend (total)");
    expect(soloTokens.yTicks[0]?.label).toBe("0");
    expect(soloTokens.yTicks.at(-1)?.label).toBe("10.0K");

    // Isolating running agents uses clean integer count ticks.
    const soloAgents = computePlotGeometry(
      snap,
      new Set<MissionControlMetricId>(["running-agents"]),
    );
    expect(soloAgents.mode).toBe("native");
    expect(soloAgents.yTicks.map((t) => t.label)).toEqual(["0", "1", "2", "3", "4"]);
  });

  it("renders isolated single-sample points without dropping them and splits disconnected runs across null gaps", () => {
    const snap = sampleSnapshot();
    const cpuSeries = snap.series.find((s) => s.id === "cpu-utilization");
    if (cpuSeries) cpuSeries.values = [null, 20, null, 40, 60, null];

    const geo = computePlotGeometry(snap, new Set<MissionControlMetricId>(["cpu-utilization"]));
    const plotted = geo.series[0];
    expect(plotted?.isolatedPoints).toHaveLength(1);
    expect(plotted?.isolatedPoints[0]?.index).toBe(1);
    expect(plotted?.segments).toHaveLength(1);
  });

  it("formats metric values cleanly and finds nearest pointer buckets", () => {
    expect(formatMetricValue(null, "tokens", "exact")).toBe("—");
    expect(formatMetricValue(12_345, "tokens", "exact")).toBe("12,345 tok");
    expect(formatMetricValue(12_345, "tokens", "compact")).toBe("12.3K");
    expect(formatMetricValue(2_400_000, "tokens", "compact")).toBe("2.4M");
    expect(formatMetricValue(42.34, "percent", "exact")).toBe("42.3%");
    expect(formatMetricValue(1, "count", "exact")).toBe("1 agent");
    expect(formatMetricValue(3, "count", "exact")).toBe("3 agents");
    expect(formatMetricValue(1, "count", "exact", "event-tool-calls")).toBe("1 tool call");
    expect(formatMetricValue(4, "count", "exact", "event-tool-calls")).toBe("4 tool calls");
    expect(formatMetricValue(2, "count", "exact", "event-thoughts")).toBe("2 thoughts");
    expect(formatMetricValue(7, "count", "exact", "event-acp-payloads")).toBe("7 payloads");
    expect(formatMetricValue(1, "count", "exact", "event-turns-started")).toBe("1 turn started");
    expect(formatMetricValue(2, "count", "exact", "event-turns-ended")).toBe("2 turns ended");
    expect(niceDomainMax(0, "count")).toBe(4);
    expect(niceDomainMax(0, "tokens")).toBe(100);

    const geo = computePlotGeometry(
      sampleSnapshot(),
      new Set<MissionControlMetricId>(["estimated-token-spend"]),
    );
    expect(nearestBucketIndex(geo.plotLeft - 50, geo)).toBe(0);
    expect(nearestBucketIndex(geo.plotRight + 50, geo)).toBe(5);
  });
});

describe("MissionControlPage", () => {
  it("renders full-screen chart with dropdown window selector and right metrics sidebar", () => {
    const html = renderToStaticMarkup(
      <MissionControlPage
        api={{
          missionControlSnapshot: async () => sampleSnapshot(),
        }}
        active={false}
      />,
    );

    expect(html).not.toContain('<span class="page-title-text">Mission Control</span>');
    expect(html).not.toContain("Live · 5s");
    expect(html).toContain('id="mission-control-window-select"');
    expect(html).toContain("Last 15m");
    expect(html).toContain("Pause");
    expect(html).toContain("Mission Control telemetry graph");
    expect(html).toContain('aria-label="Tracked metrics"');
    expect(html).toContain(">Metrics<");
  });
});
