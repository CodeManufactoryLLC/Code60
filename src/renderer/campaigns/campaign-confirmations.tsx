import { useState } from "react";
import type { CampaignConfirmation } from "../../bridge/index.js";
import { Button } from "../carbon/button.js";
import { errorMessage } from "../error-message.js";
import { ErrorNotice } from "../error-notice.js";

interface CardProps {
  openLink(link: { url: string }): Promise<boolean>;
  onConfirm(action: CampaignConfirmation, confirmed: boolean): Promise<void>;
}

/** What an agent may not do by itself, each with the button that does exactly that (REQ-9.2). */
export function CampaignConfirmations({
  confirmations,
  ...card
}: { confirmations: readonly CampaignConfirmation[] } & CardProps) {
  return (
    <div className="campaign-questions">
      {confirmations.map((action) => (
        <ConfirmationCard key={action.id} action={action} {...card} />
      ))}
    </div>
  );
}

/** One action past the limit, with the button that does exactly that. */
export function ConfirmationCard({
  action,
  openLink,
  onConfirm,
}: { action: CampaignConfirmation } & CardProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { title, about, commit, url } = action;
  const answer = async (confirmed: boolean) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onConfirm(action, confirmed);
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
    }
  };
  return (
    <section className="campaign-question" aria-label={title}>
      {about && <p className="campaign-question-text">{about}</p>}
      {commit && <p className="campaign-commit">Commit {commit.slice(0, 7)}</p>}
      {error && <ErrorNotice message={error} />}
      <div className="campaign-question-actions">
        <Button
          variant="primary"
          className="small"
          disabled={busy}
          onClick={() => void answer(true)}
        >
          {title}
        </Button>
        <Button
          variant="secondary"
          className="small"
          disabled={busy}
          onClick={() => void answer(false)}
        >
          Decline
        </Button>
        {url && (
          <Button variant="quiet" className="small" onClick={() => void openLink({ url })}>
            Open on GitHub
          </Button>
        )}
      </div>
    </section>
  );
}
