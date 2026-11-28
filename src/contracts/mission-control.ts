import { z } from "zod";

// Re-exports can run before contracts/index.ts; keep Zod CSP-safe here too.
z.config({ jitless: true });

export const MISSION_CONTROL_WINDOWS = ["5m", "15m", "1h", "24h"] as const;
export type MissionControlWindow = (typeof MISSION_CONTROL_WINDOWS)[number];

export const MISSION_CONTROL_WINDOW_MS: Record<MissionControlWindow, number> = {
  "5m": 5 * 60 * 1_000,
  "15m": 15 * 60 * 1_000,
  "1h": 60 * 60 * 1_000,
  "24h": 24 * 60 * 60 * 1_000,
};

export const MISSION_CONTROL_SAMPLE_INTERVAL_MS = 5_000;
export const MISSION_CONTROL_RETENTION_MS = MISSION_CONTROL_WINDOW_MS["24h"];

export const MISSION_CONTROL_METRIC_IDS = [
  "estimated-token-spend",
  "cpu-utilization",
  "disk-space",
  "running-agents",
  "working-agents",
] as const;
export type MissionControlMetricId = (typeof MISSION_CONTROL_METRIC_IDS)[number];

export type MissionControlMetricUnit = "tokens" | "percent" | "count";
type MissionControlScaleMode = "auto" | "percent";

export interface MissionControlMetricDefinition {
  id: MissionControlMetricId;
  label: string;
  shortLabel: string;
  unit: MissionControlMetricUnit;
  scaleMode: MissionControlScaleMode;
}

export const MISSION_CONTROL_METRICS: readonly MissionControlMetricDefinition[] = [
  {
    id: "estimated-token-spend",
    label: "Estimated token spend (total)",
    shortLabel: "Token spend",
    unit: "tokens",
    scaleMode: "auto",
  },
  {
    id: "cpu-utilization",
    label: "CPU utilization",
    shortLabel: "CPU",
    unit: "percent",
    scaleMode: "percent",
  },
  {
    id: "disk-space",
    label: "Disk space used",
    shortLabel: "Disk used",
    unit: "percent",
    scaleMode: "percent",
  },
  {
    id: "running-agents",
    label: "Running agents",
    shortLabel: "Running agents",
    unit: "count",
    scaleMode: "auto",
  },
  {
    id: "working-agents",
    label: "Working agents",
    shortLabel: "Working agents",
    unit: "count",
    scaleMode: "auto",
  },
] as const;

export const missionControlQuerySchema = z.strictObject({
  window: z.enum(MISSION_CONTROL_WINDOWS).optional(),
});
export type MissionControlQuery = z.infer<typeof missionControlQuerySchema>;

export interface MissionControlMetricSeries extends MissionControlMetricDefinition {
  /** One value per bucket in `snapshot.timestamps`; `null` denotes an unsampled interval. */
  values: (number | null)[];
  latest: number | null;
  peak: number | null;
}

export interface MissionControlSnapshot {
  generatedAt: string;
  startedAt: string;
  window: MissionControlWindow;
  windowStartMs: number;
  windowEndMs: number;
  sampleIntervalMs: number;
  bucketMs: number;
  timestamps: number[];
  usageUnavailable: boolean;
  series: MissionControlMetricSeries[];
}
