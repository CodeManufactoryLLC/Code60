import { ProgressIndicator, ProgressStep } from "@carbon/react";
import { useEffect, useState } from "react";
import {
  FACTORY_DEFAULT_SETTINGS,
  type Factory,
  type FactoryRepositorySettings,
  type FactorySettings,
} from "../../../bridge/index.js";
import { Button as AppButton, ErrorNotice, Modal, TextInput } from "../../kit.js";
import type { ModelSource } from "../build-models.js";
import { type PluginProject, projectLabel } from "../projects.js";
import { FactoryFields, GROUP_TITLES, PermissionWarning } from "./factory-fields.js";
import {
  draftSettings,
  SETTINGS_GROUPS,
  type SettingsDraft,
  type SettingsProblem,
  settingsDraft,
  settingsGroup,
  suggestedDraft,
} from "./factory-model.js";

/** The wizard's steps, in the order a person always takes them. */
export const WIZARD_STEPS: readonly string[] = [
  "Project",
  ...SETTINGS_GROUPS.map((group) => GROUP_TITLES[group]),
];

/**
 * New Factory for a project with none yet: its project, then its Build, Review and Merge
 * settings. Create saves the settings and turns the Factory on.
 */
export function FactoryWizard({
  models,
  providers,
  suggested,
  project,
  busy,
  error,
  onCreate,
  onClose,
}: {
  models?: ModelSource | undefined;
  providers?: Factory["providers"];
  /** The base branch and merge method GitHub reports for the repository, once it was read. */
  suggested?: FactoryRepositorySettings | undefined;
  project: PluginProject;
  busy: boolean;
  /** Why the last attempt to create the Factory failed, if it did. */
  error: string | undefined;
  onCreate(settings: FactorySettings): void;
  onClose(): void;
}) {
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState(() => settingsDraft(FACTORY_DEFAULT_SETTINGS));
  const [problem, setProblem] = useState<SettingsProblem>();
  useEffect(() => {
    if (suggested) setDraft((current) => suggestedDraft(current, suggested));
  }, [suggested]);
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
    else if (!("field" in result)) onCreate(result);
  };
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
          <AppButton variant="primary" disabled={busy} onClick={next}>
            {last ? "Create" : "Next"}
          </AppButton>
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
      {step === 0 && <TextInput labelText="Project" value={projectLabel(project.path)} readOnly />}
      {group && (
        <FactoryFields
          models={models}
          providers={providers}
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
