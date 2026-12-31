import { useState } from "react";
import { CAMPAIGN_LIMITS, type CampaignLimits } from "../../bridge/index.js";
import { Button } from "../carbon/button.js";
import { Checkbox } from "../carbon/choices.js";
import { TextInput } from "../carbon/fields.js";
import { errorMessage } from "../error-message.js";
import { ErrorNotice } from "../error-notice.js";
import { Modal } from "../modal.js";
import { LimitFields, type LimitsDraft, limitsDraft, limitsOf } from "./campaign-limits.js";

export interface CampaignSettingsActions {
  onRename(title: string): Promise<void>;
  onLimits(limits: CampaignLimits, asDefault: boolean): Promise<void>;
  onArchive(): Promise<void>;
}

export function CampaignSettings({
  title,
  limits,
  onRename,
  onLimits,
  onArchive,
  onClose,
}: CampaignSettingsActions & {
  title: string;
  limits: CampaignLimits;
  onClose(): void;
}) {
  // The Work Owner can name the campaign while this dialog is open.
  const [editedName, setName] = useState<string>();
  const [editedLimits, setDraft] = useState<LimitsDraft>();
  const name = editedName ?? title;
  const draft = editedLimits ?? limitsDraft(limits);
  const [asDefault, setAsDefault] = useState(false);
  const [archive, setArchive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Changing autonomy alone must keep the exact minute count behind the rounded hours.
  const next =
    draft.hours === limitsDraft(limits).hours
      ? { ...limits, autonomy: draft.autonomy }
      : limitsOf(draft);
  const run = async (operation: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await operation();
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
    }
  };
  const save = () => {
    const trimmed = name.trim();
    if (!trimmed || !next) return;
    void run(async () => {
      if (trimmed !== title) {
        await onRename(trimmed);
        setName(undefined);
      }
      if (
        asDefault ||
        next.autonomy !== limits.autonomy ||
        next.dailyMinutes !== limits.dailyMinutes
      ) {
        await onLimits(next, asDefault);
      }
    });
  };
  const confirmArchive = (confirm: boolean) => {
    setError("");
    setArchive(confirm);
  };
  const cancel = () => (archive ? confirmArchive(false) : onClose());
  return (
    <Modal
      title={archive ? `Archive ${title}?` : "Campaign Settings"}
      size="sm"
      busy={busy}
      initialFocus={archive ? ".cds--btn--secondary" : "input"}
      onClose={cancel}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={cancel}>
            Cancel
          </Button>
          {archive ? (
            <Button className="destructive" disabled={busy} onClick={() => void run(onArchive)}>
              Archive
            </Button>
          ) : (
            <Button variant="primary" disabled={busy || !name.trim() || !next} onClick={save}>
              Save
            </Button>
          )}
        </>
      }
    >
      {archive ? (
        <p>Its agents stop. Files, tasks and branches are kept. Settings, Archive restores it.</p>
      ) : (
        <div className="campaign-create">
          <TextInput
            labelText="Name"
            value={name}
            disabled={busy}
            maxLength={CAMPAIGN_LIMITS.title}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) save();
            }}
          />
          <LimitFields value={draft} disabled={busy} help onChange={setDraft} />
          <Checkbox
            labelText="Use these limits for new campaigns"
            checked={asDefault}
            disabled={busy}
            onChange={(event) => setAsDefault(event.target.checked)}
          />
          <div>
            <Button
              variant="quiet"
              className="destructive small"
              disabled={busy}
              onClick={() => confirmArchive(true)}
            >
              Archive campaign
            </Button>
          </div>
        </div>
      )}
      {error && <ErrorNotice message={error} />}
    </Modal>
  );
}
