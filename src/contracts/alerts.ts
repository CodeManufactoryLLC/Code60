import { z } from "zod";
import { pages, settingsSections } from "./navigation.js";

// Keep code generation disabled when this module is imported directly.
z.config({ jitless: true });

/** Format 2 added the spec target, which format 1 readers reject; format 1 files still load. Specs
 * and workflows were removed since, and alerts about them are left out when a file is read. */
export const ALERT_SCHEMA_VERSION = 2;
export const ALERT_LIMITS = {
  maxItems: 200,
  maxDismissedKeys: 400,
  maxTitle: 160,
  maxDetail: 240,
  maxSource: 64,
  maxDedupeKey: 200,
  maxTargetId: 256,
  maxStateBytes: 512 * 1024,
} as const;

const alertSeveritySchema = z.enum(["info", "warning", "error"]);
export type AlertSeverity = z.infer<typeof alertSeveritySchema>;

const alertSourceSchema = z
  .string({ error: "Invalid alert source" })
  .regex(/^[a-z][a-z0-9-]{0,63}$/, "Invalid alert source");

const opaqueTargetIdSchema = z
  .string({ error: "Invalid alert target" })
  .min(1, "Invalid alert target")
  .max(ALERT_LIMITS.maxTargetId, "Invalid alert target")
  .refine(
    (value) => [...value].every((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127),
    "Invalid alert target",
  );

const pageIds = pages.map((page) => page.id) as [
  (typeof pages)[number]["id"],
  ...(typeof pages)[number]["id"][],
];
const settingsSectionIds = settingsSections.map((section) => section.id) as [
  (typeof settingsSections)[number]["id"],
  ...(typeof settingsSections)[number]["id"][],
];

export const alertTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("page"), id: z.enum(pageIds) }),
  z.strictObject({ kind: z.literal("settings"), id: z.enum(settingsSectionIds) }),
  z.strictObject({ kind: z.literal("conversation"), id: opaqueTargetIdSchema }),
  z.strictObject({ kind: z.literal("custom-agent"), id: opaqueTargetIdSchema }),
  z.strictObject({ kind: z.literal("relay") }),
]);
export type AlertTarget = z.infer<typeof alertTargetSchema>;

const dedupeKeySchema = z
  .string({ error: "Invalid alert key" })
  .min(1, "Invalid alert key")
  .max(ALERT_LIMITS.maxDedupeKey, "Invalid alert key");

