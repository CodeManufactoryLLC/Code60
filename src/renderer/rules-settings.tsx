import { useEffect, useId, useState } from "react";
import { GLOBAL_RULES_LIMIT } from "../bridge/index.js";
import { Textarea as CarbonTextArea } from "./carbon/textarea.js";
import { ErrorNotice } from "./error-notice.js";
import { SettingsCard, SettingsHeader } from "./settings-layout.js";

/** The backend calls Settings → Rules needs; absent until the application is connected. */
export interface RulesApi {
  readGlobalRules(): Promise<{ rules: string }>;
  saveGlobalRules(rules: string): Promise<void>;
}

/** What the page shows for a draft: whether Save is offered, and why not when it is not. */
export function rulesDraftState(
  saved: string | null,
  draft: string,
  saving: boolean,
): { canSave: boolean; reason?: string } {
  if (saved === null) return { canSave: false, reason: "Rules are not loaded." };
  if (saving) return { canSave: false, reason: "Saving." };
  if (draft.trim().length > GLOBAL_RULES_LIMIT)
    return { canSave: false, reason: `Rules can hold ${GLOBAL_RULES_LIMIT} characters at most.` };
  if (draft.trim() === saved) return { canSave: false, reason: "No changes to save." };
  return { canSave: true };
}

/** Settings → Rules: natural-language rules that Code60 sends to every agent. */
export function RulesSettings({
  api,
  active,
}: {
  api?: RulesApi | undefined;
  /** True while this Settings page is shown; the rules load the first time it is. */
  active: boolean;
}) {
  const id = useId();
  /** The rules as last read or saved; null until the first read finishes. */
  const [saved, setSaved] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const loaded = saved !== null;

  // `attempt` restarts the read after a failure.
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt is a retry trigger
  useEffect(() => {
    if (!api || !active || loaded) return;
    let current = true;
    api.readGlobalRules().then(
      ({ rules }) => {
        if (!current) return;
        setSaved(rules);
        setDraft(rules);
        setError(null);
      },
      () => {
        if (current) setError("Could not load rules.");
      },
    );
    return () => {
      current = false;
    };
  }, [api, active, loaded, attempt]);

  const state = rulesDraftState(saved, draft, saving);
  const save = () => {
    if (!api || !state.canSave) return;
    const rules = draft.trim();
    setSaving(true);
    setError(null);
    api.saveGlobalRules(rules).then(
      () => {
        setSaved(rules);
        setSaving(false);
      },
      () => {
        setError("Could not save rules. Try again.");
        setSaving(false);
      },
    );
  };

  return (
    <section className="settings-section" aria-labelledby={`${id}-heading`}>
      <SettingsHeader
        page="rules"
        id={`${id}-heading`}
        tip="Code60 sends these rules at the start of each turn to Relay, Custom Assistants, project chats and their workers, in every project. A change applies from the next turn. Scheduled jobs and workflows do not receive them."
        primaryAction={{
          label: "Save",
          disabled: !state.canSave,
          reason: state.reason,
          run: save,
        }}
      />
      <SettingsCard>
        <div className="settings-row rules-settings-row">
          <label htmlFor={`${id}-rules`}>Rules for all agents</label>
          <CarbonTextArea
            id={`${id}-rules`}
            className="rules-settings-text"
            rows={14}
            enableCounter
            maxCount={GLOBAL_RULES_LIMIT}
            placeholder={
              "One rule per line, in plain language. For example:\nWrite commit messages in the imperative mood.\nAsk before you add a dependency."
            }
            value={draft}
            disabled={!loaded || saving}
            onChange={(event) => setDraft(event.target.value)}
          />
        </div>
        {error && (
          <ErrorNotice
            message={error}
            action={
              loaded
                ? undefined
                : { label: "Try again", onClick: () => setAttempt((count) => count + 1) }
            }
          />
        )}
      </SettingsCard>
    </section>
  );
}
