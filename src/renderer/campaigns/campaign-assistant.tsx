import { type Ref, useState } from "react";
import type { AssistantGoal, AssistantHandle } from "../../bridge/index.js";
import { Button } from "../carbon/button.js";
import { Checkbox } from "../carbon/choices.js";
import { Select, TextInput } from "../carbon/fields.js";
import { Textarea } from "../carbon/textarea.js";
import { type AssistantAction, actionsFor } from "../chat-history-assistants.js";
import { ContentPageHeader } from "../content-page-header.js";
import { errorMessage } from "../error-message.js";
import { ErrorNotice } from "../error-notice.js";
import { Modal } from "../modal.js";
import { CampaignChatIcon } from "./campaign-chat-icon.js";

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
  handle,
  name,
  paused,
  timers,
  onAction,
}: {
  id: string;
  name: string;
  handle?: AssistantHandle | undefined;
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
        titleIcon={<CampaignChatIcon handle={handle} />}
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

/** The longest title a side chat takes, as an assistant's name. */
const SIDE_CHAT_TITLE_MAX = 120;

/**
 * The title of the shown side chat above its chat, with what a person may do with it: Rename,
 * Archive and Delete. It has no instructions or schedule to edit and cannot be paused. Code60
 * asks in the page before an archive or delete.
 */
export function SideChatHeader({
  id,
  name,
  timers,
  onRename,
  onAction,
}: {
  id: string;
  /** Its title, or its handle's name while it has none. */
  name: string;
  /** Receives the place for the chat's timers. */
  timers?: Ref<HTMLElement>;
  /** Saves the person's title; a title they set is never replaced. */
  onRename(name: string): Promise<void>;
  onAction(action: Extract<AssistantAction, "Archive" | "Delete">): void;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const rename = () => {
    const wanted = title.trim();
    if (busy || !wanted) return;
    setBusy(true);
    setError("");
    void onRename(wanted)
      .then(() => setOpen(false))
      .catch((cause) => setError(errorMessage(cause)))
      .finally(() => setBusy(false));
  };
  return (
    <div className="campaign-heading">
      <ContentPageHeader
        portal={undefined}
        ownerKey={`campaign-side-chat-${id}`}
        title={name}
        actionBarItems={<span ref={timers} />}
        actionsBesideTitle
        actions={[
          {
            id: "rename",
            label: "Rename",
            run: () => {
              setTitle(name);
              setError("");
              setOpen(true);
            },
          },
          { id: "archive", label: "Archive", danger: true, run: () => onAction("Archive") },
          { id: "delete", label: "Delete", danger: true, run: () => onAction("Delete") },
        ]}
      />
      {open && (
        <Modal
          title="Rename Side Chat"
          size="sm"
          busy={busy}
          initialFocus="input"
          onClose={() => setOpen(false)}
          footer={
            <Button variant="primary" disabled={busy || !title.trim()} onClick={rename}>
              Rename
            </Button>
          }
        >
          <TextInput
            labelText="Title"
            value={title}
            maxLength={SIDE_CHAT_TITLE_MAX}
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") rename();
            }}
          />
          {error && <ErrorNotice message={error} />}
        </Modal>
      )}
    </div>
  );
}