export const alertRecordSchema = z.strictObject({
  id: z.uuid(),
  dedupeKey: dedupeKeySchema.optional(),
  source: alertSourceSchema,
  severity: alertSeveritySchema,
  title: z
    .string({ error: "Invalid alert title" })
    .trim()
    .min(1, "Invalid alert title")
    .max(ALERT_LIMITS.maxTitle, "Invalid alert title"),
  detail: z
    .string({ error: "Invalid alert detail" })
    .trim()
    .min(1, "Invalid alert detail")
    .max(ALERT_LIMITS.maxDetail, "Invalid alert detail")
    .optional(),
  target: alertTargetSchema,
  read: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type AlertRecord = z.infer<typeof alertRecordSchema>;

/**
 * How much of an alert an operating-system notification shows: the alert's own
 * title and detail, only what kind of alert it is, or only how many alerts need attention.
 */
export const notificationDetailSchema = z.enum(["full", "kind", "count"]);
export type NotificationDetail = z.infer<typeof notificationDetailSchema>;

export const notificationSettingsSchema = z.strictObject({
  /** Approvals, questions and sign-ins: work that waits until the user acts. */
  needsYou: z.boolean(),
  /** An agent finished its turn and is waiting for the next message. */
  finished: z.boolean(),
  /** Failures and warnings. */
  problems: z.boolean(),
  detail: notificationDetailSchema,
});
export type NotificationSettings = z.infer<typeof notificationSettingsSchema>;

/** Most tools notify with full text and notify only for work that waits on the user. */
export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  needsYou: true,
  finished: false,
  problems: true,
  detail: "full",
};

/** The dedupe-key prefix of "an agent finished its turn" alerts. */
export const FINISHED_ALERT_PREFIX = "event:turn-finished:";

export type AlertCategory = "needs-you" | "finished" | "problem" | "info";

/** Which notification setting an alert falls under, from its dedupe key and severity. */
export function alertCategory(alert: Pick<AlertRecord, "dedupeKey" | "severity">): AlertCategory {
  const key = alert.dedupeKey ?? "";
  if (key.startsWith("live:approval:") || key.startsWith("live:sign-in:")) return "needs-you";
  if (key.startsWith(FINISHED_ALERT_PREFIX)) return "finished";
  return alert.severity === "info" ? "info" : "problem";
}

const CATEGORY_TITLES: Record<Exclude<AlertCategory, "info">, string> = {
  "needs-you": "Needs you",
  finished: "Finished",
  problem: "Problem",
};

/** One notification the shell may show, already reduced to the user's detail level. */
export interface AttentionNotice {
  id: string;
  category: Exclude<AlertCategory, "info">;
  title: string;
  body?: string;
}

/**
 * What the desktop shell reads to show notifications, a badge and tray status.
 * `notices` lists unread alerts the user chose to be notified about, newest first.
 */
export interface AttentionSummary {
  needsYou: number;
  unread: number;
  notices: AttentionNotice[];
}

export const ATTENTION_NOTICE_LIMIT = 20;

/** The attention summary for these alerts and settings; text beyond the chosen detail is dropped. */
export function attentionSummary(
  alerts: readonly AlertRecord[],
  settings: NotificationSettings,
): AttentionSummary {
  const unread = alerts.filter((alert) => !alert.read);
  const needsYou = unread.filter((alert) => alertCategory(alert) === "needs-you").length;
  const wanted = {
    "needs-you": settings.needsYou,
    finished: settings.finished,
    problem: settings.problems,
  };
  const notices: AttentionNotice[] = [];
  for (const alert of unread) {
    const category = alertCategory(alert);
    if (category === "info" || !wanted[category]) continue;
    if (notices.length >= ATTENTION_NOTICE_LIMIT) break;
    if (settings.detail === "full")
      notices.push({
        id: alert.id,
        category,
        title: alert.title,
        ...(alert.detail ? { body: alert.detail } : {}),
      });
    else
      notices.push({
        id: alert.id,
        category,
        title: settings.detail === "kind" ? CATEGORY_TITLES[category] : "New alert",
      });
  }
  return { needsYou, unread: unread.length, notices };
}

export interface AlertSnapshot {
  revision: number;
  unreadCount: number;
  alerts: AlertRecord[];
  notifications: NotificationSettings;
}

export const alertRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("mark-read"), id: z.uuid() }),
  z.strictObject({ action: z.literal("mark-unread"), id: z.uuid() }),
  z.strictObject({ action: z.literal("mark-all-read") }),
  z.strictObject({ action: z.literal("dismiss"), id: z.uuid() }),
  z.strictObject({ action: z.literal("clear-read") }),
  z.strictObject({ action: z.literal("set-notifications"), settings: notificationSettingsSchema }),
]);
export type AlertRequest = z.infer<typeof alertRequestSchema>;

/** Where an earlier version's alerts about removed features led. */
const REMOVED_TARGETS: ReadonlySet<unknown> = new Set(["workflow", "spec"]);
const REMOVED_PAGES: ReadonlySet<unknown> = new Set(["workflows", "specs", "factory"]);

export const alertStateFileSchema = z.strictObject({
  format: z.union([z.literal(1), z.literal(ALERT_SCHEMA_VERSION)]),
  seededSchedulerHistory: z.boolean().optional(),
  notifications: notificationSettingsSchema.optional(),
  dismissedKeys: z.array(dedupeKeySchema).max(ALERT_LIMITS.maxDismissedKeys),
  alerts: z.preprocess(
    (value) =>
      Array.isArray(value)
        ? value.filter(
            (alert) =>
              !REMOVED_TARGETS.has(alert?.target?.kind) && !REMOVED_PAGES.has(alert?.target?.id),
          )
        : value,
    z.array(alertRecordSchema).max(ALERT_LIMITS.maxItems),
  ),
});
export type AlertStateFile = z.infer<typeof alertStateFileSchema>;
