import { type ReactNode, useId, useRef, useState } from "react";
import { randomId } from "./browser-platform.js";
import { Button as AppButton } from "./carbon/button.js";
import { TextInput as CarbonTextInput } from "./carbon/fields.js";
import { Textarea as CarbonTextArea } from "./carbon/textarea.js";
import { Icon } from "./icons.js";
import { Modal } from "./modal.js";
import {
  type WorkflowTaskDraft,
  type WorkflowTaskEdit,
  type WorkflowTaskEditorActions,
  type WorkflowTaskRowActions,
  workflowTaskChecksLabel,
  workflowTaskEditTitle,
  workflowTaskFields,
  workflowTaskListActions,
  workflowTaskNeeds,
  workflowTasksInitiallyOpen,
} from "./workflow-task-list.js";

export { emptyWorkflowTask, type WorkflowTaskDraft } from "./workflow-task-list.js";

/**
 * Shared ordered task list used by both Workflows and Scheduled Jobs. Each task
 * is a read-only row that expands to show its full text. Every part (name,
 * instructions, verification criteria, check commands) has its own edit button
 * and its own dialog, so nothing changes until the operator saves.
 */
export function WorkflowTaskEditor({
  tasks,
  disabled = false,
  onChange,
}: {
  tasks: readonly WorkflowTaskDraft[];
  disabled?: boolean;
  onChange(next: WorkflowTaskDraft[]): void;
}) {
  const id = useId();
  const keys = useRef<string[]>(Array.from({ length: tasks.length }, () => randomId()));
  while (keys.current.length < tasks.length) keys.current.push(randomId());
  if (keys.current.length > tasks.length) keys.current.length = tasks.length;
  const [open, setOpen] = useState<ReadonlySet<string>>(() =>
    workflowTasksInitiallyOpen(tasks, keys.current),
  );
  const [editing, setEditing] = useState<WorkflowTaskEdit | null>(null);
  const actions = workflowTaskListActions({
    tasks,
    keys,
    open,
    editing,
    setOpen,
    setEditing,
    onChange,
    newKey: randomId,
  });
  const allOpen = tasks.length > 0 && keys.current.every((key) => open.has(key));

  return (
    <div className="workflow-task-list-editor">
      {tasks.length > 1 && (
        <div className="workflow-task-list-bar">
          <AppButton
            type="button"
            variant="quiet"
            className="small"
            onClick={allOpen ? actions.collapseAll : actions.expandAll}
          >
            {allOpen ? "Collapse all" : "Expand all"}
          </AppButton>
        </div>
      )}
      <ol className="workflow-task-editor">
        {tasks.map((task, index) => {
          const key = keys.current[index] as string;
          return (
            <WorkflowTaskRow
              key={key}
              panelId={`${id}-task-${key}`}
              task={task}
              number={index + 1}
              last={index === tasks.length - 1}
              open={open.has(key)}
              disabled={disabled}
              row={actions.row(index)}
            />
          );
        })}
      </ol>
      <AppButton
        type="button"
        variant="quiet"
        className="workflow-task-add"
        disabled={disabled || tasks.length >= 100}
        onClick={actions.add}
      >
        <Icon name="add" />
        Add task
      </AppButton>
      {editing && <WorkflowTaskDialog editing={editing} editor={actions.editor} />}
    </div>
  );
}

