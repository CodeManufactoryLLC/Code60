import { type ReactNode, useId, useRef, useState } from "react";
import { isStagedWorkflow } from "../bridge/index.js";
import { randomId } from "./browser-platform.js";
import { Button as AppButton } from "./carbon/button.js";
import { Checkbox as CarbonCheckbox } from "./carbon/choices.js";
import { Select as CarbonSelect, TextInput as CarbonTextInput } from "./carbon/fields.js";
import { Switch } from "./carbon/switch.js";
import { Textarea as CarbonTextArea } from "./carbon/textarea.js";
import { Icon } from "./icons.js";
import { Modal } from "./modal.js";
import {
  type WorkflowTaskDraft,
  type WorkflowTaskEdit,
  type WorkflowTaskEditorActions,
  type WorkflowTaskPlacementActions,
  type WorkflowTaskRowActions,
  workflowTaskEditTitle,
  workflowTaskFields,
  workflowTaskListActions,
  workflowTaskNeeds,
  workflowTaskPlace,
  workflowTasksInitiallyOpen,
} from "./workflow-task-list.js";
import {
  type WorkflowStagesMemory,
  type WorkflowTaskPlacing,
  workflowPlacingChoices,
  workflowStageGroups,
  workflowTaskNeededNames,
  workflowTaskStageProblems,
} from "./workflow-task-stages.js";

export { emptyWorkflowTask, type WorkflowTaskDraft } from "./workflow-task-list.js";

/**
 * Shared ordered task list used by both Workflows and Scheduled Jobs. Each task
 * is a read-only row that expands to show its full text. Every part (name,
 * instructions, verification criteria, check commands) has its own edit button
 * and its own dialog, so nothing changes until the operator saves.
 *
 * With `stages`, a switch places the tasks in stages (KB-ARCH-017 section 2.1): the list is then
 * grouped by stage and every task gains a "Stage and lane" part.
 */
