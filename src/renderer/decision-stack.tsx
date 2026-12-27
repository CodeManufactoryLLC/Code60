import type { ReactNode } from "react";
import {
  DECISION_KIND_LABELS,
  type DecisionEntry,
  orderDecisions,
  waitedLabel,
} from "../bridge/index.js";

/** One thing that waits for the person, with the card that answers it. */
export interface DecisionItem extends DecisionEntry {
  node: ReactNode;
}

/** The line above a card: what kind of decision it is, who asked, and how long it has waited. */
export function decisionMeta(entry: DecisionEntry, now: number): string {
  const waited = waitedLabel(entry.askedAt, now);
  return [
    DECISION_KIND_LABELS[entry.kind],
    entry.asker ? `asked by ${entry.asker}` : "",
    entry.sending ? "answered, waiting to send" : waited,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * Everything that waits for the person in one chat, as one list: the oldest ask first, whatever
 * kind it is, so a later question never sits above an earlier one that still waits.
 */
export function DecisionStack({
  items,
  now = Date.now(),
}: {
  items: readonly DecisionItem[];
  now?: number;
}) {
  if (!items.length) return null;
  const ordered = orderDecisions(items);
  return (
    <ol className="decision-stack" aria-label={`Waiting for you: ${ordered.length}`}>
      {ordered.map((item) => (
        <li key={`${item.kind}:${item.id}`} className="decision-item" data-kind={item.kind}>
          <p className="decision-meta">{decisionMeta(item, now)}</p>
          {item.node}
        </li>
      ))}
    </ol>
  );
}