export function WorkflowTaskRow({
  panelId,
  task,
  number,
  last,
  open,
  disabled,
  row,
}: {
  panelId: string;
  task: WorkflowTaskDraft;
  number: number;
  last: boolean;
  open: boolean;
  disabled: boolean;
  row: WorkflowTaskRowActions;
}) {
  const needs = workflowTaskNeeds(task);
  const checksLabel = workflowTaskChecksLabel(task);
  const instructions = task.instructions.trim();
  const verify = task.verify.trim();
  return (
    <li className="workflow-task" data-open={open} data-incomplete={needs ? true : undefined}>
      <div className="workflow-task-head">
        <span className="workflow-task-number" aria-hidden="true">
          {number}
        </span>
        <button
          type="button"
          className="workflow-task-toggle"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={row.toggle}
        >
          <span className="workflow-task-title">{task.name.trim() || "Untitled task"}</span>
          {needs && (
            <span className="workflow-task-needs">
              <Icon name="warning--alt" aria-hidden="true" />
              {needs}
            </span>
          )}
          {!open && instructions && <span className="workflow-task-summary">{instructions}</span>}
          {!open && verify && (
            <span className="workflow-task-verify">
              <Icon name="checkmark--outline" aria-hidden="true" />
              <span>{verify}</span>
            </span>
          )}
          {!open && checksLabel && <span className="workflow-task-meta">{checksLabel}</span>}
        </button>
        <span className="workflow-task-tools">
          <AppButton
            type="button"
            className="icon-button"
            aria-label={`Edit task ${number} name`}
            title="Edit name"
            disabled={disabled}
            onClick={row.editName}
          >
            <Icon name="edit" />
          </AppButton>
          <AppButton
            type="button"
            className="icon-button"
            aria-label={`Move task ${number} up`}
            title="Move up"
            disabled={disabled || number === 1}
            onClick={row.moveUp}
          >
            <Icon name="arrow--up" />
          </AppButton>
          <AppButton
            type="button"
            className="icon-button"
            aria-label={`Move task ${number} down`}
            title="Move down"
            disabled={disabled || last}
            onClick={row.moveDown}
          >
            <Icon name="arrow--down" />
          </AppButton>
          <AppButton
            type="button"
            className="icon-button"
            aria-label={`Remove task ${number}`}
            title="Remove task"
            disabled={disabled}
            onClick={row.remove}
          >
            <Icon name="trash-can" />
          </AppButton>
          <AppButton
            type="button"
            className="icon-button"
            aria-label={open ? `Hide task ${number} details` : `Show task ${number} details`}
            title={open ? "Hide details" : "Show details"}
            aria-expanded={open}
            aria-controls={panelId}
            onClick={row.toggle}
          >
            <Icon name={open ? "chevron--down" : "chevron--right"} />
          </AppButton>
        </span>
      </div>
      {open && (
        <div id={panelId} className="workflow-task-body">
          <WorkflowTaskSection
            label={workflowTaskFields.instructions.label}
            action={`Edit task ${number} instructions`}
            disabled={disabled}
            onEdit={row.editInstructions}
          >
            {instructions || <em>None yet</em>}
          </WorkflowTaskSection>
          <WorkflowTaskSection
            label={workflowTaskFields.verify.label}
            action={`Edit task ${number} verification criteria`}
            disabled={disabled}
            onEdit={row.editVerify}
          >
            {verify || <em>None yet</em>}
          </WorkflowTaskSection>
          <WorkflowTaskSection
            label={workflowTaskFields.checks.label}
            action={`Edit task ${number} check commands`}
            disabled={disabled}
            onEdit={row.editChecks}
          >
            {task.checks?.length ? (
              <pre className="workflow-task-commands">{task.checks.join("\n")}</pre>
            ) : (
              <em>None</em>
            )}
          </WorkflowTaskSection>
        </div>
      )}
    </li>
  );
}

/** One read-only part of an expanded task, with the button that opens its editor. */
function WorkflowTaskSection({
  label,
  action,
  disabled,
  onEdit,
  children,
}: {
  label: string;
  action: string;
  disabled: boolean;
  onEdit(): void;
  children: ReactNode;
}) {
  return (
    <section className="workflow-task-section">
      <div className="workflow-task-section-head">
        <h4>{label}</h4>
        <AppButton
          type="button"
          className="icon-button"
          aria-label={action}
          title="Edit"
          disabled={disabled}
          onClick={onEdit}
        >
          <Icon name="edit" />
        </AppButton>
      </div>
      <div className="workflow-task-section-text">{children}</div>
    </section>
  );
}

/**
 * The dedicated editor for one part of a task: a single field that fills the
 * dialog. Closing without Save discards the change.
 */
export function WorkflowTaskDialog({
  editing,
  editor,
}: {
  editing: WorkflowTaskEdit;
  editor: WorkflowTaskEditorActions;
}) {
  const title = workflowTaskEditTitle(editing);
  const { label, help } = workflowTaskFields[editing.field];
  const name = editing.field === "name";
  return (
    <Modal
      title={title}
      busy={false}
      size={name ? "sm" : "lg"}
      className={`workflow-task-dialog${name ? "" : " workflow-task-dialog-full"}`}
      closeLabel={`Close ${title}`}
      onKeyDown={editor.keyDown}
      onClose={editor.cancel}
      footer={
        <>
          <AppButton type="button" variant="secondary" onClick={editor.cancel}>
            Cancel
          </AppButton>
          <AppButton
            type="button"
            variant="primary"
            title="Command or Control with Enter"
            onClick={editor.save}
          >
            {editing.index === null ? "Add task" : "Save"}
          </AppButton>
        </>
      }
    >
      {name ? (
        <CarbonTextInput
          labelText={<>Task name</>}
          helperText={help}
          value={editing.text}
          maxLength={160}
          onChange={editor.setText}
        />
      ) : (
        <>
          <p className="workflow-task-dialog-help">{help}</p>
          <CarbonTextArea
            className={editing.field === "checks" ? "workflow-task-checks" : ""}
            labelText={label}
            spellCheck={editing.field !== "checks"}
            value={editing.text}
            {...(editing.field === "checks" ? {} : { maxLength: 65_536 })}
            onChange={editor.setText}
          />
        </>
      )}
    </Modal>
  );
}
