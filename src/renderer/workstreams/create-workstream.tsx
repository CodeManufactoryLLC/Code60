import { useId, useState } from "react";
import { WORKSTREAM_LIMITS, type WorkstreamLimits } from "../../bridge/index.js";
import { Button } from "../carbon/button.js";
import { Select } from "../carbon/fields.js";
import { Textarea } from "../carbon/textarea.js";
import { errorMessage } from "../error-message.js";
import { ErrorNotice } from "../error-notice.js";
import { Modal } from "../modal.js";
import { pathLabel } from "../path-label.js";
import { LimitFields, limitsDraft, limitsOf } from "./workstream-limits.js";

export interface WorkstreamProject {
  id: string;
  path: string;
}

/** Asks what the person wants to do and in which project, with their two limits (REQ-1.1). */
export function CreateWorkstreamDialog({
  projects,
  initialProject,
  defaults,
  onCreate,
  onOpenProject,
  onClose,
}: {
  projects: readonly WorkstreamProject[];
  initialProject: string | undefined;
  /** The limits a new workstream starts with. */
  defaults: WorkstreamLimits;
  /** Resolves once the Work Owner has the request; a repeated call continues the same one. */
  onCreate(id: string, projectId: string, request: string, limits: WorkstreamLimits): Promise<void>;
  onOpenProject(): void;
  onClose(): void;
}) {
  const form = useId();
  // One id for as long as the dialog is open, so trying again never makes a second workstream.
  const [id] = useState(() => crypto.randomUUID());
  const [request, setRequest] = useState("");
  const [project, setProject] = useState(
    projects.find((entry) => entry.id === initialProject)?.id ?? projects[0]?.id ?? "",
  );
  const [draft, setDraft] = useState(() => limitsDraft(defaults));
  const limits = limitsOf(draft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const create = async () => {
    if (busy || !request.trim() || !project || !limits) return;
    setBusy(true);
    setError("");
    try {
      await onCreate(id, project, request.trim(), limits);
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Create Workstream"
      busy={busy}
      initialFocus="textarea"
      onClose={onClose}
      footer={
        projects.length ? (
          <>
            <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              form={form}
              variant="primary"
              disabled={busy || !request.trim() || !project || !limits}
            >
              {busy ? "Creating…" : "Create"}
            </Button>
          </>
        ) : (
          <Button
            type="button"
            variant="primary"
            onClick={() => {
              onClose();
              onOpenProject();
            }}
          >
            Open Project Folder
          </Button>
        )
      }
    >
      {projects.length ? (
        <form
          id={form}
          className="workstream-create"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <Textarea
            labelText="What do you want to do?"
            hideLabel={false}
            rows={5}
            maxLength={WORKSTREAM_LIMITS.request}
            value={request}
            disabled={busy}
            onChange={(event) => setRequest(event.target.value)}
          />
          <Select
            labelText="Project"
            value={project}
            disabled={busy}
            onChange={(event) => setProject(event.target.value)}
          >
            {projects.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {pathLabel(entry.path)}
              </option>
            ))}
          </Select>
          <LimitFields value={draft} disabled={busy} onChange={setDraft} />
          {error && <ErrorNotice title="Could not create the workstream." message={error} />}
        </form>
      ) : (
        <p>No projects open yet.</p>
      )}
    </Modal>
  );
}
