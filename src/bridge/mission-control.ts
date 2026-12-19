import {
  MISSION_CONTROL_MAX_EVENTS,
  MISSION_CONTROL_METRIC_IDS,
  MISSION_CONTROL_METRICS,
  MISSION_CONTROL_RETENTION_MS,
  MISSION_CONTROL_SAMPLE_INTERVAL_MS,
  MISSION_CONTROL_WINDOW_MS,
  MISSION_CONTROL_WINDOWS,
  type MissionControlEventKind,
  type MissionControlEventMetadata,
  type MissionControlEventRecord,
  type MissionControlEventSink,
  type MissionControlMetricId,
  type MissionControlMetricSeries,
  type MissionControlMetricUnit,
  type MissionControlQuery,
  type MissionControlSnapshot,
  type MissionControlWindow,
  missionControlQuerySchema,
  parseValue,
} from "../contracts/index.js";

export interface HeaderMetrics {
  workingAgents: number;
  runningAgents: number;
  diskUsedPercent: number | null;
}

export {
  MISSION_CONTROL_MAX_EVENTS,
  MISSION_CONTROL_METRIC_IDS,
  MISSION_CONTROL_METRICS,
  MISSION_CONTROL_RETENTION_MS,
  MISSION_CONTROL_SAMPLE_INTERVAL_MS,
  MISSION_CONTROL_WINDOW_MS,
  MISSION_CONTROL_WINDOWS,
  type MissionControlEventKind,
  type MissionControlEventMetadata,
  type MissionControlEventRecord,
  type MissionControlEventSink,
  type MissionControlMetricId,
  type MissionControlMetricSeries,
  type MissionControlMetricUnit,
  type MissionControlQuery,
  type MissionControlSnapshot,
  type MissionControlWindow,
};

export const parseMissionControlQuery = (value: unknown): MissionControlQuery =>
  parseValue(missionControlQuerySchema, value ?? {});
