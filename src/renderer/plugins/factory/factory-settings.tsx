import { useState } from "react";
import type { Factory, FactorySettings } from "../../../bridge/index.js";
import { Switch } from "../../kit.js";
import type { ModelSource } from "../build-models.js";
import { FactoryFields, PermissionWarning } from "./factory-fields.js";
import {
  draftSettings,
  SETTINGS_GROUPS,
  type SettingsDraft,
  type SettingsProblem,
  settingsDraft,
} from "./factory-model.js";

/** The settings form, so a Save button outside it can submit it. */
export const FACTORY_SETTINGS_FORM_ID = "factory-settings-form";

export type FactoryRead =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; factory: Factory };

/**
 * One project's Factory: its switch and its settings. It keeps its
 * own draft, so a Factory step leaves the person's typing alone until Save.
 */
export function FactorySettingsForm({
  models,
  factory,
  onSave,
}: {
  models?: ModelSource | undefined;
  factory: Factory;
  onSave(settings: FactorySettings, enabled: boolean): void;
}) {
  const [draft, setDraft] = useState(() => settingsDraft(factory.settings));
  const [enabled, setEnabled] = useState(factory.enabled);
  const [problem, setProblem] = useState<SettingsProblem>();
  const change = (patch: Partial<SettingsDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));
  return (
    <form
      id={FACTORY_SETTINGS_FORM_ID}
      className="factory-settings"
      aria-label="Factory settings"
      // The fields show Carbon's messages, so the form turns off the browser's own number check.
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const next = draftSettings(draft);
        if ("field" in next) return setProblem(next);
        setProblem(undefined);
        onSave(next, enabled);
      }}
    >
      <div className="factory-switch">
        <Switch id="factory-enabled" labelText="Factory" checked={enabled} onChange={setEnabled} />
        {enabled && !draft.autoApprove && <PermissionWarning />}
      </div>
      {SETTINGS_GROUPS.map((group) => (
        <FactoryFields
          models={models}
          key={group}
          group={group}
          draft={draft}
          problem={problem}
          providers={factory.providers}
          onChange={change}
        />
      ))}
    </form>
  );
}
