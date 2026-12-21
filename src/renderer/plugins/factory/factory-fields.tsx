import { Checkbox, InlineNotification, NumberInput, SelectItem } from "@carbon/react";
import { FACTORY_LIMITS, type Factory } from "../../../bridge/index.js";
import { Select, Textarea, TextInput } from "../../kit.js";
import { type ModelSource, useBuildModels } from "../build-models.js";
import {
  buildWithChoices,
  MERGE_METHODS,
  type SettingsDraft,
  type SettingsGroup,
  type SettingsProblem,
  wholeNumberMessage,
} from "./factory-model.js";

type NumberField = "maxMinutes" | "maxAttempts" | "buildsAtOnce" | "maxReviews";

export const GROUP_TITLES: Record<SettingsGroup, string> = {
  build: "Build",
  review: "Review",
  merge: "Merge",
};

/** Shown while a Factory that is on, or about to be, must ask for every permission. */
export function PermissionWarning() {
  return (
    <InlineNotification
      kind="warning"
      role="status"
      lowContrast
      hideCloseButton
      title="Builds will stall"
    />
  );
}

/**
 * One group of Factory settings: Build, Review or Merge. The Factory detail page shows all three,
 * and the New Factory wizard shows one per step.
 */
export function FactoryFields({
  models,
  group,
  draft,
  problem,
  heading = true,
  providers,
  onChange,
}: {
  models?: ModelSource | undefined;
  group: SettingsGroup;
  draft: SettingsDraft;
  problem: SettingsProblem | undefined;
  /** The wizard names the group in its steps, so it leaves the heading out. */
  heading?: boolean;
  /** Code60's providers, for Build with; without them the field is left out. */
  providers?: Factory["providers"];
  onChange(patch: Partial<SettingsDraft>): void;
}) {
  const invalid = (field: keyof SettingsDraft) =>
    problem?.field === field ? { invalid: true, invalidText: problem.message } : {};
  const number = (field: NumberField, label: string, max?: number) => (
    <NumberInput
      id={`factory-${field}`}
      label={label}
      min={1}
      {...(max === undefined ? {} : { max })}
      step={1}
      allowEmpty
      value={draft[field]}
      onChange={(_event, { value }) => onChange({ [field]: String(value) })}
      // Carbon marks a value out of range as the person types it, so the message is always there.
      invalid={problem?.field === field}
      invalidText={wholeNumberMessage(max)}
    />
  );
  const title = heading && <h3 id={`factory-${group}`}>{GROUP_TITLES[group]}</h3>;
  const label = heading ? { "aria-labelledby": `factory-${group}` } : {};
  if (group === "build")
    return (
      <section className="factory-group" {...label}>
        {title}
        <TextInput
          className="field-name"
          labelText="Base branch"
          value={draft.baseBranch}
          onChange={(event) => onChange({ baseBranch: event.target.value })}
          {...invalid("baseBranch")}
        />
        {providers && (
          <Select
            className="field-name"
            labelText="Build with"
            helperText={
              draft.provider
                ? "These defaults apply when a build starts unless the spec names its own provider."
                : "Choose a connected provider to set a default model and reasoning level."
            }
            value={draft.provider}
            onChange={(event) => onChange({ provider: event.target.value, modelSettings: [] })}
            {...invalid("provider")}
          >
            {buildWithChoices(providers, draft.provider).map((choice) => (
              <SelectItem key={choice.value} value={choice.value} text={choice.label} />
            ))}
          </Select>
        )}
        {models && draft.provider && (
          <DefaultModelFields
            key={draft.provider}
            {...models}
            provider={draft.provider}
            connected={!!providers?.some((entry) => entry.id === draft.provider && entry.ready)}
            chosen={draft.modelSettings}
            onChange={(modelSettings) => onChange({ modelSettings })}
          />
        )}
        <TextInput
          className="field-command"
          labelText="Check command"
          value={draft.checkCommand}
          onChange={(event) => onChange({ checkCommand: event.target.value })}
          {...invalid("checkCommand")}
        />
        <p className="factory-gate-note">
          Building's gate on the Factory line decides when builds start.
        </p>
        <div className="factory-numbers">
          {number("buildsAtOnce", "Builds at once")}
          {number("maxMinutes", "Agent-minutes per build", FACTORY_LIMITS.maxMinutes)}
          {number("maxAttempts", "Builds per spec (optional)", FACTORY_LIMITS.maxAttempts)}
        </div>
        <p className="factory-gate-note">
          Every active agent draws from the same build allowance, including parallel work, reviews
          and repairs. Pauses and waits for you are free. Leave optional counts blank to use the
          allowance alone. Each build at once has its own worktree. Approved pull requests merge one
          at a time, and each is brought up to the base branch first.
        </p>
        <Checkbox
          id="factory-auto-approve"
          labelText="Let build agents edit files and run commands without asking"
          checked={draft.autoApprove}
          onChange={(_event, { checked }) => onChange({ autoApprove: checked })}
        />
        <Checkbox
          id="factory-spec-in-repository"
          labelText="Add each spec to its pull request"
          checked={draft.specInRepository}
          onChange={(_event, { checked }) => onChange({ specInRepository: checked })}
        />
        <p className="factory-gate-note">
          The spec goes in .code60/specs as it was when built, so anyone who can read the repository
          can read its design and plan. Notes and files attached to the spec stay in Code60.
        </p>
      </section>
    );
  if (group === "review")
    return (
      <section className="factory-group" {...label}>
        {title}
        <div className="factory-numbers">
          {number("maxReviews", "Reviews per spec (optional)", FACTORY_LIMITS.maxReviews)}
        </div>
        <Textarea
          labelText="Reviewer notes"
          hideLabel={false}
          rows={3}
          value={draft.reviewNotes}
          onChange={(event) => onChange({ reviewNotes: event.target.value })}
          {...invalid("reviewNotes")}
        />
      </section>
    );
  return (
    <section className="factory-group" {...label}>
      {title}
      <p className="factory-gate-note">
        Deploying's gate on the Factory line decides whether merges wait for a person.
      </p>
      <Select
        className="field-choice"
        labelText="Merge method"
        value={draft.mergeMethod}
        onChange={(event) => onChange({ mergeMethod: event.target.value })}
        {...invalid("mergeMethod")}
      >
        {MERGE_METHODS.map((method) => (
          <SelectItem
            key={method}
            value={method}
            text={`${method[0]?.toUpperCase()}${method.slice(1)}`}
          />
        ))}
      </Select>
      <Checkbox
        id="factory-hold-protected"
        labelText="Leave changes to protected paths for me to merge"
        checked={draft.holdProtectedPaths}
        onChange={(_event, { checked }) => onChange({ holdProtectedPaths: checked })}
      />
      <TextInput
        labelText="More protected paths"
        value={draft.protectedPaths}
        disabled={!draft.holdProtectedPaths}
        onChange={(event) => onChange({ protectedPaths: event.target.value })}
        {...invalid("protectedPaths")}
      />
      <Checkbox
        id="factory-require-checks"
        labelText="Require at least one check"
        checked={draft.requireChecks}
        onChange={(_event, { checked }) => onChange({ requireChecks: checked })}
      />
    </section>
  );
}

function DefaultModelFields(props: Parameters<typeof useBuildModels>[0]) {
  const { fields } = useBuildModels(props);
  return (
    <>
      {!props.connected && <p role="status">Connect this provider to choose a default model.</p>}
      {fields}
    </>
  );
}
