import { useState } from "react";
import type { WorkflowRequest, WorkflowSnapshot } from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";
import { Textarea as CarbonTextArea } from "./carbon/textarea.js";

/** One step a stop question offers, as the workflow reports it. */
export interface WorkflowChoice {
  id: string;
  label: string;
  detail?: string | undefined;
}

/** The characters of a note the workflow service accepts with a choice. */
const WORKFLOW_NOTE_LIMIT = 65_536;

/**
 * The request that answers a stop question with `choice`, and the note when one was written.
 * Without a note the answer is the choice's own label, which the workflow records as no note.
 */
export function choiceAnswer(
  workflowId: string,
  questionId: string,
  choice: Pick<WorkflowChoice, "id" | "label">,
  note: string,
): Extract<WorkflowRequest, { action: "answer" }> {
  const text = note.trim();
  return {
    action: "answer",
    id: workflowId,
    questionId,
    answer: text || choice.label,
    choice: choice.id,
  };
}

/**
 * A stop question's choices: an optional note, then one button per choice whose label says what
 * it does, with its detail as hover text (REQ-1.1). Choosing one sends it with the note.
 */
export function WorkflowChoices({
  questionId,
  choices,
  note,
  disabled,
  onNote,
  onChoose,
}: {
  questionId: string;
  choices: readonly WorkflowChoice[];
  note: string;
  disabled: boolean;
  onNote(note: string): void;
  onChoose(choice: WorkflowChoice): void;
}) {
  const asksForAnswer = choices.some((choice) => choice.id === "continue");
  return (
    <div className="workflow-choices">
      <CarbonTextArea
        id={`${questionId}-note`}
        labelText={asksForAnswer ? "Your answer" : "Note (optional)"}
        hideLabel={false}
        rows={2}
        maxLength={WORKFLOW_NOTE_LIMIT}
        value={note}
        disabled={disabled}
        onChange={(event) => onNote(event.target.value)}
      />
      <fieldset className="workflow-choice-buttons">
        <legend className="sr-only">Choices</legend>
        {choices.map((choice) => (
          <AppButton
            key={choice.id}
            variant="secondary"
            type="button"
            title={choice.detail}
            disabled={disabled || (choice.id === "continue" && !note.trim())}
            onClick={() => onChoose(choice)}
          >
            {choice.label}
          </AppButton>
        ))}
      </fieldset>
    </div>
  );
}

/**
 * A decision answered in Delivery. Keep the buttons off while sending the answer.
 */
export function WorkflowChoiceQuestion({
  workflowId,
  questionId,
  choices,
  disabled,
  act,
}: {
  workflowId: string;
  questionId: string;
  choices: readonly WorkflowChoice[];
  disabled: boolean;
  act(request: WorkflowRequest): Promise<boolean>;
}) {
  const [note, setNote] = useState("");
  const [sent, setSent] = useState(false);
  return (
    <WorkflowChoices
      questionId={questionId}
      choices={choices}
      note={note}
      disabled={disabled || sent}
      onNote={setNote}
      onChoose={(choice) => {
        setSent(true);
        void act(choiceAnswer(workflowId, questionId, choice, note)).then(
          (done) => {
            if (!done) setSent(false);
          },
          () => setSent(false),
        );
      }}
    />
  );
}

/** The Work Owner asks in the spec chat and Delivery. Neither an agent nor a note can extend the limit. */
export function ReviewRoundDecision({
  workflowId,
  decision,
  disabled,
  act,
}: {
  workflowId: string;
  decision: NonNullable<WorkflowSnapshot["decision"]>;
  disabled: boolean;
  act(request: WorkflowRequest): Promise<boolean>;
}) {
  return (
    <section className="spec-amendment" aria-label="Work Owner review decision">
      <h3>{decision.text}</h3>
      <p>Unresolved issues</p>
      <ul>
        {decision.findings?.split("\n").map((issue, index) => (
          <li key={String(index)}>{issue}</li>
        ))}
      </ul>
      <div>
        {decision.choices?.map((choice) => (
          <AppButton
            key={choice.id}
            type="button"
            variant={choice.id === "stop" ? "secondary" : "primary"}
            disabled={disabled}
            onClick={() => void act(choiceAnswer(workflowId, decision.id, choice, ""))}
          >
            {choice.label}
          </AppButton>
        ))}
      </div>
    </section>
  );
}
