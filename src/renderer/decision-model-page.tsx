import { SelectItem } from "@carbon/react";
import { useEffect, useRef, useState } from "react";
import {
  type ApplicationClient,
  DECISION_LIMITS,
  type DecisionAnswer,
  type DecisionQuestion,
  type DecisionResult,
  type DecisionStatus,
} from "../bridge/index.js";
import { randomId } from "./browser-platform.js";
import { Button as AppButton } from "./carbon/button.js";
import { Select, TextInput } from "./carbon/fields.js";
import { Textarea } from "./carbon/textarea.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { pageDefinitions } from "./navigation.js";
import { SettingsCard, SettingsHeader } from "./settings-layout.js";

type QuestionType = DecisionQuestion["type"];
const QUESTION_ID = "question";
const examples: Record<QuestionType, { instructions: string; lines: string }> = {
  choice: {
    instructions: "What must happen next?",
    lines: [
      "retry: run the same step again without changes",
      "fix: the agent must correct its own change",
      "escalate: a person must decide",
    ].join("\n"),
  },
  score: {
    instructions: "How urgent is this?",
    lines: ["not urgent", "soon", "blocking"].join("\n"),
  },
  boolean: { instructions: "Did the tests fail?", lines: "" },
};
const exampleState =
  "The agent changed the merge logic in src/git/worktree.ts. Then the test suite failed with 3 errors in src/git/worktree.test.ts.";

const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/** Builds the one question of the form, or explains what the form still needs. */
/** The State line of the model summary. Packages leave the model out, so most installs show Not installed. */
export function decisionStateLabel(status: Pick<DecisionStatus, "available" | "loaded">) {
  if (!status.available)
    return "Not installed. In a source checkout, run npm run prepare:decision-model.";
  return status.loaded
    ? "Loaded in memory"
    : "Not loaded. The first decision loads the model, which can take a minute.";
}

export function decisionQuestion(
  type: QuestionType,
  instructions: string,
  text: string,
): DecisionQuestion | string {
  const base = { id: QUESTION_ID, instructions: instructions.trim() };
  if (!base.instructions) return "Enter a question.";
  if (type === "boolean") return { ...base, type };
  const entries = lines(text);
  if (entries.length < 2 || entries.length > DECISION_LIMITS.options)
    return `Enter 2 to ${DECISION_LIMITS.options} ${type === "choice" ? "options" : "levels"}, one on each line.`;
  if (type === "score") return { ...base, type, levels: entries };
  const options = entries.map((entry) => {
    const split = entry.indexOf(":");
    const label = (split < 0 ? entry : entry.slice(0, split)).trim();
    const description = split < 0 ? "" : entry.slice(split + 1).trim();
    return description ? { label, description } : { label };
  });
  if (options.some((option) => !option.label)) return "Each option needs a label before the colon.";
  if (new Set(options.map((option) => option.label)).size !== options.length)
    return "Each option needs a different label.";
  return { ...base, type, options };
}

/** Sends the form as one decision, or explains why it could not be answered. */
export async function requestDecision(
  api: Pick<ApplicationClient, "runDecision">,
  requestId: string,
  form: { state: string; type: QuestionType; instructions: string; entries: string },
): Promise<{ result: DecisionResult } | { error: string }> {
  const question = decisionQuestion(form.type, form.instructions, form.entries);
  if (typeof question === "string") return { error: question };
  if (!form.state.trim()) return { error: "Enter the text to decide about." };
  try {
    return {
      result: await api.runDecision({ requestId, state: form.state, questions: [question] }),
    };
  } catch (cause) {
    return { error: errorMessage(cause, "Could not run the decision model.") };
  }
}

const percent = (value: number) => `${(value * 100).toFixed(1)}%`;