export function WorkflowTaskEditor({
  tasks,
  disabled = false,
  stages = false,
  onChange,
}: {
  tasks: readonly WorkflowTaskDraft[];
  disabled?: boolean;
  /** Offer "Run tasks in stages". Off where the tasks cannot hold a stage, as in a template. */
  stages?: boolean;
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
  const [placing, setPlacing] = useState<WorkflowTaskPlacing | null>(null);
  const memory = useRef<WorkflowStagesMemory | null>(null);
  const actions = workflowTaskListActions({
    tasks,
    keys,
    open,
    editing,
    placing,
    memory,
    setOpen,
    setEditing,
    setPlacing,
    onChange,
    newKey: randomId,
  });
  const allOpen = tasks.length > 0 && keys.current.every((key) => open.has(key));
  const staged = isStagedWorkflow(tasks);
  const problems = workflowTaskStageProblems(tasks);

  return (
    <div className="workflow-task-list-editor">
      {(stages || staged) && (
        <div className="workflow-stage-switch">
          <div className="workflow-stage-switch-control">
            <Switch
              id={`${id}-stages`}
              labelText="Run tasks in stages"
              checked={staged}
              disabled={disabled}
              onChange={actions.setStaged}
            />
          </div>
          <AppButton
            type="button"
            className="icon-button"
            aria-label="About stages"
            data-tooltip="Tasks in one stage run at the same time, each in its own lane. A stage starts when the stage before it is done."
          >
            <Icon name="information" />
          </AppButton>
        </div>
      )}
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
      {workflowStageGroups(tasks).map((group) => (
        <section
          key={group.stage ?? "tasks"}
          className="workflow-stage"
          aria-label={group.stage === null ? "Tasks" : `Stage ${group.stage}`}
        >
          {group.stage !== null && (
            <div className="workflow-stage-head">
              <h3>Stage {group.stage}</h3>
              <span>{group.note}</span>
            </div>
          )}
          <ol className="workflow-task-editor" start={(group.indices[0] ?? 0) + 1}>
            {group.indices.map((index) => {
              const task = tasks[index] as WorkflowTaskDraft;
              const key = keys.current[index] as string;
              return (
                <WorkflowTaskRow
                  key={key}
                  panelId={`${id}-task-${key}`}
                  task={task}
                  number={index + 1}
                  open={open.has(key)}
                  disabled={disabled}
                  row={actions.row(index)}
                  {...(staged
                    ? {
                        place: {
                          problem: problems[index] ?? null,
                          needed: workflowTaskNeededNames(tasks, task),
                        },
                      }
                    : {})}
                />
              );
            })}
          </ol>
        </section>
      ))}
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
      {placing && (
        <WorkflowTaskPlaceDialog tasks={tasks} placing={placing} placement={actions.placement} />
      )}
    </div>
  );
}

export function WorkflowTaskRow({
  panelId,
  task,
  number,
  open,
  disabled,
  row,
  place,
}: {
  panelId: string;
  task: WorkflowTaskDraft;
  number: number;
  open: boolean;
  disabled: boolean;
  row: WorkflowTaskRowActions;
  /** Present in a list with stages: what is wrong with where the task sits, and what it needs. */
  place?: { problem: string | null; needed: string };
}) {
  const needs = workflowTaskNeeds(task);
  const instructions = task.instructions.trim();
  const verify = task.verify.trim();
  return (
    <li
      className="workflow-task"
      data-open={open}
      data-incomplete={needs || place?.problem ? true : undefined}
    >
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
          {place && task.lane && <span className="workflow-task-lane">{task.lane}</span>}
          {needs && (
            <span className="workflow-task-needs">
              <Icon name="warning--alt" aria-hidden="true" />
              {needs}
            </span>
          )}
          {place?.problem && (
            <span className="workflow-task-needs">
              <Icon name="warning--alt" aria-hidden="true" />
              {place.problem}
            </span>
          )}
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
          {place && (
            <WorkflowTaskSection
              label="Stage and lane"
              action={`Edit task ${number} stage and lane`}
              disabled={disabled}
              onEdit={row.editPlace}
            >
              {workflowTaskPlace(task) || <em>None yet</em>}
              <br />
              Earlier tasks it needs: {place.needed}
            </WorkflowTaskSection>
          )}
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

/**
 * The editor for where one task sits: its stage, its lane and the earlier tasks it needs. A lane
 * another task holds in the chosen stage cannot be picked. Closing without Save discards it.
 */
export function WorkflowTaskPlaceDialog({
  tasks,
  placing,
  placement,
}: {
  tasks: readonly WorkflowTaskDraft[];
  placing: WorkflowTaskPlacing;
  placement: WorkflowTaskPlacementActions;
}) {
  const id = useId();
  const title = `Task ${placing.index + 1}: Stage and lane`;
  const choices = workflowPlacingChoices(tasks, placing);
  return (
    <Modal
      title={title}
      busy={false}
      size="sm"
      className="workflow-task-dialog workflow-task-place-dialog"
      closeLabel={`Close ${title}`}
      onClose={placement.cancel}
      footer={
        <>
          <AppButton type="button" variant="secondary" onClick={placement.cancel}>
            Cancel
          </AppButton>
          <AppButton type="button" variant="primary" onClick={placement.save}>
            Save
          </AppButton>
        </>
      }
    >
      <div className="workflow-task-place-fields">
        <CarbonSelect
          id={`${id}-stage`}
          labelText="Stage"
          value={String(placing.stage)}
          onChange={placement.setStage}
        >
          {choices.stages.map((stage) => (
            <option key={stage.value} value={stage.value} disabled={stage.disabled}>
              {stage.label}
            </option>
          ))}
        </CarbonSelect>
        <CarbonSelect
          id={`${id}-lane`}
          labelText="Lane"
          value={placing.lane}
          onChange={placement.setLane}
        >
          {choices.lanes.map((lane) => (
            <option key={lane.value} value={lane.value} disabled={lane.disabled}>
              {lane.label}
            </option>
          ))}
        </CarbonSelect>
      </div>
      <fieldset className="workflow-task-place-needs">
        <legend>Earlier tasks it needs</legend>
        {choices.needs.length === 0 && <p>No task is in an earlier stage.</p>}
        {choices.needs.map((need) => (
          <div key={need.id}>
            <CarbonCheckbox
              id={`${id}-need-${need.id}`}
              labelText={need.label}
              checked={need.checked}
              onChange={(_event, { checked }) => placement.setNeed(need.id, checked)}
            />
            {need.problem && (
              <p className="workflow-task-needs">
                <Icon name="warning--alt" aria-hidden="true" />
                {need.problem}
              </p>
            )}
          </div>
        ))}
      </fieldset>
    </Modal>
  );
}
