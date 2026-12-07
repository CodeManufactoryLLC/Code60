import { z } from "zod";

// Re-exports can run before contracts/index.ts; keep Zod CSP-safe here too.
z.config({ jitless: true });

export const MISSION_CONTROL_WINDOWS = ["30s", "1m", "2m", "5m", "15m", "1h", "24h"] as const;
export type MissionControlWindow = (typeof MISSION_CONTROL_WINDOWS)[number];

export const MISSION_CONTROL_WINDOW_MS: Record<MissionControlWindow, number> = {
  "30s": 30 * 1_000,
  "1m": 60 * 1_000,
  "2m": 2 * 60 * 1_000,
  "5m": 5 * 60 * 1_000,
  "15m": 15 * 60 * 1_000,
  "1h": 60 * 60 * 1_000,
  "24h": 24 * 60 * 60 * 1_000,
};

export const MISSION_CONTROL_SAMPLE_INTERVAL_MS = 1_000;
export const MISSION_CONTROL_RETENTION_MS = MISSION_CONTROL_WINDOW_MS["24h"];
export const MISSION_CONTROL_MAX_EVENTS = 200;

const MISSION_CONTROL_EVENT_KINDS = [
  "tool_call",
  "thought",
  "acp_payload",
  "turn_started",
  "turn_ended",
] as const;
export type MissionControlEventKind = (typeof MISSION_CONTROL_EVENT_KINDS)[number];

export interface MissionControlEventMetadata {
  agent?: string | undefined;
  surface?: string | undefined;
  sessionId?: string | undefined;
  updateType?: string | undefined;
  toolName?: string | undefined;
  toolKind?: string | undefined;
  status?: string | undefined;
  sizeBytes?: number | undefined;
  summary?: string | undefined;
  /** When false, updates metric counters without appending a duplicate stream row. */
  recordInStream?: boolean | undefined;
}

export interface MissionControlEventRecord {
  id: number;
  atMs: number;
  kind: MissionControlEventKind;
  agent: string | null;
  surface: string | null;
  sessionId: string | null;
  updateType: string | null;
  status: string | null;
  summary: string;
}

export type MissionControlEventSink = (
  kind: MissionControlEventKind,
  meta?: MissionControlEventMetadata,
) => void;

/** Best-effort telemetry emitter; must never disrupt agent execution. */
export function emitMissionControlEvent(
  sink: MissionControlEventSink | undefined,
  kind: MissionControlEventKind,
  meta?: MissionControlEventMetadata,
): void {
  try {
    sink?.(kind, meta);
  } catch {
    /* Telemetry is best effort. */
  }
}

export const MISSION_CONTROL_METRIC_IDS = [
  "estimated-token-spend",
  "cpu-utilization",
  "disk-space",
  "running-agents",
  "working-agents",
  "open-debug-cases",
  "event-tool-calls",
  "event-thoughts",
  "event-acp-payloads",
  "event-turns-started",
  "event-turns-ended",
] as const;
export type MissionControlMetricId = (typeof MISSION_CONTROL_METRIC_IDS)[number];

export type MissionControlMetricUnit = "tokens" | "percent" | "count";
type MissionControlScaleMode = "auto" | "percent";
type MissionControlMetricGroup = "overview" | "events";

export interface MissionControlMetricDefinition {
  id: MissionControlMetricId;
  label: string;
  shortLabel: string;
  group: MissionControlMetricGroup;
  unit: MissionControlMetricUnit;
  scaleMode: MissionControlScaleMode;
}

export const MISSION_CONTROL_METRICS: readonly MissionControlMetricDefinition[] = [
  {
    id: "estimated-token-spend",
    label: "Estimated token spend (total)",
    shortLabel: "Token spend",
    group: "overview",
    unit: "tokens",
    scaleMode: "auto",
  },
  {
    id: "cpu-utilization",
    label: "CPU utilization",
    shortLabel: "CPU",
    group: "overview",
    unit: "percent",
    scaleMode: "percent",
  },
  {
    id: "disk-space",
    label: "Disk space used",
    shortLabel: "Disk used",
    group: "overview",
    unit: "percent",
    scaleMode: "percent",
  },
  {
    id: "running-agents",
    label: "Running agents",
    shortLabel: "Running agents",
    group: "overview",
    unit: "count",
    scaleMode: "auto",
  },
  {
    id: "working-agents",
    label: "Working agents",
    shortLabel: "Working agents",
    group: "overview",
    unit: "count",
    scaleMode: "auto",
  },
  {
    id: "open-debug-cases",
    label: "Open Debugger cases",
    shortLabel: "Open problems",
    group: "overview",
    unit: "count",
    scaleMode: "auto",
  },
  {
    id: "event-tool-calls",
    label: "Tool calls",
    shortLabel: "Tool calls",
    group: "events",
    unit: "count",
    scaleMode: "auto",
  },
  {
    id: "event-thoughts",
    label: "Thoughts",
    shortLabel: "Thoughts",
    group: "events",
    unit: "count",
    scaleMode: "auto",
  },
  {
    id: "event-acp-payloads",
    label: "ACP payloads",
    shortLabel: "ACP payloads",
    group: "events",
    unit: "count",
    scaleMode: "auto",
  },
  {
    id: "event-turns-started",
    label: "Turns started",
    shortLabel: "Turns started",
    group: "events",
    unit: "count",
    scaleMode: "auto",
  },
  {
    id: "event-turns-ended",
    label: "Turns ended",
    shortLabel: "Turns ended",
    group: "events",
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
  /** Sum of non-null bucket values across the selected window (used for event totals). */
  total?: number | null;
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
  /** Newest-first stream of recent live ACP/turn event records. */
  events: MissionControlEventRecord[];
}
