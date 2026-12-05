import {
  ALERT_LIMITS,
  ALERT_SCHEMA_VERSION,
  type AlertRecord,
  type AlertRequest,
  type AlertSeverity,
  type AlertSnapshot,
  type AlertStateFile,
  type AlertTarget,
  alertRequestSchema,
  alertStateFileSchema,
  alertTargetSchema,
  attentionSummary,
  DEFAULT_NOTIFICATION_SETTINGS,
  FINISHED_ALERT_PREFIX,
  type NotificationDetail,
  type NotificationSettings,
  parseValue,
} from "../contracts/index.js";

export {
  ALERT_LIMITS,
  ALERT_SCHEMA_VERSION,
  type AlertRecord,
  type AlertRequest,
  type AlertSeverity,
  type AlertSnapshot,
  type AlertStateFile,
  type AlertTarget,
  alertStateFileSchema,
  alertTargetSchema,
  attentionSummary,
  DEFAULT_NOTIFICATION_SETTINGS,
  FINISHED_ALERT_PREFIX,
  type NotificationDetail,
  type NotificationSettings,
};

export const parseAlertRequest = (value: unknown): AlertRequest =>
  parseValue(alertRequestSchema, value);
