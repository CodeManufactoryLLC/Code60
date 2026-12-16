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

/** Binds the GitHub switch once the snapshot has arrived and the backend can save it. */
export function githubAutoApprovalSaver(
  api: { setGithubAutoApproval?: AutoApprovalChange | undefined },
  ready: boolean,
): AutoApprovalChange | undefined {
  const save = api.setGithubAutoApproval;
  return ready && save ? (enabled) => save(enabled) : undefined;
}

/**
 * Settings → Auto-Approve: whether orchestration chats and their workers ask before acting, and,
 * separately, whether Code60 asks before each change an agent makes on GitHub.
 */
export function AutoApproveSettings({
  enabled,
  onChange,
  github = false,
  onGithubChange,
}: {
  enabled: boolean;
  /** Absent until the backend snapshot arrives; the switch stays disabled until then. */
  onChange?: AutoApprovalChange | undefined;
  github?: boolean;
  onGithubChange?: AutoApprovalChange | undefined;
}) {
  const id = useId();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [githubSaving, setGithubSaving] = useState(false);
  const [githubFailed, setGithubFailed] = useState(false);
  return (
    <section className="settings-section" aria-labelledby={`${id}-heading`}>
      <SettingsHeader page="auto-approve" id={`${id}-heading`} />
      <SettingsCard>
        <div className="settings-row">
          <CarbonSwitch
            labelText={
              <span className="settings-label">
                <span id={`${id}-label`}>Auto-approve permission requests</span>
                <ControlDescription id={`${id}-description`}>
                  Applies to Relay, Custom Assistants, project chats and their workers. When off,
                  choose Allow once, Allow for this session or Deny in the conversation that asks.
                  Manual runs and scheduled automations keep their own policies.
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
        <div className="settings-row">
          <CarbonSwitch
            labelText={
              <span className="settings-label">
                <span id={`${id}-github-label`}>Auto-approve GitHub changes by agents</span>
                <ControlDescription id={`${id}-github-description`}>
                  Comments, merges, closes and reruns that a project chat's agent makes with your
                  GitHub connection. When off, Code60 asks in the chat before each one, even when
                  the switch above is on.
                </ControlDescription>
              </span>
            }
            checked={github}
            disabled={githubSaving || !onGithubChange}
            aria-labelledby={`${id}-github-label`}
            aria-describedby={`${id}-github-description`}
            onChange={(checked) =>
              void saveAutoApproval(checked, onGithubChange, {
                saving: setGithubSaving,
                failed: setGithubFailed,
              })
            }
          />
        </div>
        {githubFailed && <ErrorNotice message="Could not save GitHub auto-approve. Try again." />}
      </SettingsCard>
    </section>
  );
}
