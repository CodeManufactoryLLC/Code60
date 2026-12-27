import { Subtract } from "@carbon/icons-react";
import { Button, ProgressIndicator, ProgressStep, Tag } from "@carbon/react";
import { useEffect, useId, useRef, useState } from "react";
import {
  OPTION_CARD_LIMITS,
  type OptionAnswer,
  type OptionCard,
  type OptionQuestion,
} from "../bridge/index.js";
import { Checkbox, RadioButton } from "./carbon/choices.js";
import { TextInput } from "./carbon/fields.js";
import { Textarea } from "./carbon/textarea.js";

/** What the person has put in for one question so far. */
export interface OptionDraft {
  picked: readonly number[];
  other: boolean;
  text: string;
}
export const EMPTY_DRAFT: OptionDraft = { picked: [], other: false, text: "" };

/** Picks an option, or Other, the way the question allows: one replaces, several toggles. */
export function pick(
  answer: OptionQuestion["answer"],
  draft: OptionDraft,
  option: number | "other",
): OptionDraft {
  if (answer === "one")
    return option === "other"
      ? { ...draft, picked: [], other: true }
      : { ...draft, picked: [option], other: false };
  if (option === "other") return { ...draft, other: !draft.other };
  return {
    ...draft,
    picked: draft.picked.includes(option)
      ? draft.picked.filter((each) => each !== option)
      : [...draft.picked, option],
  };
}

/** What is missing from an answer, or undefined when it is complete. */
export function missing(question: OptionQuestion, draft: OptionDraft): string | undefined {
  if (question.answer === "text" || draft.other)
    return draft.text.trim() ? undefined : "Enter an answer.";
  return draft.picked.length ? undefined : "Choose an answer.";
}

/** The answer to send; words typed under an Other that is no longer picked stay behind. */
export function toAnswer(question: OptionQuestion, draft: OptionDraft): OptionAnswer {
  const text = question.answer === "text" || draft.other ? draft.text.trim() : "";
  return { picked: [...draft.picked], ...(text ? { text } : {}) };
}

/** Whether two questions ask the same thing with the same choices, so a draft still fits. */
const sameQuestion = (a: OptionQuestion, b: OptionQuestion): boolean =>
  a.label === b.label &&
  a.question === b.question &&
  a.answer === b.answer &&
  (a.options ?? []).map(({ label }) => label).join("\n") ===
    (b.options ?? []).map(({ label }) => label).join("\n");

/**
 * The drafts for a card the agent replaced in place: what the person had put in stays for every
 * question that is unchanged, wherever it now sits, and a changed or new question starts empty.
 */
export function carryDrafts(
  before: readonly OptionQuestion[],
  drafts: readonly OptionDraft[],
  after: readonly OptionQuestion[],
): OptionDraft[] {
  return after.map((question) => {
    const index = before.findIndex((each) => sameQuestion(each, question));
    return (index < 0 ? undefined : drafts[index]) ?? EMPTY_DRAFT;
  });
}

/**
 * A card of questions from the agent, in the form of Carbon's progress dialog: one question per
 * step, and Send on the last. It stays in the chat, since the agent opens it and not the person.
 *
 * Nothing on it answers by accident. Not now only folds the card away and sends nothing; You
 * decide is its own button, and tells the agent the person left the choice to it. Once answered,
 * the card shows that the answer waits to be sent, and it can be taken back until then.
 */
