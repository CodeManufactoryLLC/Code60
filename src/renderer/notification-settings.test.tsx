import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  type AlertRecord,
  type AlertSnapshot,
  DEFAULT_NOTIFICATION_SETTINGS,
  type NotificationSettings,
} from "../bridge/index.js";
import {
  alertIdFromHash,
  resolveAlertLink,
  settleAlertLink,
  takeAlertLink,
  useAlertLink,
} from "./alerts.js";
import {
  loadNotificationSettings,
  NotificationSettingsSection,
  notificationDetails,
  notificationEvents,
  saveNotificationSettings,
} from "./notification-settings.js";

const id = "550e8400-e29b-41d4-a716-446655440000";

function AlertLinkProbe({
  alert,
  open,
}: {
  alert: AlertRecord;
  open: (alert: AlertRecord) => void;
}) {
  useAlertLink({ items: [alert], loaded: true }, open);
  return <span>ok</span>;
}

describe("Notification settings", () => {
  it("offers each event and detail level, disabled until the settings load", () => {
    const html = renderToStaticMarkup(<NotificationSettingsSection active api={{}} />);
    expect(html).toContain(">Notifications<");
    for (const event of notificationEvents) expect(html).toContain(event.label);
    for (const detail of notificationDetails) expect(html).toContain(detail.label);
    expect(html).toMatch(/<fieldset[^>]*disabled/);
  });

  it("lists full text first, as the default", () => {
    expect(notificationDetails.map((detail) => detail.id)).toEqual(["full", "kind", "count"]);
  });
});

describe("alert links", () => {
  it("reads only a well-formed #alert link", () => {
    expect(alertIdFromHash(`#alert=${id.toUpperCase()}`)).toBe(id);
    expect(alertIdFromHash("#alert=nope")).toBeNull();
    expect(alertIdFromHash(`#alert=${id}&x`)).toBeNull();
    expect(alertIdFromHash("")).toBeNull();
  });

  it("waits for the first alert list, then opens the alert or drops a stale link", () => {
    const alert = {
      id,
      source: "approval",
      severity: "warning",
      title: "Approval needed: Relay",
      target: { kind: "relay" },
      read: false,
      createdAt: "2026-12-05T10:00:00.000Z",
      updatedAt: "2026-12-05T10:00:00.000Z",
    } as const;
    expect(resolveAlertLink(id, { items: [], loaded: false })).toEqual({ kind: "wait" });
    expect(resolveAlertLink(id, { items: [alert], loaded: true })).toEqual({ kind: "open", alert });
    expect(resolveAlertLink(id, { items: [], loaded: true })).toEqual({ kind: "drop" });
    expect(resolveAlertLink(null, { items: [alert], loaded: true })).toEqual({ kind: "drop" });
  });
});

const snapshot = (notifications: NotificationSettings): AlertSnapshot => ({
  revision: 1,
  unreadCount: 0,
  alerts: [],
  notifications,
});
const sink = () => ({ settings: vi.fn(), error: vi.fn(), saving: vi.fn() });
const kind: NotificationSettings = { ...DEFAULT_NOTIFICATION_SETTINGS, detail: "kind" };

describe("notification settings load and save", () => {
  it("loads the saved settings, and ignores an answer after the page went away", async () => {
    const loaded = sink();
    loadNotificationSettings({ alerts: async () => snapshot(kind) }, loaded);
    await vi.waitFor(() => expect(loaded.settings).toHaveBeenCalledWith(kind));
    expect(loaded.error).toHaveBeenCalledWith(null);

    const late = sink();
    let answer: (value: AlertSnapshot) => void = () => {};
    const cancel = loadNotificationSettings(
      { alerts: () => new Promise((resolve) => (answer = resolve)) },
      late,
    );
    cancel();
    answer(snapshot(kind));
    await Promise.resolve();
    expect(late.settings).not.toHaveBeenCalled();
  });

  it("reports a failed load", async () => {
    const failed = sink();
    loadNotificationSettings({ alerts: () => Promise.reject(new Error("offline")) }, failed);
    await vi.waitFor(() => expect(failed.error).toHaveBeenCalledWith("Offline."));
    expect(failed.settings).not.toHaveBeenCalled();
  });

  it("shows new settings at once, then what the backend saved", async () => {
    const saved = sink();
    const alerts = vi.fn(async () => snapshot(kind));
    await saveNotificationSettings({ alerts }, DEFAULT_NOTIFICATION_SETTINGS, kind, saved);
    expect(alerts).toHaveBeenCalledWith({ action: "set-notifications", settings: kind });
    expect(saved.settings.mock.calls).toEqual([[kind], [kind]]);
    expect(saved.saving.mock.calls).toEqual([[true], [false]]);
  });

  it("goes back to the earlier settings when saving fails", async () => {
    const failed = sink();
    await saveNotificationSettings(
      { alerts: () => Promise.reject(new Error("disk full")) },
      DEFAULT_NOTIFICATION_SETTINGS,
      kind,
      failed,
    );
    expect(failed.settings.mock.calls).toEqual([[kind], [DEFAULT_NOTIFICATION_SETTINGS]]);
    expect(failed.error).toHaveBeenLastCalledWith("Disk full.");
    expect(failed.saving).toHaveBeenLastCalledWith(false);
  });
});

describe("alert link handling", () => {
  const alert = {
    id,
    source: "approval",
    severity: "warning",
    title: "Approval needed: Relay",
    target: { kind: "relay" },
    read: false,
    createdAt: "2026-12-05T10:00:00.000Z",
    updatedAt: "2026-12-05T10:00:00.000Z",
  } as const;

  it("takes the link out of the address so a reload does not reopen it", () => {
    const history = { replaceState: vi.fn() };
    expect(takeAlertLink({ hash: `#alert=${id}`, pathname: "/", search: "?a=1" }, history)).toBe(
      id,
    );
    expect(history.replaceState).toHaveBeenCalledWith(null, "", "/?a=1");
    history.replaceState.mockClear();
    expect(takeAlertLink({ hash: "#other", pathname: "/", search: "" }, history)).toBeNull();
    expect(history.replaceState).not.toHaveBeenCalled();
  });

  it("opens the alert once alerts are known, and is done with a stale link", () => {
    const open = vi.fn();
    expect(settleAlertLink(id, { items: [], loaded: false }, open)).toBe(false);
    expect(settleAlertLink(id, { items: [alert], loaded: true }, open)).toBe(true);
    expect(open).toHaveBeenCalledWith(alert);
    open.mockClear();
    expect(settleAlertLink(id, { items: [], loaded: true }, open)).toBe(true);
    expect(open).not.toHaveBeenCalled();
  });

  it("renders without opening anything before the page runs", () => {
    const open = vi.fn();
    expect(renderToStaticMarkup(<AlertLinkProbe alert={alert} open={open} />)).toBe(
      "<span>ok</span>",
    );
    expect(open).not.toHaveBeenCalled();
  });
});
