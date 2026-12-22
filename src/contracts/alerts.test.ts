import { describe, expect, it } from "vitest";
import {
  ALERT_SCHEMA_VERSION,
  type AlertRecord,
  alertCategory,
  alertRecordSchema,
  alertRequestSchema,
  alertStateFileSchema,
  alertTargetSchema,
  attentionSummary,
  DEFAULT_NOTIFICATION_SETTINGS,
} from "./alerts.js";

const validId = "550e8400-e29b-41d4-a716-446655440000";

describe("alert contracts", () => {
  it("accepts valid alert requests and rejects unknown fields or invalid IDs", () => {
    expect(alertRequestSchema.safeParse({ action: "list" }, { jitless: true }).success).toBe(true);
    expect(
      alertRequestSchema.safeParse({ action: "mark-read", id: validId }, { jitless: true }).success,
    ).toBe(true);
    expect(
      alertRequestSchema.safeParse({ action: "mark-unread", id: validId }, { jitless: true })
        .success,
    ).toBe(true);
    expect(
      alertRequestSchema.safeParse({ action: "mark-all-read" }, { jitless: true }).success,
    ).toBe(true);
    expect(
      alertRequestSchema.safeParse({ action: "dismiss", id: validId }, { jitless: true }).success,
    ).toBe(true);
    expect(alertRequestSchema.safeParse({ action: "clear-read" }, { jitless: true }).success).toBe(
      true,
    );

    expect(
      alertRequestSchema.safeParse({ action: "list", extra: true }, { jitless: true }).success,
    ).toBe(false);
    expect(
      alertRequestSchema.safeParse({ action: "mark-read", id: "not-a-uuid" }, { jitless: true })
        .success,
    ).toBe(false);
    expect(alertRequestSchema.safeParse({ action: "delete-all" }, { jitless: true }).success).toBe(
      false,
    );
  });

  it("restricts navigation targets to known internal destinations", () => {
    expect(
      alertTargetSchema.safeParse({ kind: "page", id: "automations" }, { jitless: true }).success,
    ).toBe(true);
    expect(
      alertTargetSchema.safeParse({ kind: "settings", id: "updates" }, { jitless: true }).success,
    ).toBe(true);
    expect(
      alertTargetSchema.safeParse({ kind: "conversation", id: "chat-123" }, { jitless: true })
        .success,
    ).toBe(true);
    expect(alertTargetSchema.safeParse({ kind: "relay" }, { jitless: true }).success).toBe(true);
    // Pages and details removed with specs and workflows are no destination for a new alert.
    for (const removed of [
      { kind: "workflow", id: validId },
      { kind: "spec", projectId: validId, specId: validId },
      { kind: "page", id: "workflows" },
      { kind: "page", id: "specs" },
      { kind: "page", id: "factory" },
    ])
      expect(alertTargetSchema.safeParse(removed, { jitless: true }).success).toBe(false);

    expect(
      alertTargetSchema.safeParse({ kind: "page", id: "nonexistent" }, { jitless: true }).success,
    ).toBe(false);
    expect(
      alertTargetSchema.safeParse({ kind: "url", href: "https://example.com" }, { jitless: true })
        .success,
    ).toBe(false);
    expect(
      alertTargetSchema.safeParse({ kind: "conversation", id: "bad\nid" }, { jitless: true })
        .success,
    ).toBe(false);
  });

  it("validates alert records and persisted state files strictly", () => {
    const record = {
      id: validId,
      dedupeKey: "live:approval:run-1:perm#1",
      source: "approval",
      severity: "warning",
      title: "Approval needed: Relay",
      detail: "Tool permission request",
      target: { kind: "conversation", id: "run-1" },
      read: false,
      createdAt: "2026-11-27T10:00:00.000Z",
      updatedAt: "2026-11-27T10:00:00.000Z",
    };
    expect(alertRecordSchema.safeParse(record, { jitless: true }).success).toBe(true);
    expect(
      alertStateFileSchema.safeParse(
        {
          format: ALERT_SCHEMA_VERSION,
          seededSchedulerHistory: true,
          dismissedKeys: ["event:automation-exec:123"],
          alerts: [record],
        },
        { jitless: true },
      ).success,
    ).toBe(true);
    // Format 1 files, written before the spec target, still load; unknown formats do not.
    for (const [format, loads] of [
      [1, true],
      [3, false],
    ] as const)
      expect(
        alertStateFileSchema.safeParse(
          { format, dismissedKeys: [], alerts: [record] },
          { jitless: true },
        ).success,
      ).toBe(loads);
    expect(
      alertRecordSchema.safeParse({ ...record, source: "Bad Source!" }, { jitless: true }).success,
    ).toBe(false);
  });

  it("leaves out saved alerts about removed specs and workflows and keeps the rest", () => {
    const record = (id: number, target: Record<string, string>) => ({
      id: `550e8400-e29b-41d4-a716-44665544000${id}`,
      source: "workflow",
      severity: "warning",
      title: "Waiting",
      detail: "Waiting",
      target,
      read: false,
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
    });
    const kept = [
      record(1, { kind: "conversation", id: "run-1" }),
      record(2, { kind: "page", id: "automations" }),
      record(3, { kind: "relay" }),
    ];
    for (const format of [1, ALERT_SCHEMA_VERSION]) {
      const file = {
        format,
        dismissedKeys: [`live:workflow:${validId}:needs-input:q`],
        alerts: [
          record(4, { kind: "workflow", id: validId }),
          kept[0],
          record(5, { kind: "spec", projectId: validId, specId: validId }),
          record(6, { kind: "page", id: "workflows" }),
          kept[1],
          record(7, { kind: "page", id: "specs" }),
          record(8, { kind: "page", id: "factory" }),
          kept[2],
        ],
      };
      expect(alertStateFileSchema.parse(file, { jitless: true })).toEqual({
        ...file,
        alerts: kept,
      });
    }
    // Anything else unreadable still refuses the file.
    for (const alerts of [[{ ...kept[0], target: { kind: "elsewhere" } }], [null], "none"])
      expect(
        alertStateFileSchema.safeParse(
          { format: ALERT_SCHEMA_VERSION, dismissedKeys: [], alerts },
          { jitless: true },
        ).success,
      ).toBe(false);
  });

  describe("notifications", () => {
    const alert = (
      id: string,
      dedupeKey: string,
      extra: Partial<AlertRecord> = {},
    ): AlertRecord => ({
      id,
      dedupeKey,
      source: "approval",
      severity: "warning",
      title: `Title ${id.slice(-1)}`,
      detail: `Detail ${id.slice(-1)}`,
      target: { kind: "relay" },
      read: false,
      createdAt: "2026-12-05T10:00:00.000Z",
      updatedAt: "2026-12-05T10:00:00.000Z",
      ...extra,
    });
    const id = (n: number) => `550e8400-e29b-41d4-a716-44665544000${n}`;

    it("sorts alerts into the categories the notification settings name", () => {
      expect(alertCategory({ dedupeKey: "live:approval:run:1", severity: "warning" })).toBe(
        "needs-you",
      );
      expect(alertCategory({ dedupeKey: "live:sign-in:codex", severity: "error" })).toBe(
        "needs-you",
      );
      expect(alertCategory({ dedupeKey: "event:turn-finished:r:2", severity: "info" })).toBe(
        "finished",
      );
      expect(alertCategory({ dedupeKey: "event:turn-failed:a:b", severity: "error" })).toBe(
        "problem",
      );
      expect(alertCategory({ severity: "info" })).toBe("info");
    });

    it("summarizes unread alerts at the chosen detail, only for the chosen events", () => {
      const alerts = [
        alert(id(1), "live:approval:run:1"),
        alert(id(2), "event:turn-finished:run:2", { severity: "info" }),
        alert(id(3), "event:turn-failed:c:1", { severity: "error" }),
        alert(id(4), "live:approval:run:4", { read: true }),
        alert(id(5), "event:other", { severity: "info" }),
      ];
      const full = attentionSummary(alerts, DEFAULT_NOTIFICATION_SETTINGS);
      expect(full).toEqual({
        needsYou: 1,
        unread: 4,
        notices: [
          { id: id(1), category: "needs-you", title: "Title 1", body: "Detail 1" },
          { id: id(3), category: "problem", title: "Title 3", body: "Detail 3" },
        ],
      });
      const kind = attentionSummary(alerts, {
        ...DEFAULT_NOTIFICATION_SETTINGS,
        finished: true,
        detail: "kind",
      });
      expect(kind.notices).toEqual([
        { id: id(1), category: "needs-you", title: "Needs you" },
        { id: id(2), category: "finished", title: "Finished" },
        { id: id(3), category: "problem", title: "Problem" },
      ]);
      const count = attentionSummary(alerts, {
        needsYou: true,
        finished: false,
        problems: false,
        detail: "count",
      });
      expect(count.notices).toEqual([{ id: id(1), category: "needs-you", title: "New alert" }]);
      expect(JSON.stringify(count)).not.toContain("Detail");
    });

    it("validates notification settings in requests and saved state", () => {
      const settings = { ...DEFAULT_NOTIFICATION_SETTINGS, detail: "kind" };
      expect(
        alertRequestSchema.safeParse({ action: "set-notifications", settings }, { jitless: true })
          .success,
      ).toBe(true);
      expect(
        alertRequestSchema.safeParse(
          { action: "set-notifications", settings: { ...settings, detail: "everything" } },
          { jitless: true },
        ).success,
      ).toBe(false);
      expect(
        alertStateFileSchema.safeParse(
          { format: ALERT_SCHEMA_VERSION, notifications: settings, dismissedKeys: [], alerts: [] },
          { jitless: true },
        ).success,
      ).toBe(true);
    });
  });
});
