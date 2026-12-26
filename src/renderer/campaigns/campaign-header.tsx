import { type Ref, useState } from "react";
import { CAMPAIGN_LIMITS, type CampaignLimits } from "../../bridge/index.js";
import { Button } from "../carbon/button.js";
import { TextInput } from "../carbon/fields.js";
import { ContentPageHeader } from "../content-page-header.js";
import { errorMessage } from "../error-message.js";
import { ErrorNotice } from "../error-notice.js";
import { Modal } from "../modal.js";
import { LimitsDialog } from "./campaign-limits.js";

/**
 * The heading above a campaign's Work Owner chat or its Home, with what a person may do.
 * Above the chat it says "Work Owner"; above Home it names the campaign.
 */
export function CampaignHeader({
  ownerKey,
  title,
  heading = title,
  banner,
  limits,
  briefing,
  timers,
  onCatchUp,
  onRename,
  onLimits,
  onArchive,
}: {
  ownerKey: string;
  /** The campaign's name, which Rename changes and Archive names. */
  title: string;
  /** What the heading says; the campaign's name when left out. */
  heading?: string;
  /** True on Campaign Home to render the deep navy campaign banner. */
  banner?: boolean | undefined;
  limits: CampaignLimits;
  /** A brief is being written already. */
  briefing: boolean;
  /** Receives the place for the chat's timers. */
  timers?: Ref<HTMLElement>;
  onCatchUp(): void;
  onRename(title: string): Promise<void>;
  onLimits(limits: CampaignLimits, asDefault: boolean): Promise<void>;
  onArchive(): Promise<void>;
}) {
  const [open, setOpen] = useState<"rename" | "limits" | "archive">();
  const [name, setName] = useState(title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const show = (dialog: "rename" | "limits" | "archive") => {
    setName(title);
    setError("");
    setOpen(dialog);
  };
  const run = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await operation();
      setOpen(undefined);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  const rename = () => {
    if (!busy && name.trim()) void run(() => onRename(name.trim()));
  };
  const pageHeader = (
    <ContentPageHeader
      portal={undefined}
      ownerKey={ownerKey}
      title={heading}
      actionBarItems={<span ref={timers} />}
      actionsBesideTitle
      actions={[
        ...(banner
          ? []
          : [{ id: "catch-up", label: "Catch Me Up", disabled: briefing, run: onCatchUp }]),
        { id: "rename", label: "Rename", run: () => show("rename") },
        { id: "limits", label: "Limits", run: () => show("limits") },
        { id: "archive", label: "Archive", danger: true, run: () => show("archive") },
      ]}
    />
  );
  return (
    <div className={banner ? "campaign-heading campaign-home-banner" : "campaign-heading"}>
      {banner ? (
        <div className="campaign-home-banner-band">
          <div className="campaign-home-banner-inner">
            <div className="campaign-home-banner-heading">
              <span className="campaign-home-eyebrow">Campaign</span>
              {pageHeader}
            </div>
          </div>
        </div>
      ) : (
        pageHeader
      )}
      {open === "rename" && (
        <Modal
          title="Rename Campaign"
          size="sm"
          busy={busy}
          initialFocus="input"
          onClose={() => setOpen(undefined)}
          footer={
            <Button variant="primary" disabled={busy || !name.trim()} onClick={rename}>
              Rename
            </Button>
          }
        >
          <TextInput
            labelText="Name"
            value={name}
            maxLength={CAMPAIGN_LIMITS.title}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") rename();
            }}
          />
          {error && <ErrorNotice message={error} />}
        </Modal>
      )}
      {open === "limits" && (
        <LimitsDialog limits={limits} onSave={onLimits} onClose={() => setOpen(undefined)} />
      )}
      {open === "archive" && (
        <Modal
          title={`Archive ${title}?`}
          size="sm"
          busy={busy}
          onClose={() => setOpen(undefined)}
          footer={
            <>
              <Button variant="secondary" disabled={busy} onClick={() => setOpen(undefined)}>
                Cancel
              </Button>
              <Button className="destructive" disabled={busy} onClick={() => void run(onArchive)}>
                Archive
              </Button>
            </>
          }
        >
          <p>Its agents stop. Files, tasks and branches are kept. Settings, Archive restores it.</p>
          {error && <ErrorNotice message={error} />}
        </Modal>
      )}
    </div>
  );
}
