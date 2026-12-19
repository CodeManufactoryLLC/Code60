import { NumberInput, RadioButton, RadioButtonGroup } from "@carbon/react";
import { useId, useState } from "react";
import {
  FACTORY_LINE_LIMITS,
  type FactoryLineGate,
  type FactoryLineStage,
  lineUpstream,
} from "../../../bridge/index.js";
import { Button as AppButton, ErrorNotice, errorMessage, Modal, Switch } from "../../kit.js";
import { trajectoryLabel, trajectoryName } from "../spec-trajectory.js";
import { type GateDraft, gateDraft, parseGateDraft } from "./factory-line-gates.js";

/** What the system does when its gate pulls a spec into each stage. */
const SYSTEM_PULLS: Readonly<Record<FactoryLineStage, string>> = {
  intent: "Specs enter Intent only when a person makes one.",
  requirements: "The Work Owner of the spec that waited longest writes its intent.",
  design: "The Work Owner of the spec that waited longest writes its requirements.",
  plan: "The Work Owner of the spec that waited longest writes its design.",
  ready: "The Work Owner of the spec that waited longest writes its plan, and then it is approved.",
  "factory-queued": "The Ready spec that waited longest joins its project's Factory queue.",
  "factory-building": "Each Factory starts the build of its first queued spec.",
  "factory-review": "The Factory pushes a finished build and opens its pull request.",
  "factory-deploying": "The Factory merges a pull request its reviewer approved.",
  done: "The Factory calls a spec done once its merge commit's checks pass.",
};

/**
 * One stage's gate: who moves specs into it (a person, with play on each spec in the stage before,
 * or the system, one spec every few minutes), and its backpressure limit, apart from who moves
 * them. Intent's gate is always a person's. Save sends the gate; a failed save says why and keeps
 * the dialog open.
 */
export function FactoryGateDialog({
  stage,
  gate,
  onSave,
  onClose,
}: {
  stage: FactoryLineStage;
  gate: FactoryLineGate;
  onSave(gate: FactoryLineGate): Promise<unknown>;
  onClose(): void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<GateDraft>(() => gateDraft(gate));
  const [problem, setProblem] = useState<{ field: string; message: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const change = (patch: Partial<GateDraft>) => {
    setDraft((shown) => ({ ...shown, ...patch }));
    setProblem(undefined);
  };
  const upstream = lineUpstream(stage);
  const name = trajectoryName(stage);
  const fixed = stage === "intent";
  const save = async () => {
    const parsed = parseGateDraft(draft, gate);
    if ("field" in parsed) return setProblem(parsed);
    setBusy(true);
    setError("");
    try {
      await onSave(parsed.gate);
      onClose();
    } catch (cause) {
      setError(`Could not save the gate. ${errorMessage(cause, "Try again.")}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`${trajectoryLabel(stage)} gate`}
      busy={busy}
      size="sm"
      className="factory-gate-modal"
      closeLabel="Close"
      onClose={onClose}
      footer={
        <>
          <AppButton type="button" variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </AppButton>
          <AppButton type="button" variant="primary" disabled={busy} onClick={() => void save()}>
            Save
          </AppButton>
        </>
      }
    >
      <div className="factory-gate-fields">
        <p>
          {upstream
            ? `Who moves specs from ${trajectoryName(upstream)} into ${name}.`
            : "Who brings new specs onto the line."}
        </p>
        <RadioButtonGroup
          legendText="Control"
          name={`${id}-control`}
          orientation="vertical"
          valueSelected={draft.control}
          disabled={fixed}
          onChange={(value) => change({ control: value === "system" ? "system" : "human" })}
        >
          <RadioButton
            id={`${id}-human`}
            value="human"
            labelText="Human: a person approves each move with play"
          />
          <RadioButton
            id={`${id}-system`}
            value="system"
            labelText="System: Code60 moves specs in on its own"
          />
        </RadioButtonGroup>
        {fixed ? (
          <p className="factory-gate-help">{SYSTEM_PULLS.intent}</p>
        ) : (
          draft.control === "system" && (
            <>
              <p className="factory-gate-help">{SYSTEM_PULLS[stage]}</p>
              <NumberInput
                id={`${id}-minutes`}
                label="Pull a spec every (minutes)"
                min={1}
                max={FACTORY_LINE_LIMITS.everyMinutes}
                step={1}
                allowEmpty
                value={draft.everyMinutes}
                onChange={(_event, { value }) => change({ everyMinutes: String(value) })}
                invalid={problem?.field === "everyMinutes"}
                invalidText={problem?.message}
              />
            </>
          )
        )}
        <Switch
          id={`${id}-backpressure`}
          labelText="Backpressure"
          checked={draft.backpressure}
          onChange={(checked) => change({ backpressure: checked })}
        />
        <p className="factory-gate-help">
          {`With backpressure on, the system pulls nothing into ${name} while it holds the limit, and a person who pulls past it is warned first.`}
        </p>
        {draft.backpressure && (
          <NumberInput
            id={`${id}-limit`}
            label="Limit (specs)"
            min={1}
            max={FACTORY_LINE_LIMITS.backpressure}
            step={1}
            allowEmpty
            value={draft.limit}
            onChange={(_event, { value }) => change({ limit: String(value) })}
            invalid={problem?.field === "limit"}
            invalidText={problem?.message}
          />
        )}
        {error && <ErrorNotice message={error} />}
      </div>
    </Modal>
  );
}

/**
 * Asks before a person pulls a spec past a stage's backpressure limit: Pull anyway goes on, Cancel
 * and Close leave the spec where it is. Either way the caller closes the dialog.
 */
export function BackpressureDialog({
  stage,
  message,
  onPull,
  onClose,
}: {
  stage: FactoryLineStage;
  message: string;
  onPull(): void;
  onClose(): void;
}) {
  return (
    <Modal
      title={`Exceed ${trajectoryName(stage)}'s backpressure?`}
      busy={false}
      size="sm"
      className="factory-backpressure-modal"
      closeLabel="Close"
      onClose={onClose}
      footer={
        <>
          <AppButton type="button" variant="secondary" onClick={onClose}>
            Cancel
          </AppButton>
          <AppButton type="button" variant="primary" onClick={onPull}>
            Pull anyway
          </AppButton>
        </>
      }
    >
      <p>{message}</p>
    </Modal>
  );
}
