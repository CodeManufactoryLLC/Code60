import { SelectItem } from "@carbon/react";
import { useState } from "react";
import {
  PROJECT_TASK_DESCRIPTION_MAX,
  PROJECT_TASK_NAME_MAX,
  PROJECT_TASK_STATUS_LABELS,
  PROJECT_TASK_STATUSES,
  type ProjectTaskStatus,
} from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";
import { Select as CarbonSelect, TextInput as CarbonTextInput } from "./carbon/fields.js";
import { Textarea as CarbonTextArea } from "./carbon/textarea.js";
import { ErrorNotice } from "./error-notice.js";
import { Modal } from "./modal.js";
import { type TaskDraft, taskDraftProblems } from "./project-tasks-model.js";

/** Create or edit one task. Closing without Save discards the draft. */
export function ProjectTaskDialog({
  editing,
  initial,
  busy,
  error,
  onSave,
  onClose,
}: {
  editing: boolean;
  initial: TaskDraft;
  busy: boolean;
  error: string;
  onSave(draft: TaskDraft): void;
  onClose(): void;
}) {
  const [draft, setDraft] = useState(initial);
  const [touched, setTouched] = useState<Partial<Record<keyof TaskDraft, boolean>>>({});
  const problems = taskDraftProblems(draft);
  const title = editing ? "Edit task" : "New task";
  const shown = (field: keyof TaskDraft) => (touched[field] ? problems[field] : undefined);
  function submit() {
    if (Object.keys(problems).length) {
      setTouched({ name: true, description: true, status: true });
      return;
    }
    onSave(draft);
  }
  return (
    <Modal
      title={title}
      busy={busy}
      size="md"
      className="project-task-dialog"
      closeLabel={`Close ${title}`}
      onClose={onClose}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          submit();
        }
      }}
      footer={
        <>
          <AppButton type="button" variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </AppButton>
          <AppButton
            type="button"
            variant="primary"
            title="Command or Control with Enter"
            disabled={busy}
            onClick={submit}
          >
            {editing ? "Save" : "Create task"}
          </AppButton>
        </>
      }
    >
      {error && <ErrorNotice message={error} />}
      <CarbonTextInput
        labelText="Name"
        className="project-task-name"
        value={draft.name}
        maxLength={PROJECT_TASK_NAME_MAX}
        invalid={!!shown("name")}
        invalidText={shown("name")}
        onChange={(event) => setDraft({ ...draft, name: event.target.value })}
        onBlur={() => setTouched({ ...touched, name: true })}
      />
      <CarbonSelect
        labelText="Status"
        value={draft.status}
        onChange={(event) =>
          setDraft({ ...draft, status: event.target.value as ProjectTaskStatus })
        }
      >
        {PROJECT_TASK_STATUSES.map((status) => (
          <SelectItem key={status} value={status} text={PROJECT_TASK_STATUS_LABELS[status]} />
        ))}
      </CarbonSelect>
      <CarbonTextArea
        labelText="Description"
        hideLabel={false}
        rows={6}
        value={draft.description}
        maxLength={PROJECT_TASK_DESCRIPTION_MAX}
        invalid={!!shown("description")}
        invalidText={shown("description")}
        onChange={(event) => setDraft({ ...draft, description: event.target.value })}
        onBlur={() => setTouched({ ...touched, description: true })}
      />
    </Modal>
  );
}
