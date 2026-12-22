import { useState } from "react";
import { WORKSTREAM_LIMITS } from "../../bridge/index.js";
import { Button } from "../carbon/button.js";
import { TextInput } from "../carbon/fields.js";
import { ContentPageHeader } from "../content-page-header.js";
import { errorMessage } from "../error-message.js";
import { ErrorNotice } from "../error-notice.js";
import { Modal } from "../modal.js";

/** The name of the shown workstream, above its Work Owner's chat, with what a person may do. */
export function WorkstreamHeader({
  ownerKey,
  title,
  onRename,
  onArchive,
}: {
  ownerKey: string;
  title: string;
  onRename(title: string): Promise<void>;
  onArchive(): Promise<void>;
}) {
  const [open, setOpen] = useState<"rename" | "archive">();
  const [name, setName] = useState(title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const show = (dialog: "rename" | "archive") => {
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
  return (
    <div className="workstream-heading">
      <ContentPageHeader
        portal={undefined}
        ownerKey={ownerKey}
        title={title}
        actions={[
          { id: "rename", label: "Rename", run: () => show("rename") },
          { id: "archive", label: "Archive", danger: true, run: () => show("archive") },
        ]}
      />
      {open === "rename" && (
        <Modal
          title="Rename Workstream"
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
            maxLength={WORKSTREAM_LIMITS.title}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") rename();
            }}
          />
          {error && <ErrorNotice message={error} />}
        </Modal>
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
          <p>Its agents stop. Files, tasks and branches are kept, and you can reopen it.</p>
          {error && <ErrorNotice message={error} />}
        </Modal>
      )}
    </div>
  );
}
