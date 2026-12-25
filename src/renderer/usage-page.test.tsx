import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { confidenceLabel, UsagePage } from "./usage-page.js";

describe("UsagePage", () => {
  it("renders Carbon usage overview, filters, export controls and tabs", () => {
    const markup = renderToStaticMarkup(
      <UsagePage
        api={{
          usageReport: async () => ({
            generatedAt: "2026-11-26T12:00:00.000Z",
            estimatorVersion: 1,
            retentionDays: 90,
            retentionMaxRows: 500_000,
            window: { range: "7d", since: "2026-11-19T12:00:00.000Z", until: null },
            filters: { provider: null, surface: null, model: null },
            status: { totalStoredTurns: 0, dropped: 0, persistenceFailures: 0, unavailable: false },
            totals: {
              turns: 0,
              totalTokens: 0,
              inputTokens: 0,
              newInputTokens: 0,
              cachedOrRereadInputTokens: 0,
              outputTokens: 0,
              netContextDelta: 0,
              toolCalls: 0,
              toolWaves: 0,
              compactions: 0,
              durationMs: 0,
              costs: [],
              exactTurns: 0,
              derivedTurns: 0,
              lowerBoundTurns: 0,
            },
            providers: [],
            surfaces: [],
            hotspots: [],
            timeline: [],
          }),
          usageTurns: async () => ({ turns: [], total: 0, offset: 0, limit: 50, hasMore: false }),
          usageExport: async () => ({
            format: "markdown",
            filename: "usage.md",
            mimeType: "text/markdown",
            content: "# Report",
          }),
          usageClear: async () => ({ cleared: true, deleted: 0 }),
          onUsageChanged: () => () => {},
        }}
        active={false}
      />,
    );

    expect(markup).toContain('<span class="page-title-text">Usage</span>');
    expect(markup).not.toContain("Turns recorded");
    expect(markup).not.toContain("Retained turns");
    expect(markup).not.toContain("Provider-reported cost");
    expect(markup).not.toContain("cds--tile");
    expect(markup).not.toContain("Burn timeline");
    expect(markup).not.toContain("Burn rate by provider and model");
    expect(markup).not.toContain(">Summary<");
    expect(markup).toContain("Time window");
    expect(markup).toContain("Confidence");
    expect(markup).toContain("By Provider");
    expect(markup).toContain("By Model");
    expect(markup).toContain("By Surface");
    expect(markup).toContain("By Turn");
    expect(markup).not.toContain("By Workflow");
    expect(markup).toContain("By Session");
    expect(markup).toContain("Usage Timeline");
    expect(markup).toContain("Export");
    expect(markup).toContain("Markdown");
    expect(markup).toContain("JSON");
    expect(markup).toContain("CSV");
    expect(markup).not.toContain("Export Markdown");
    expect(markup).not.toContain("Export JSON");
    expect(markup).not.toContain("Export CSV");
    expect(markup).not.toContain("How Code60 estimates tokens");
    // Nothing has been read yet: the first frame shows reading, not an empty report.
    expect(markup).not.toContain("usage-empty");
    expect(markup).not.toContain("No usage in this period.");
    expect(markup).not.toContain("No turns match the current filters.");
    expect(markup).toContain("Refreshing…");
  });
});

describe("confidenceLabel", () => {
  it("names each measurement confidence in plain words", () => {
    expect(["all", "exact", "derived", "lower_bound", null].map(confidenceLabel)).toEqual([
      "All",
      "Reported",
      "Estimated",
      "Minimum",
      "",
    ]);
  });
});
