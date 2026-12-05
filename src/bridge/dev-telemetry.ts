import {
  DEV_TELEMETRY_LIMITS,
  type DevTelemetryIngest,
  type DevTelemetryIngestRecord,
  devTelemetryIngestSchema,
  parseValue,
} from "../contracts/index.js";

export { DEV_TELEMETRY_LIMITS, type DevTelemetryIngest, type DevTelemetryIngestRecord };

export const parseDevTelemetryIngest = (value: unknown): DevTelemetryIngest =>
  parseValue(devTelemetryIngestSchema, value);
