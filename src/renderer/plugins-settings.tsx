import { useId, useState } from "react";
import { PLUGINS, type PluginEnabled, type PluginId } from "../bridge/index.js";
import { Switch as CarbonSwitch } from "./carbon/switch.js";
import { ErrorNotice } from "./error-notice.js";
import { ControlDescription } from "./overlays.js";
import { SettingsCard, SettingsHeader } from "./settings-layout.js";

type PluginChange = (request: PluginEnabled) => Promise<void>;

/** Binds the backend call once its snapshot has arrived; before that the switches stay disabled. */
export function pluginSaver(
  api: { setPluginEnabled: PluginChange },
  ready: boolean,
): PluginChange | undefined {
  return ready ? (request) => api.setPluginEnabled(request) : undefined;
}

/** Saves one switch, holding it disabled meanwhile and reporting which plugin failed to save. */
export async function savePlugin(
  request: PluginEnabled,
  onChange: PluginChange | undefined,
  status: { saving(plugin: PluginId | null): void; failed(plugin: PluginId | null): void },
): Promise<void> {
  if (!onChange) return;
  status.saving(request.plugin);
  status.failed(null);
  try {
    await onChange(request);
  } catch {
    status.failed(request.plugin);
  } finally {
    status.saving(null);
  }
}

/** Settings → Plugins: one switch per first-party plugin (KB-ARCH-016). */
export function PluginsSettings({
  states,
  onChange,
}: {
  /** Absent until the backend snapshot arrives; every plugin then shows its default. */
  states: Partial<Record<PluginId, boolean>> | undefined;
  /** Absent until the backend snapshot arrives; the switches stay disabled until then. */
  onChange?: PluginChange | undefined;
}) {
  const id = useId();
  const [saving, setSaving] = useState<PluginId | null>(null);
  const [failed, setFailed] = useState<PluginId | null>(null);
  const failedLabel = PLUGINS.find((plugin) => plugin.id === failed)?.label;
  return (
    <section className="settings-section" aria-labelledby={`${id}-heading`}>
      <SettingsHeader
        page="plugins"
        id={`${id}-heading`}
        tip="Plugins are features built into Code60 that you can switch off. A switched-off plugin leaves the sidebar and Commands; its saved data is kept."
      />
      <SettingsCard>
        {PLUGINS.map((plugin) => (
          <div className="settings-row" key={plugin.id}>
            <CarbonSwitch
              labelText={
                <span className="settings-label">
                  <span id={`${id}-${plugin.id}-label`}>{plugin.label}</span>
                  <ControlDescription id={`${id}-${plugin.id}-description`}>
                    {plugin.capability.purpose}
                  </ControlDescription>
                </span>
              }
              checked={states?.[plugin.id] ?? plugin.defaultEnabled}
              disabled={saving !== null || !onChange}
              aria-labelledby={`${id}-${plugin.id}-label`}
              aria-describedby={`${id}-${plugin.id}-description`}
              onChange={(enabled) =>
                void savePlugin({ plugin: plugin.id, enabled }, onChange, {
                  saving: setSaving,
                  failed: setFailed,
                })
              }
            />
          </div>
        ))}
        {failedLabel && <ErrorNotice message={`Could not save ${failedLabel}. Try again.`} />}
      </SettingsCard>
    </section>
  );
}