export function DecisionAnswerView({ answer }: { answer: DecisionAnswer }) {
  const rows =
    answer.type === "boolean"
      ? [
          { label: "Yes", probability: answer.probability },
          { label: "No", probability: 1 - answer.probability },
        ]
      : answer.probabilities;
  return (
    <>
      <p className="decision-answer">
        {answer.type === "choice"
          ? `Answer: ${answer.choice}`
          : answer.type === "score"
            ? `Expected level: ${answer.score.toFixed(2)} (levels start at 0)`
            : `Answer: ${answer.probability >= 0.5 ? "Yes" : "No"}`}
      </p>
      <table className="decision-probabilities">
        <caption>Probability of each answer</caption>
        <thead>
          <tr>
            <th scope="col">{answer.type === "score" ? "Level" : "Answer"}</th>
            <th scope="col">Probability</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={row.label}>
              <th scope="row">{answer.type === "score" ? `${index}: ${row.label}` : row.label}</th>
              <td>{percent(row.probability)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="decision-summary">
        <div>
          <dt>Confidence</dt>
          <dd>{percent(answer.confidence)}</dd>
        </div>
        <div>
          <dt>Probability that the model can act without escalation</dt>
          <dd>{percent(answer.actProbability)}</dd>
        </div>
      </dl>
      {answer.stateTruncated && (
        <p role="status">The text was too long. The model did not read the end of it.</p>
      )}
    </>
  );
}

export function DecisionModelPage({
  api,
}: {
  api: Pick<ApplicationClient, "decisionStatus" | "runDecision" | "cancelDecision">;
}) {
  const [status, setStatus] = useState<DecisionStatus>();
  const [state, setState] = useState(exampleState);
  const [type, setType] = useState<QuestionType>("choice");
  const [instructions, setInstructions] = useState(examples.choice.instructions);
  const [entries, setEntries] = useState(examples.choice.lines);
  const [result, setResult] = useState<DecisionResult>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const alive = useRef(true);
  const current = useRef<string | undefined>(undefined);
  useEffect(() => {
    alive.current = true;
    void api
      .decisionStatus()
      .then((next) => {
        if (alive.current) setStatus(next);
      })
      .catch(() => {
        if (alive.current)
          setError("Decision model status is unavailable. Reload the application to retry.");
      });
    return () => {
      alive.current = false;
      if (current.current) void api.cancelDecision(current.current).catch(() => {});
    };
  }, [api]);
  const busy = pending || !!status?.operation;
  async function run() {
    if (busy) return;
    const requestId = randomId();
    current.current = requestId;
    setPending(true);
    setError("");
    const outcome = await requestDecision(api, requestId, { state, type, instructions, entries });
    if (!alive.current || current.current !== requestId) return;
    if ("error" in outcome) setError(outcome.error);
    else setResult(outcome.result);
    current.current = undefined;
    setPending(false);
    void api
      .decisionStatus()
      .then((next) => {
        if (alive.current) setStatus(next);
      })
      .catch(() => {});
  }
  const answer = result?.answers[0];
  return (
    <main className="decision-model-page" aria-label={pageDefinitions["decision-model"].label}>
      <SettingsHeader
        page="decision-model"
        tip="Laya is a small model that answers a question about a text with a probability for each permitted answer. It does not write text. It runs on this computer and sends nothing to a provider. This page is a manual test: no Code60 function uses these answers. Without training on your own data the answers can be wrong, so examine the probabilities."
      />
      <SettingsCard>
        <dl className="decision-summary">
          <div>
            <dt>Bundled model</dt>
            <dd>{status?.model ?? "Laya English (FP32, CPU)"}</dd>
          </div>
          {status && (
            <>
              <div>
                <dt>Source</dt>
                <dd>
                  {status.source} ({status.license})
                </dd>
              </div>
              <div>
                <dt>State</dt>
                <dd>{decisionStateLabel(status)}</dd>
              </div>
            </>
          )}
        </dl>
        <div role="status">{busy ? "Deciding…" : ""}</div>
        {error && <ErrorNotice message={error} />}
      </SettingsCard>
      <SettingsCard title="Ask a question">
        <form
          className="decision-form"
          onSubmit={(event) => {
            event.preventDefault();
            void run();
          }}
        >
          <Textarea
            id="decision-state"
            labelText="Text to decide about"
            hideLabel={false}
            rows={4}
            maxLength={DECISION_LIMITS.state}
            value={state}
            onChange={(event) => setState(event.target.value)}
          />
          <Select
            id="decision-type"
            labelText="Answer type"
            value={type}
            onChange={(event) => {
              const next = event.target.value as QuestionType;
              setType(next);
              setInstructions(examples[next].instructions);
              setEntries(examples[next].lines);
              setResult(undefined);
            }}
          >
            <SelectItem value="choice" text="One of a set of options" />
            <SelectItem value="score" text="A level on a scale" />
            <SelectItem value="boolean" text="Yes or no" />
          </Select>
          <TextInput
            id="decision-instructions"
            labelText="Question"
            maxLength={DECISION_LIMITS.instructions}
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
          />
          {type !== "boolean" && (
            <Textarea
              id="decision-entries"
              labelText={
                type === "choice"
                  ? "Options, one on each line. Optional description after a colon."
                  : "Levels, one on each line, lowest first"
              }
              hideLabel={false}
              rows={4}
              value={entries}
              onChange={(event) => setEntries(event.target.value)}
            />
          )}
          <div className="decision-actions">
            <AppButton
              type="submit"
              variant="primary"
              disabled={busy || status?.available === false}
            >
              Decide
            </AppButton>
            {busy && (
              <AppButton
                onClick={() => {
                  const id = status?.operation?.requestId ?? current.current;
                  if (id)
                    void api
                      .cancelDecision(id)
                      .catch(() => setError("Cancellation failed. Try again."));
                }}
              >
                Cancel
              </AppButton>
            )}
          </div>
        </form>
      </SettingsCard>
      {result && answer && (
        <section className="decision-result" aria-label="Decision">
          <DecisionAnswerView answer={answer} />
          <p className="decision-usage">
            {result.inputTokens.toLocaleString()} tokens read in{" "}
            {result.milliseconds.toLocaleString()} ms.
          </p>
        </section>
      )}
    </main>
  );
}
