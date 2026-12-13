import { ProgressIndicator, ProgressStep, SelectItem } from "@carbon/react";
import { useState } from "react";
import { FACTORY_DEFAULT_SETTINGS, type FactorySettings } from "../../../bridge/index.js";
import { Button as AppButton, ErrorNotice, Modal, Select } from "../../kit.js";
import { type PluginProject, projectLabel } from "../projects.js";
import { FactoryFields, GROUP_TITLES, PermissionWarning } from "./factory-fields.js";
import {
  draftSettings,
  SETTINGS_GROUPS,
  type SettingsDraft,
  type SettingsProblem,
  settingsDraft,
  settingsGroup,
} from "./factory-model.js";

/** The wizard's steps, in the order a person always takes them. */
export const WIZARD_STEPS: readonly string[] = [
  "Project",
  ...SETTINGS_GROUPS.map((group) => GROUP_TITLES[group]),
];

/**
 * New Factory: choose a project, then its Build, Review and Merge settings. Create Factory saves
 * the settings and turns the Factory on.
 */
export function FactoryWizard({
  candidates,
  busy,
  error,
  onCreate,
  onOpenProject,
  onClose,
}: {
  /** Projects with no Factory yet. */
  candidates: readonly PluginProject[];
  busy: boolean;
  /** Why the last attempt to create the Factory failed, if it did. */
  error: string | undefined;
  onCreate(projectId: string, settings: FactorySettings): void;
  onOpenProject(): void;
  onClose(): void;
}) {
  const [step, setStep] = useState(0);
  const [projectId, setProjectId] = useState(candidates[0]?.id ?? "");
  const [draft, setDraft] = useState(() => settingsDraft(FACTORY_DEFAULT_SETTINGS));
  const [problem, setProblem] = useState<SettingsProblem>();
  const change = (patch: Partial<SettingsDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));
  const last = step === WIZARD_STEPS.length - 1;
  const group = SETTINGS_GROUPS[step - 1];
  const next = () => {
    const result = draftSettings(draft);
    if ("field" in result) {
      const at = SETTINGS_GROUPS.indexOf(settingsGroup(result.field)) + 1;
      // A problem in a later step waits until the person reaches that step.
      if (at <= step) {
        setStep(at);
        setProblem(result);
        return;
      }
    }
    setProblem(undefined);
    if (!last) setStep(step + 1);
    else if (!("field" in result)) onCreate(projectId, result);
  };
  const empty = candidates.length === 0;
  return (
    <Modal
      title="New Factory"
      busy={busy}
      className="factory-dialog"
      onClose={onClose}
      footer={
        <>
          <AppButton
            variant="secondary"
            disabled={busy}
            onClick={step > 0 ? () => setStep(step - 1) : onClose}
          >
            {step > 0 ? "Back" : "Cancel"}
          </AppButton>
          {empty ? (
            <AppButton
              variant="primary"
              onClick={() => {
                onClose();
                onOpenProject();
              }}
            >
              Add Project
            </AppButton>
          ) : (
            <AppButton variant="primary" disabled={busy} onClick={next}>
              {last ? "Create Factory" : "Next"}
            </AppButton>
          )}
        </>
      }
    >
      <ProgressIndicator
        className="factory-wizard-progress"
        currentIndex={step}
        spaceEqually
        aria-label="New Factory steps"
      >
        {WIZARD_STEPS.map((label) => (
          <ProgressStep key={label} label={label} />
        ))}
      </ProgressIndicator>
      {error && <ErrorNotice message={error} />}
      {step === 0 &&
        (empty ? (
          <p className="empty">Every project has a Factory.</p>
        ) : (
          <Select
            labelText="Project"
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
          >
            {candidates.map((project) => (
              <SelectItem key={project.id} value={project.id} text={projectLabel(project.path)} />
            ))}
          </Select>
        ))}
      {group && (
        <FactoryFields
          group={group}
          draft={draft}
          problem={problem}
          heading={false}
          onChange={change}
        />
      )}
      {group === "build" && !draft.autoApprove && <PermissionWarning />}
    </Modal>
  );
}
