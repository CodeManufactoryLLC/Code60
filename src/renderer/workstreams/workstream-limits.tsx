import { useState } from "react";
import {
  WORKSTREAM_AUTONOMY,
  WORKSTREAM_LIMITS,
  type WorkstreamAutonomy,
  type WorkstreamLimits,
} from "../../bridge/index.js";
import { Button } from "../carbon/button.js";
import { Checkbox } from "../carbon/choices.js";
import { Select, TextInput } from "../carbon/fields.js";
import { errorMessage } from "../error-message.js";
import { ErrorNotice } from "../error-notice.js";
import { Modal } from "../modal.js";

const AUTONOMY: Record<WorkstreamAutonomy, string> = {
  report: "Report only",
  pull_request: "Up to a pull request",
  merge: "Merge",
};

/** The limits as they are typed: hours, empty for no limit. */
export interface LimitsDraft {
  autonomy: WorkstreamAutonomy;
  hours: string;
}
export const limitsDraft = ({ autonomy, dailyMinutes }: WorkstreamLimits): LimitsDraft => ({
  autonomy,
  hours: dailyMinutes === null ? "" : String(Math.round(dailyMinutes / 6) / 10),
});
/** Undefined while the hours are not a number that can be saved. */
export function limitsOf({ autonomy, hours }: LimitsDraft): WorkstreamLimits | undefined {
  if (!hours.trim()) return { autonomy, dailyMinutes: null };
  const minutes = Math.round(Number(hours) * 60);
  return minutes >= 1 && minutes <= WORKSTREAM_LIMITS.dailyMinutes
    ? { autonomy, dailyMinutes: minutes }
    : undefined;
}

export function LimitFields({
  value,
  disabled,
  help = false,
  onChange,
}: {
  value: LimitsDraft;
  disabled: boolean;
  help?: boolean;
  onChange(value: LimitsDraft): void;
}) {
  return (
    <>
      <Select
        labelText="Agents may go without asking"
        value={value.autonomy}
        disabled={disabled}
        {...(help
          ? {
              helperText:
                "This covers Code60's own tools. An agent with a shell could still use your GitHub sign-in. Branch protection on GitHub is the firm way to stop a merge.",
            }
          : {})}
        onChange={(event) =>
          onChange({ ...value, autonomy: event.target.value as WorkstreamAutonomy })
        }
      >
        {WORKSTREAM_AUTONOMY.map((entry) => (
          <option key={entry} value={entry}>
            {AUTONOMY[entry]}
          </option>
        ))}
      </Select>
      <TextInput
        labelText="Agent hours per day"
        type="number"
        min={0.1}
        step={0.1}
        placeholder="No limit"
        value={value.hours}
        disabled={disabled}
        invalid={!limitsOf(value)}
        invalidText={`Enter up to ${WORKSTREAM_LIMITS.dailyMinutes / 60} hours, or leave it empty.`}
        onChange={(event) => onChange({ ...value, hours: event.target.value })}
      />
    </>
  );
}

export function LimitsDialog({
  limits,
  onSave,
  onClose,
}: {
  limits: WorkstreamLimits;
  onSave(limits: WorkstreamLimits, asDefault: boolean): Promise<void>;
  onClose(): void;
}) {
  const [draft, setDraft] = useState(() => limitsDraft(limits));
  const [asDefault, setAsDefault] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const next = limitsOf(draft);
  const save = async () => {
    if (busy || !next) return;
    setBusy(true);
    setError("");
    try {
      await onSave(next, asDefault);
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Limits"
      size="sm"
      busy={busy}
      onClose={onClose}
      footer={
        <Button variant="primary" disabled={busy || !next} onClick={() => void save()}>
          Save
        </Button>
      }
    >
      <div className="workstream-create">
        <LimitFields value={draft} disabled={busy} help onChange={setDraft} />
        <Checkbox
          labelText="Use for new workstreams"
          checked={asDefault}
          disabled={busy}
          onChange={(event) => setAsDefault(event.target.checked)}
        />
        {error && <ErrorNotice message={error} />}
      </div>
    </Modal>
  );
}
