import { Button, InlineNotification } from "@carbon/react";
import { useId } from "react";
import type { AssistantChangeCard } from "../bridge/index.js";

/**
 * A change to an assistant an agent asked for, waiting in the chat for the person. Nothing
 * changes until they press its button; Cancel declines. A delete is a danger card, where Cancel
 * is the form's default (submit) button. Like a card of questions, it never takes focus when it
 * arrives.
 */
export function AssistantChangeCardForm({
  card,
  busy,
  onAnswer,
}: {
  card: AssistantChangeCard;
  busy: boolean;
  onAnswer(confirmed: boolean): Promise<unknown>;
}) {
  const id = useId();
  const answer = (confirmed: boolean) => {
    if (!busy) void onAnswer(confirmed);
  };
  return (
    <form
      className="option-card assistant-change-card"
      data-action={card.action}
      data-danger={card.danger || undefined}
      aria-labelledby={`${id}-title`}
      aria-describedby={card.about ? `${id}-about` : undefined}
      aria-busy={busy}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        answer(!card.danger);
      }}
    >
      <header className="option-card-header">
        <h2 id={`${id}-title`}>{card.title}</h2>
      </header>
      <div className="assistant-change-card-body">
        {card.about && (
          <p id={`${id}-about`} className="assistant-change-card-about">
            {card.about}
          </p>
        )}
        {card.fields.length > 0 && (
          <dl className="assistant-change-card-fields">
            {card.fields.map((field) => (
              <div key={field.label} className="assistant-change-card-field">
                <dt>{field.label}</dt>
                {field.old === undefined ? (
                  <dd>{field.value}</dd>
                ) : (
                  <dd className="assistant-change-card-diff">
                    <span className="assistant-change-card-old">
                      <span className="assistant-change-card-tag">Now</span>
                      <del>{field.old}</del>
                    </span>
                    <span className="assistant-change-card-new">
                      <span className="assistant-change-card-tag">After</span>
                      <ins>{field.value}</ins>
                    </span>
                  </dd>
                )}
              </div>
            ))}
          </dl>
        )}
        {card.warnings.map((warning) => (
          <InlineNotification
            key={warning}
            kind="warning"
            lowContrast
            hideCloseButton
            title={warning}
          />
        ))}
      </div>
      <div className="cds--modal-footer option-card-footer">
        <Button
          kind="secondary"
          size="lg"
          type={card.danger ? "submit" : "button"}
          disabled={busy}
          onClick={card.danger ? undefined : () => answer(false)}
        >
          Cancel
        </Button>
        <Button
          kind={card.danger ? "danger" : "primary"}
          size="lg"
          type={card.danger ? "button" : "submit"}
          disabled={busy}
          onClick={card.danger ? () => answer(true) : undefined}
        >
          {card.confirm}
        </Button>
      </div>
    </form>
  );
}
