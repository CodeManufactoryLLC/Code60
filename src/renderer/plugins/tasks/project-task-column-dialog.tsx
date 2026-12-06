import { useState } from "react";
import { PROJECT_TASK_COLUMN_NAME_MAX, type ProjectTaskColumn } from "../../../bridge/index.js";
import {
  Button as AppButton,
  TextInput as CarbonTextInput,
  ErrorNotice,
  Modal,
} from "../../kit.js";
import { columnNameProblem } from "./project-tasks-model.js";

/** Names a new column, added at the end of the board, or renames one. */
export function ProjectTaskColumnDialog({
  column,
  columns,
  busy,
  error,
  onSave,
  onClose,
}: {
  /** The column to rename; a new column when undefined. */
  column?: ProjectTaskColumn | undefined;
  columns: readonly ProjectTaskColumn[];
  busy: boolean;
  error: string;
  onSave(name: string): void;
  onClose(): void;
}) {
  const [name, setName] = useState(column?.name ?? "");
  const [touched, setTouched] = useState(false);
  const problem = columnNameProblem(name, columns, column?.id);
  const title = column ? "Rename column" : "New column";
  function submit() {
    setTouched(true);
    if (!problem) onSave(name);
  }
  return (
    <Modal
      title={title}
      busy={busy}
      size="sm"
      className="project-task-column-dialog"
      closeLabel={`Close ${title}`}
      onClose={onClose}
      footer={
        <>
          <AppButton type="button" variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </AppButton>
          <AppButton type="button" variant="primary" disabled={busy} onClick={submit}>
            {column ? "Save" : "Add column"}
          </AppButton>
        </>
      }
    >
      {error && <ErrorNotice message={error} />}
      <CarbonTextInput
        labelText="Name"
        className="project-task-column-name"
        value={name}
        maxLength={PROJECT_TASK_COLUMN_NAME_MAX}
        invalid={touched && !!problem}
        invalidText={touched ? problem : undefined}
        onChange={(event) => setName(event.target.value)}
        onBlur={() => setTouched(true)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            submit();
          }
        }}
      />
    </Modal>
  );
}
