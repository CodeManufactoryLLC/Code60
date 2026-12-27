import type { Ref } from "react";
import type { AssistantGoal } from "../../bridge/index.js";
import { Checkbox } from "../carbon/choices.js";
import { Select } from "../carbon/fields.js";
import { Textarea } from "../carbon/textarea.js";
import { type AssistantAction, actionsFor } from "../chat-history-assistants.js";
import { ContentPageHeader } from "../content-page-header.js";

/** What the person sets for a new assistant's check-ins. */
export interface GoalDraft {
  statement: string;
  /** Undefined for no schedule: the assistant then works only when it gets a message. */
  everyMinutes: number | undefined;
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
  [15, "Every 15 minutes"],
  [30, "Every 30 minutes"],
  [60, "Every hour"],
  [240, "Every 4 hours"],
  [1_440, "Every day"],
] as const;
const NONE = "none";

/** The goal to send with a new assistant, or undefined when it has no schedule. */
export function goalRequest(draft: GoalDraft): AssistantGoal | undefined {
  if (draft.everyMinutes === undefined) return undefined;
  return { ...draft, everyMinutes: draft.everyMinutes };
}

/** Whether the draft can be saved: a schedule needs a goal, and no schedule needs nothing. */
export const goalReady = (draft: GoalDraft): boolean =>
  draft.everyMinutes === undefined || !!draft.statement.trim();

/** What an assistant looks after and how often it checks, if it checks at all (REQ-8.1). */
export function GoalFields({
  value,
  disabled,
  onChange,
}: {
  value: GoalDraft;
  disabled: boolean;
  onChange(value: GoalDraft): void;
}) {
  const scheduled = value.everyMinutes !== undefined;
  return (
    <>
      <Select
        labelText="Check-ins"
        value={scheduled ? String(value.everyMinutes) : NONE}
        disabled={disabled}
        onChange={(event) =>
          onChange({
            ...value,
            everyMinutes: event.target.value === NONE ? undefined : Number(event.target.value),
          })
        }
      >
        {EVERY.map(([minutes, label]) => (
          <option key={minutes} value={minutes}>
            {label}
          </option>
        ))}
        <option value={NONE}>No schedule (runs only when messaged)</option>
      </Select>
      {scheduled && (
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
          <Checkbox
            labelText="Skip when nothing in the campaign or its project changed"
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
      )}
    </>
  );
}

/** The name of the shown assistant above its chat, with what a person may do with it. */
export function AssistantHeader({
  id,
  name,
  paused,
  timers,
  onAction,
}: {
  id: string;
  name: string;
  paused?: boolean | undefined;
  /** Receives the place for the chat's timers. */
  timers?: Ref<HTMLElement>;
  onAction(action: AssistantAction): void;
}) {
  return (
    <div className="campaign-heading">
      <ContentPageHeader
        portal={undefined}
        ownerKey={`campaign-assistant-${id}`}
        title={name}
        actionBarItems={<span ref={timers} />}
        actionsBesideTitle
        actions={actionsFor(!!paused).map((action) => ({
          id: action.toLowerCase(),
          label: action,
          ...(action === "Archive" || action === "Delete" ? { danger: true } : {}),
          run: () => onAction(action),
        }))}
      />
    </div>
  );
}
