---
name: mission-control-metrics
description: Add a new telemetry metric to Experiments -> Mission Control end-to-end across contracts, platform/core data sources, the 24h in-memory backend sampler, gateway wiring, Carbon SVG chart styling, capability catalog, and tests. Use whenever adding, modifying, or removing metrics plotted in Mission Control.
---

# Adding Metrics to Mission Control

Follow [CONSTITUTION.md](../../../CONSTITUTION.md), [ARCHITECTURE.md](../../../ARCHITECTURE.md) (16-module dependency rules), [SECURITY.md](../../../SECURITY.md), and [testing-standards.md](../../../knowledge/governance/testing-standards.md).

## 1. Define Metric Semantics

Before editing code, settle four choices for the new metric:

1. **Identity & unit:** Choose a unique kebab-case `id`, descriptive `label`, compact `shortLabel`, and `unit` (`"tokens" | "percent" | "count"`, or add a new unit).
2. **Scale mode:** Use `"percent"` for fixed `0–100%` metrics or `"auto"` for peak-scaled metrics (which normalize onto `0–100%` when overlaid and switch to native Y-axis units when isolated).
3. **Collection source:**
   - **Live sampled (in-memory ring buffer):** Sampled every 5s into `MissionControlService`'s 24h buffer. Pre-startup and sleep intervals MUST remain `null` (never fabricated as `0`). Pick bucket aggregation for downsampled windows (`1h`, `24h`): mean (e.g., CPU/latency) or peak `Math.max` (e.g., concurrency/queue depth).
   - **Historical store query:** Hydrated across the full `[windowStartMs, windowEndMs]` window via a bounded, indexed query (like `UsageStore.cumulativeTokenSeries`), degrading gracefully if the store is unavailable.
4. **Privacy & safety:** Telemetry is read-only numeric data. Never expose prompts, transcripts, file paths, credentials, or raw payloads (`SEC-1.2.1`, `SEC-3.2.5`).

## 2. Update Contracts & Bridge

1. Edit [mission-control.ts](../../../src/contracts/mission-control.ts):
   - Add the new ID to `MISSION_CONTROL_METRIC_IDS`.
   - Append its descriptor (`id`, `label`, `shortLabel`, `unit`, `scaleMode`) to `MISSION_CONTROL_METRICS`.
   - If introducing a new `MissionControlMetricUnit`, add it here (keep `src/contracts/` browser-safe with `z.config({ jitless: true })` and zero `node:*` imports).
2. Check [bridge/mission-control.ts](../../../src/bridge/mission-control.ts) — re-exports are already forwarded; only update if new types/schemas are needed by `application`, `gateway`, or `renderer`.

## 3. Implement the Data Source (Respecting Module Boundaries)

Place collection logic in the module allowed by [test/boundaries.test.ts](../../../test/boundaries.test.ts):

- **Host/OS probes (`node:os`, `node:fs`, process stats):** Add a pure, testable helper in `src/platform/` (see [cpu-monitor.ts](../../../src/platform/cpu-monitor.ts)) and export it from [src/platform/index.ts](../../../src/platform/index.ts).
- **SQLite / persistent store queries:** Add a bounded, indexed bucket query in `src/usage/` (see `UsageStore.cumulativeTokenSeries` in [usage-store.ts](../../../src/usage/usage-store.ts)).
- **Live runtime counters:** Expose a deduplicated getter on `ApplicationHost`, `DesktopWorkflows`, or `Scheduler` — verify overlapping surfaces are never double-counted.

## 4. Wire Sampler & Gateway

1. Edit [application/mission-control.ts](../../../src/application/mission-control.ts):
   - Add an injectable port to `MissionControlPorts` (and a field on `MissionControlSample` if ring-buffered) so unit tests remain deterministic.
   - Read the port safely inside `sample()` / `snapshot()`, bucket into `bucketCount` intervals, and apply `fillTimerJitterGaps` only across continuous gaps `<= 2 * sampleIntervalMs` (never bridging pre-startup or sleep gaps).
   - Add the computed `(number | null)[]` array to `seriesById` in `snapshot()`.
2. Edit [gateway/server.ts](../../../src/gateway/server.ts) where `new MissionControlService({ ... })` is instantiated to pass the real production reader.

## 5. Style & Format in the Renderer

[mission-control-trends-panel.tsx](../../../src/renderer/mission-control-trends-panel.tsx) renders each Trends panel's metric rows in its Chart settings (checkbox toggle, swatch, peak, live value, click-to-solo) and the SVG lines/tooltips automatically from `snapshot.series`.

1. Edit [mission-control-chart.ts](../../../src/renderer/mission-control-chart.ts):
   - Add an entry to `SERIES_STYLE` with a distinct CSS custom property (e.g., `var(--mc-series-<name>, <fallback>)`).
   - If you added a new `MissionControlMetricUnit`, extend `niceDomainMax()` and `formatMetricValue()` (`"exact"`, `"compact"`, and `"axis"` modes), and verify left Y-axis padding accommodates the widest formatted label.
2. Edit [mission-control.scss](../../../src/renderer/carbon/mission-control.scss):
   - Define the light-theme (`White`) and dark-theme (`G100`) values for `--mc-series-<name>` using high-contrast Carbon Data Visualization colors.

## 6. Update Capabilities & Tests

1. Update the `"mission-control"` capability entry in [knowledge.ts](../../../src/contracts/knowledge.ts) (`CON-2.1.5`) so the catalog lists the new metric, keeping [inspection.md](../../../knowledge/reference/capabilities/inspection.md) within `KB_LIMITS` (`<= 150` lines, `<= 10,240` bytes).
2. Add or update deterministic tests:
   - Platform/core unit tests for any new probe or query.
   - [application/mission-control.test.ts](../../../src/application/mission-control.test.ts): verify sampling, bucketing/downsampling across `5m`/`15m`/`1h`/`24h`, and honest `null` pre-startup gaps.
   - [gateway/mission-control.test.ts](../../../src/gateway/mission-control.test.ts): verify the new metric ID appears in the live gateway RPC response.
   - [renderer/mission-control-page.test.tsx](../../../src/renderer/mission-control-page.test.tsx) and [renderer/mission-control-workbench.test.tsx](../../../src/renderer/mission-control-workbench.test.tsx): verify normalization, solo native Y-axis scaling, value formatting, and the Trends panel.

## 7. Verify

Run the full governance, build, and test checks:

```sh
npm run generate:capabilities
npm run check:precommit
npm run build
npx vitest run src/platform/cpu-monitor.test.ts src/application/mission-control.test.ts src/gateway/mission-control.test.ts src/renderer/mission-control-page.test.tsx test/boundaries.test.ts test/capabilities.test.ts
```