export function OptionCardForm({
  card,
  busy,
  onAnswer,
  onTakeBack,
}: {
  card: OptionCard & { sending?: boolean | undefined };
  busy: boolean;
  /** Sends the answers. Without any, tells the agent to decide: the You decide button. */
  onAnswer(answers?: OptionAnswer[]): Promise<unknown>;
  /** Takes back an answer that still waits to be sent, so the card can be answered again. */
  onTakeBack?(): void;
}) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const moved = useRef(false);
  const [step, setStep] = useState(0);
  const [drafts, setDrafts] = useState<readonly OptionDraft[]>(() =>
    card.questions.map(() => EMPTY_DRAFT),
  );
  const [error, setError] = useState("");
  const [later, setLater] = useState(false);
  const { questions } = card;
  // The agent replaced the card: keep what still fits, and go back to the first question. A
  // snapshot that only repeats the card changes nothing here.
  const [shown, setShown] = useState({ revisedAt: card.revisedAt, questions });
  if (shown.revisedAt !== card.revisedAt) {
    setDrafts(carryDrafts(shown.questions, drafts, questions));
    setShown({ revisedAt: card.revisedAt, questions });
    setStep(0);
    setError("");
    setLater(false);
  }
  const last = step === questions.length - 1;
  const single = questions.length === 1;
  useEffect(() => {
    // Only a step the person takes moves focus; a card that arrives leaves it where it is.
    if (!moved.current) return;
    moved.current = false;
    const page = form.current?.querySelector(`[data-step="${step}"]`);
    page?.querySelector<HTMLElement>("input:checked, textarea")?.focus();
    if (!page?.contains(document.activeElement)) page?.querySelector("input")?.focus();
  }, [step]);
  const go = (to: number) => {
    moved.current = true;
    setError("");
    setStep(to);
  };
  const change = (index: number, next: OptionDraft) => {
    setError("");
    setDrafts((now) => now.map((draft, each) => (each === index ? next : draft)));
  };
  const next = () => {
    const question = questions[step];
    const draft = drafts[step];
    if (busy || !question || !draft) return;
    const problem = missing(question, draft);
    if (problem) setError(problem);
    else if (last)
      void onAnswer(questions.map((each, index) => toAnswer(each, drafts[index] ?? EMPTY_DRAFT)));
    else go(step + 1);
  };
  const heading = single ? questions[0]?.question : card.title;
  if (card.sending || later)
    return (
      <section className="option-card option-card-folded" aria-labelledby={`${id}-title`}>
        <header className="option-card-header">
          <h2 id={`${id}-title`}>{heading}</h2>
        </header>
        <div className="option-card-folded-body">
          <p role="status">
            {card.sending
              ? onTakeBack
                ? "Answered. Your answer is sent when the current reply ends."
                : "Answered. Your answer is being sent."
              : "Not answered. Nothing was sent, and the agent still waits for this."}
          </p>
          {card.sending ? (
            onTakeBack && (
              <Button kind="ghost" size="sm" disabled={busy} onClick={onTakeBack}>
                Change answer
              </Button>
            )
          ) : (
            <Button kind="ghost" size="sm" onClick={() => setLater(false)}>
              Answer now
            </Button>
          )}
        </div>
      </section>
    );
  return (
    <form
      ref={form}
      className="option-card"
      aria-labelledby={`${id}-title`}
      aria-busy={busy}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        next();
      }}
    >
      <header className="option-card-header">
        <h2 id={`${id}-title`}>{heading}</h2>
        {card.revisedAt && (
          <Tag type="blue" size="sm" title="The agent changed this card after it first asked">
            Updated
          </Tag>
        )}
        <Button
          kind="ghost"
          size="md"
          hasIconOnly
          renderIcon={Subtract}
          iconDescription="Not now"
          tooltipPosition="left"
          onClick={() => setLater(true)}
        />
      </header>
      {!single && (
        <ProgressIndicator className="option-card-steps" currentIndex={step} spaceEqually>
          {questions.map(({ label }) => (
            <ProgressStep key={label} label={label} />
          ))}
        </ProgressIndicator>
      )}
      <div className="option-card-body">
        {questions.map((question, index) => (
          <QuestionFields
            key={question.label}
            question={question}
            index={index}
            labelled={single ? `${id}-title` : undefined}
            shown={index === step}
            draft={drafts[index] ?? EMPTY_DRAFT}
            error={index === step ? error : ""}
            busy={busy}
            onChange={(draft) => change(index, draft)}
          />
        ))}
      </div>
      <div
        className={`cds--modal-footer option-card-footer${single ? "" : " cds--modal-footer--three-button"}`}
      >
        <Button
          kind={single ? "secondary" : "ghost"}
          size="lg"
          disabled={busy}
          title="Tells the agent you leave this decision to it"
          onClick={() => void onAnswer()}
        >
          You decide
        </Button>
        {!single && (
          <Button
            kind="secondary"
            size="lg"
            disabled={busy || step === 0}
            onClick={() => go(step - 1)}
          >
            Previous
          </Button>
        )}
        <Button kind="primary" size="lg" type="submit" disabled={busy}>
          {last ? "Send" : "Next"}
        </Button>
      </div>
    </form>
  );
}

function QuestionFields({
  question,
  index,
  labelled,
  shown,
  draft,
  error,
  busy,
  onChange,
}: {
  question: OptionQuestion;
  index: number;
  /** The heading that already asks it, when the card has one question. */
  labelled: string | undefined;
  shown: boolean;
  draft: OptionDraft;
  error: string;
  busy: boolean;
  onChange(draft: OptionDraft): void;
}) {
  const id = useId();
  const { answer } = question;
  const label = labelled ?? `${id}-question`;
  const writing = answer === "text" || draft.other;
  const option = (value: number | "other", text: string, detail?: string) => {
    const props = {
      labelText: (
        <span className="option-card-option">
          {text} {detail && <span className="option-card-detail">{detail}</span>}
        </span>
      ),
      checked: value === "other" ? draft.other : draft.picked.includes(value),
      disabled: busy,
      onChange: () => onChange(pick(answer, draft, value)),
    };
    return answer === "one" ? (
      <RadioButton key={value} name={`${id}-options`} value={String(value)} {...props} />
    ) : (
      <Checkbox key={value} {...props} />
    );
  };
  const grouping = {
    role: answer === "one" ? "radiogroup" : "group",
    "aria-labelledby": label,
  };
  const written = {
    "aria-label": answer === "text" ? question.question : `Other: ${question.question}`,
    maxLength: OPTION_CARD_LIMITS.text,
    value: draft.text,
    disabled: busy,
    invalid: !!error,
    invalidText: error,
  };
  return (
    <div
      className="option-card-question"
      {...grouping}
      data-step={index}
      data-shown={shown || undefined}
      inert={!shown}
    >
      {!labelled && (
        <p id={label} className="option-card-question-text">
          {question.question}
        </p>
      )}
      {question.options?.map((each, position) =>
        option(
          position,
          each.recommended ? `${each.label} (recommended)` : each.label,
          each.detail,
        ),
      )}
      {answer === "text" ? (
        <Textarea
          {...written}
          rows={2}
          onChange={(event) => onChange({ ...draft, text: event.target.value })}
        />
      ) : (
        <div className="option-card-other">
          {option("other", "Other")}
          {writing && (
            <TextInput
              {...written}
              size="sm"
              onChange={(event) => onChange({ ...draft, text: event.target.value })}
            />
          )}
        </div>
      )}
      {error && !writing && (
        <p className="option-card-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
