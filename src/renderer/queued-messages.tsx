import { useState } from "react";
import { DECISION_KIND_LABELS, type QueuedMessage } from "../bridge/index.js";
import { Button } from "./carbon/button.js";
import { Icon } from "./icons.js";
import { Modal } from "./modal.js";

export interface QueuedMessagesProps {
  /** The backend's queue for this conversation, oldest first. */
  items: readonly QueuedMessage[];
  /** The queue waits for the user (after Stop, a failed send or a restart). */
  held: boolean;
  disabled: boolean;
  /** The composer has text or attachments that Edit would replace. */
  draftDirty: boolean;
  onEdit(item: QueuedMessage): void;
  onRemove(item: QueuedMessage): void;
  onSendNow(item: QueuedMessage): void;
  onClear(): void;
  onResume(): void;
}

/**
 * What a queued answer to a card shows in place of the text Code60 will send for it: which card
 * it answers. The full text is in the row's tooltip.
 */
export function queuedAnswerLabel(item: QueuedMessage): string | undefined {
  return item.decision
    ? `Your answer: ${item.decision.title || DECISION_KIND_LABELS[item.decision.kind]}`
    : undefined;
}

/** What a queued message carries besides its text, for its row. */
function queuedDetails(item: QueuedMessage): string[] {
  const attachments =
    (item.references?.length ?? 0) + (item.files?.length ?? 0) + (item.images?.length ?? 0);
  return [
    ...(attachments ? [`${attachments} attachment${attachments === 1 ? "" : "s"}`] : []),
    ...(item.state === "held" ? ["Held"] : []),
  ];
}

/**
 * Messages waiting for the running turn, shown inside the composer above the draft. It reads the
 * backend's queue, so every view of a conversation (Chat and the Mission Control drawer) shows
 * the same items. Edit takes a message out of the queue and back into the composer; it asks
 * first when that would replace a draft.
 */
export function QueuedMessages({
  items,
  held,
  disabled,
  draftDirty,
  onEdit,
  onRemove,
  onSendNow,
  onClear,
  onResume,
}: QueuedMessagesProps) {
  const [confirm, setConfirm] = useState<
    { kind: "clear" } | { kind: "edit"; item: QueuedMessage } | null
  >(null);
  if (!items.length) return null;
  const many = items.length > 1;
  const count = many ? `${items.length} queued messages` : "1 queued message";
  // Resume queue beside the count says what held means.
  const summary = held ? `${count}, held.` : `${count}.`;
  return (
    <section className="queued-messages" aria-label="Queued messages">
      {many || held ? (
        <div className="queued-messages-header">
          <p role="status">{summary}</p>
          {held && (
            <Button
              variant="quiet"
              type="button"
              className="small"
              disabled={disabled}
              onClick={onResume}
            >
              Resume queue
            </Button>
          )}
          {many && (
            <Button
              variant="quiet"
              type="button"
              className="small"
              disabled={disabled}
              onClick={() => setConfirm({ kind: "clear" })}
            >
              Clear all
            </Button>
          )}
        </div>
      ) : (
        <p role="status" className="sr-only">
          {summary}
        </p>
      )}
      <ol>
        {items.map((item, index) => {
          const name = `queued message ${index + 1}`;
          const answer = queuedAnswerLabel(item);
          // An answer the card already recorded must reach the agent, so it cannot be removed.
          const recorded = !!item.decision && !item.decision.reopens;
          return (
            <li key={item.id} className="queued-message" data-state={item.state}>
              <Icon name="time" className="queued-message-icon" />
              {item.command && <span className="status-label">${item.command}</span>}
              {answer && <span className="status-label">Answered on a card</span>}
              <span className="queued-message-text" title={item.text}>
                {answer ?? (item.text || item.images?.map((image) => image.name).join(", "))}
              </span>
              {queuedDetails(item).map((detail) => (
                <span className="status-label" key={detail}>
                  {detail}
                </span>
              ))}
              <span className="queued-message-actions">
                <Button
                  type="button"
                  className="icon-button"
                  disabled={disabled}
                  aria-label={`Send ${name} now`}
                  data-tooltip="Send now, stopping the current reply"
                  onClick={() => onSendNow(item)}
                >
                  <Icon name="arrow--up" />
                </Button>
                {!item.decision && (
                  <Button
                    type="button"
                    className="icon-button"
                    disabled={disabled}
                    aria-label={`Edit ${name}`}
                    data-tooltip="Edit"
                    onClick={() => (draftDirty ? setConfirm({ kind: "edit", item }) : onEdit(item))}
                  >
                    <Icon name="edit" />
                  </Button>
                )}
                {!recorded && (
                  <Button
                    type="button"
                    className="icon-button"
                    disabled={disabled}
                    aria-label={answer ? `Take back ${name}` : `Remove ${name}`}
                    data-tooltip={answer ? "Take back this answer" : "Remove"}
                    onClick={() => onRemove(item)}
                  >
                    <Icon name="close" />
                  </Button>
                )}
              </span>
              {item.state === "failed" && (
                <p className="queued-message-error" role="alert">
                  Not sent{item.error ? `: ${item.error}` : "."}
                </p>
              )}
            </li>
          );
        })}
      </ol>
      {confirm && (
        <Modal
          size="sm"
          title={confirm.kind === "clear" ? "Clear queued messages?" : "Replace your draft?"}
          busy={false}
          initialFocus=".cds--btn--secondary"
          onClose={() => setConfirm(null)}
          footer={
            <>
              <Button variant="secondary" type="button" onClick={() => setConfirm(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                type="button"
                className={confirm.kind === "clear" ? "destructive" : ""}
                onClick={() => {
                  setConfirm(null);
                  if (confirm.kind === "clear") onClear();
                  else onEdit(confirm.item);
                }}
              >
                {confirm.kind === "clear" ? `Clear ${items.length} messages` : "Replace draft"}
              </Button>
            </>
          }
        >
          {null}
        </Modal>
      )}
    </section>
  );
}
