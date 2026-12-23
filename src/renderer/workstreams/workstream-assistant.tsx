import type { Ref } from "react";
import { Checkbox } from "../carbon/choices.js";
import { Select } from "../carbon/fields.js";
import { Textarea } from "../carbon/textarea.js";
import type { AssistantAction } from "../chat-history-assistants.js";
import { ContentPageHeader } from "../content-page-header.js";

/** What the person sets for a new assistant's check-ins. */
export interface GoalDraft {
  statement: string;
  everyMinutes: number;
  onlyIfChanged: boolean;
  /** Check in once as soon as the assistant is added. */
  runNow: boolean;
}

export const NEW_GOAL: GoalDraft = {
  statement: "",
  everyMinutes: 60,
  onlyIfChanged: true,
  runNow: true,
};

const EVERY = [
  [15, "15 minutes"],
  [30, "30 minutes"],
  [60, "hour"],
  [240, "4 hours"],
  [1_440, "day"],
] as const;

/** What an assistant looks after and how often it checks (REQ-8.1). */
export function GoalFields({
  value,
  disabled,
  onChange,
}: {
  value: GoalDraft;
  disabled: boolean;
  onChange(value: GoalDraft): void;
}) {
  return (
    <>
      <Textarea
        labelText="Goal"
        hideLabel={false}
        rows={2}
        maxLength={600}
        value={value.statement}
        disabled={disabled}
        onChange={(event) => onChange({ ...value, statement: event.target.value })}
      />
      <Select
        labelText="Check in every"
        value={String(value.everyMinutes)}
        disabled={disabled}
        onChange={(event) => onChange({ ...value, everyMinutes: Number(event.target.value) })}
      >
        {EVERY.map(([minutes, label]) => (
          <option key={minutes} value={minutes}>
            {label}
          </option>
        ))}
      </Select>
      <Checkbox
        labelText="Skip when nothing in the workstream or its project changed"
        checked={value.onlyIfChanged}
        disabled={disabled}
        onChange={(event) => onChange({ ...value, onlyIfChanged: event.target.checked })}
      />
      <Checkbox
        labelText="Check in as soon as the assistant is added"
        checked={value.runNow}
        disabled={disabled}
        onChange={(event) => onChange({ ...value, runNow: event.target.checked })}
      />
    </>
  );
}

/** The name of the shown assistant above its chat, with what a person may do with it. */
export function AssistantHeader({
  id,
  name,
  timers,
  onAction,
}: {
  id: string;
  name: string;
  /** Receives the place for the chat's timers. */
  timers?: Ref<HTMLElement>;
  onAction(action: AssistantAction): void;
}) {
  return (
    <div className="workstream-heading">
      <ContentPageHeader
        portal={undefined}
        ownerKey={`workstream-assistant-${id}`}
        title={name}
        actionBarItems={<span ref={timers} />}
        actionsBesideTitle
        actions={[
          { id: "edit", label: "Edit", run: () => onAction("Edit") },
          { id: "archive", label: "Archive", danger: true, run: () => onAction("Archive") },
        ]}
      />
    </div>
  );
}
