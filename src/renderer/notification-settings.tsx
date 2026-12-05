import { useEffect, useId, useState } from "react";
import type {
  AlertRequest,
  AlertSnapshot,
  NotificationDetail,
  NotificationSettings,
} from "../bridge/index.js";
import { RadioButton as CarbonRadioButton } from "./carbon/choices.js";
import { Switch as CarbonSwitch } from "./carbon/switch.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { ControlDescription } from "./overlays.js";
import { SettingsCard, SettingsHeader } from "./settings-layout.js";

/** The backend calls Settings → Notifications needs; absent until the application is connected. */
export interface NotificationsApi {
  alerts?(request: AlertRequest): Promise<AlertSnapshot>;
}

export const notificationEvents = [
  {
    key: "needsYou",
    label: "When an agent needs you",
    description: "Approvals, questions, plans to review and providers to sign in to again.",
  },
  {
    key: "finished",
    label: "When an agent finishes",
    description: "A chat finished its turn and is waiting for your next message.",
  },
  {
    key: "problems",
    label: "When something fails",
    description: "Failed workflows, plans and automations, and other warnings.",
  },
] as const satisfies readonly {
  key: Exclude<keyof NotificationSettings, "detail">;
  label: string;
  description: string;
}[];

export const notificationDetails = [
  {
    id: "full",
    label: "Full text",
    description: "The alert's title and details, such as the command an agent wants to run.",
  },
  {
    id: "kind",
    label: "Kind only",
    description: 'Only what happened, such as "An agent needs you".',
  },
  {
    id: "count",
    label: "Count only",
    description: "Only that there is something new.",
  },
] as const satisfies readonly { id: NotificationDetail; label: string; description: string }[];

/** Where the section's load and save results go. */
interface SettingsSink {
  settings(value: NotificationSettings): void;
  error(message: string | null): void;
}

/** Reads the saved settings; the returned function ignores an answer that arrives later. */
export function loadNotificationSettings(api: NotificationsApi, sink: SettingsSink): () => void {
  let current = true;
  api.alerts?.({ action: "list" }).then(
    (snapshot) => {
      if (!current) return;
      sink.settings(snapshot.notifications);
      sink.error(null);
    },
    (cause: unknown) => {
      if (current) sink.error(errorMessage(cause, "Could not load notification settings."));
    },
  );
  return () => {
    current = false;
  };
}

/** Shows the new settings at once and saves them, going back to `before` if saving fails. */
export function saveNotificationSettings(
  api: NotificationsApi,
  before: NotificationSettings,
  next: NotificationSettings,
  sink: SettingsSink & { saving(value: boolean): void },
): Promise<void> {
  sink.settings(next);
  sink.saving(true);
  sink.error(null);
  if (!api.alerts) return Promise.resolve();
  return api.alerts({ action: "set-notifications", settings: next }).then(
    (snapshot) => {
      sink.settings(snapshot.notifications);
      sink.saving(false);
    },
    (cause: unknown) => {
      sink.settings(before);
      sink.error(errorMessage(cause, "Could not save notification settings. Try again."));
      sink.saving(false);
    },
  );
}

/** Settings → Notifications: which alerts reach the operating system, and how much they show. */
export function NotificationSettingsSection({
  api,
  active,
}: {
  api?: NotificationsApi | undefined;
  /** True while this Settings page is shown; the settings load the first time it is. */
  active: boolean;
}) {
  const id = useId();
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const loaded = settings !== null;

  useEffect(() => {
    if (!api || !active || loaded) return;
    return loadNotificationSettings(api, { settings: setSettings, error: setError });
  }, [api, active, loaded]);

  const save = (next: NotificationSettings) => {
    if (!api || saving || !settings) return;
    saveNotificationSettings(api, settings, next, {
      settings: setSettings,
      error: setError,
      saving: setSaving,
    });
  };

  return (
    <section className="settings-section" aria-labelledby={id}>
      <SettingsHeader
        page="notifications"
        id={id}
        tip="The Code60 desktop app shows these as system notifications while its window is closed or in the background, with a badge for items that need you."
      />
      {error && <ErrorNotice message={error} />}
      <fieldset disabled={!settings || saving} className="database-dependent-controls">
        <legend className="sr-only">Notification settings</legend>
        <SettingsCard title="Notify Me">
          {notificationEvents.map((event) => (
            <div key={event.key} className="settings-row">
              <CarbonSwitch
                labelText={
                  <span className="settings-label">
                    <span id={`${id}-${event.key}-label`}>{event.label}</span>
                    <ControlDescription id={`${id}-${event.key}`}>
                      {event.description}
                    </ControlDescription>
                  </span>
                }
                checked={settings?.[event.key] ?? false}
                aria-labelledby={`${id}-${event.key}-label`}
                aria-describedby={`${id}-${event.key}`}
                onChange={(checked) => settings && save({ ...settings, [event.key]: checked })}
              />
            </div>
          ))}
        </SettingsCard>
        <SettingsCard title="What Notifications Show">
          <div className="settings-row" role="radiogroup" aria-labelledby={`${id}-detail`}>
            <span id={`${id}-detail`} className="sr-only">
              Notification detail
            </span>
            {notificationDetails.map((detail) => (
              <div key={detail.id} className="settings-row">
                <CarbonRadioButton
                  labelText={
                    <span className="settings-label">
                      <span>{detail.label}</span>
                      <ControlDescription>{detail.description}</ControlDescription>
                    </span>
                  }
                  name={`${id}-notification-detail`}
                  value={detail.id}
                  checked={settings?.detail === detail.id}
                  onChange={() => settings && save({ ...settings, detail: detail.id })}
                />
              </div>
            ))}
          </div>
        </SettingsCard>
      </fieldset>
    </section>
  );
}
