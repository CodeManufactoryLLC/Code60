import { createContext, useContext, useState } from "react";
import type { WorkflowRecord, WorkflowRequest } from "../../../bridge/index.js";
import {
  choiceAnswer,
  ErrorNotice,
  errorMessage,
  handedBackText,
  type WorkflowChoice,
  WorkflowChoices,
  workflowHandedBack,
} from "../../kit.js";
import type { LineRow } from "./factory-line.js";
import type { LineProgress } from "./factory-line-progress.js";

/** Sends a person's answer to a build's question from the line. */
export type LineAnswer = (request: Extract<WorkflowRequest, { action: "answer" }>) => Promise<void>;

/**
 * How the line's cards answer a build's stop question: the way to send an answer and each spec's
 * latest workflow, by spec ID. Absent, the cards offer no choices.
 */
export const LineAnswerContext = createContext<
  { answer: LineAnswer; runs: ReadonlyMap<string, WorkflowRecord> } | undefined
>(undefined);

/**
 * The workflow of the build a spec's Factory item names, when the line has read it: the row's own
 * while it builds, otherwise the spec's latest one if it is that build.
 */
export function lineItemRun(
  row: Pick<LineRow, "run" | "item" | "specId">,
  runs: ReadonlyMap<string, WorkflowRecord>,
): WorkflowRecord | undefined {
  const run = row.run ?? runs.get(row.specId);
  return run && row.item?.workflowId === run.id ? run : undefined;
}

/**
 * The stop question a spec's build waits on with choices, while its workflow is paused for it;
 * undefined for any other question, which is answered in the workflow itself.
 */
export function lineChoiceQuestion(
  run: WorkflowRecord | undefined,
): { workflowId: string; questionId: string; choices: WorkflowChoice[] } | undefined {
  if (!run?.snapshot || run.stopPending) return undefined;
  const decision = run.snapshot.decisions?.find(
    (candidate) => candidate.kind === "choice" && !!candidate.choices?.length,
  );
  if (!decision?.choices) return undefined;
  return { workflowId: run.id, questionId: decision.id, choices: decision.choices };
}

/** What a spec's card says once its build's stop question was answered (REQ-3.1). */
export function lineHandedBack(
  run: WorkflowRecord | undefined,
  item: LineRow["item"],
): string | undefined {
  return run ? workflowHandedBack(run, item)?.text : undefined;
}

/** A spec's progress without its badge, once the card says the question was answered. */
export function withoutBadge(progress: LineProgress): LineProgress {
  const { badge: _answered, ...rest } = progress;
  return rest;
}

/**
 * Under a spec's Question waiting badge: the choices its build's stop question offers, each a
 * button, with an optional note (REQ-1.1). Once answered, the card says it was handed back.
 */
export function LineRowChoices({ row }: { row: LineRow }) {
  const line = useContext(LineAnswerContext);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The question just answered, until the line reads the workflow again.
  const [sent, setSent] = useState<{ questionId: string; label: string }>();
  const run = line ? lineItemRun(row, line.runs) : undefined;
  const handed = lineHandedBack(run, row.item);
  if (handed) return <p className="factory-line-handed-back">{handed}</p>;
  // Only while the Factory marks the spec's question asked does the card answer it.
  const question = row.item?.asked ? lineChoiceQuestion(run) : undefined;
  if (!line || !question) return null;
  if (sent?.questionId === question.questionId)
    return <p className="factory-line-handed-back">{handedBackText(sent.label)}</p>;
  const answer = line.answer;
  const choose = async (choice: WorkflowChoice) => {
    setBusy(true);
    setError("");
    try {
      await answer(choiceAnswer(question.workflowId, question.questionId, choice, note));
      setNote("");
      setSent({ questionId: question.questionId, label: choice.label });
    } catch (cause) {
      setError(errorMessage(cause, "Could not send the answer."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="factory-line-choices">
      <WorkflowChoices
        questionId={`${row.specId}-${question.questionId}`}
        choices={question.choices}
        note={note}
        disabled={busy}
        onNote={setNote}
        onChoose={(choice) => void choose(choice)}
      />
      {error && <ErrorNotice message={error} />}
    </div>
  );
}
