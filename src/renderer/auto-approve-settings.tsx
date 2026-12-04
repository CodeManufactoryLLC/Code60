import { useId, useState } from "react";
import { Switch as CarbonSwitch } from "./carbon/switch.js";
import { ErrorNotice } from "./error-notice.js";
import { ControlDescription } from "./overlays.js";
import { SettingsCard, SettingsHeader } from "./settings-layout.js";

type AutoApprovalChange = (enabled: boolean) => Promise<void>;

/** Binds the backend call once its snapshot has arrived; before that the switch stays disabled. */
export function autoApprovalSaver(
  api: { setOrchestrationAutoApproval: AutoApprovalChange },
  ready: boolean,
): AutoApprovalChange | undefined {
  return ready ? (enabled) => api.setOrchestrationAutoApproval(enabled) : undefined;
}

/** Saves the switch, holding it disabled meanwhile and reporting a failed save. */
export async function saveAutoApproval(
  enabled: boolean,
  onChange: AutoApprovalChange | undefined,
  status: { saving(saving: boolean): void; failed(failed: boolean): void },
): Promise<void> {
  if (!onChange) return;
  status.saving(true);
  status.failed(false);
  try {
    await onChange(enabled);
  } catch {
    status.failed(true);
  } finally {
    status.saving(false);
  }
}

/** Settings → Auto-Approve: whether orchestration chats and their workers ask before acting. */
export function AutoApproveSettings({
  enabled,
  onChange,
}: {
  enabled: boolean;
  /** Absent until the backend snapshot arrives; the switch stays disabled until then. */
  onChange?: AutoApprovalChange | undefined;
}) {
  const id = useId();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <section className="settings-section" aria-labelledby={`${id}-heading`}>
      <SettingsHeader page="auto-approve" id={`${id}-heading`} />
      <SettingsCard title="Permission requests">
        <div className="settings-row">
          <CarbonSwitch
            labelText={
              <span className="settings-label">
                <span id={`${id}-label`}>Auto-approve permission requests</span>
                <ControlDescription id={`${id}-description`}>
                  Applies to Relay, Custom Assistants, project chats and their workers. When off,
                  choose Allow once or Deny in the conversation that asks. Manual runs and scheduled
                  automations keep their own policies.
                </ControlDescription>
              </span>
            }
            checked={enabled}
            disabled={saving || !onChange}
            aria-labelledby={`${id}-label`}
            aria-describedby={`${id}-description`}
            onChange={(checked) =>
              void saveAutoApproval(checked, onChange, { saving: setSaving, failed: setFailed })
            }
          />
        </div>
        {failed && <ErrorNotice message="Could not save auto-approve. Try again." />}
      </SettingsCard>
    </section>
  );
}
