import { useState } from "react";
import type { Factory, FactorySettings } from "../../../bridge/index.js";
import { Button as AppButton, ErrorNotice, Modal, Switch } from "../../kit.js";
import { FactoryFields, PermissionWarning } from "./factory-fields.js";
import {
  draftSettings,
  factoryNotes,
  SETTINGS_GROUPS,
  type SettingsDraft,
  type SettingsProblem,
  settingsDraft,
} from "./factory-model.js";

const FORM_ID = "factory-settings-form";

export type FactoryRead =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; factory: Factory };

/**
 * One project's Factory: what it last did to each task, its switch and its settings. It keeps its
 * own draft, so a Factory step leaves the person's typing alone until Save.
 */
export function FactorySettingsForm({
  factory,
  onSave,
}: {
  factory: Factory;
  onSave(settings: FactorySettings, enabled: boolean): void;
}) {
  const [draft, setDraft] = useState(() => settingsDraft(factory.settings));
  const [enabled, setEnabled] = useState(factory.enabled);
  const [problem, setProblem] = useState<SettingsProblem>();
  const notes = factoryNotes(factory);
  const change = (patch: Partial<SettingsDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));
  return (
    <>
      {notes.length > 0 && (
        <section className="factory-group" aria-labelledby="factory-updates">
          <h3 id="factory-updates">Task updates</h3>
          <ul className="factory-updates">
            {notes.map((entry) => (
              <li key={entry.taskId}>
                <strong>{entry.name}</strong>: {entry.note}
              </li>
            ))}
          </ul>
        </section>
      )}
      <form
        id={FORM_ID}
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
          <Switch
            id="factory-enabled"
            labelText="Factory"
            checked={enabled}
            onChange={setEnabled}
          />
          {enabled && !draft.autoApprove && <PermissionWarning />}
        </div>
        {SETTINGS_GROUPS.map((group) => (
          <FactoryFields
            key={group}
            group={group}
            draft={draft}
            problem={problem}
            onChange={change}
          />
        ))}
      </form>
    </>
  );
}

/** The settings dialog that a card's gear button opens. */
export function FactorySettingsDialog({
  name,
  read,
  busy,
  error,
  onSave,
  onClose,
}: {
  name: string;
  read: FactoryRead;
  busy: boolean;
  /** Why the last save failed, if it did. */
  error: string | undefined;
  onSave(settings: FactorySettings, enabled: boolean): void;
  onClose(): void;
}) {
  return (
    <Modal
      title={`${name} settings`}
      busy={busy}
      className="factory-dialog"
      onClose={onClose}
      footer={
        <>
          <AppButton variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </AppButton>
          <AppButton
            variant="primary"
            type="submit"
            form={FORM_ID}
            disabled={busy || read.state !== "ready"}
          >
            Save
          </AppButton>
        </>
      }
    >
      {error && <ErrorNotice message={error} />}
      {read.state === "loading" && <p className="empty">Reading the Factory…</p>}
      {read.state === "failed" && <ErrorNotice message={read.error} />}
      {read.state === "ready" && (
        <FactorySettingsForm key={read.factory.revision} factory={read.factory} onSave={onSave} />
      )}
    </Modal>
  );
}
