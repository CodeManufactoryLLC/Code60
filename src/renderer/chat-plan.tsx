import { memo, useState } from "react";
import type { RunEvent } from "../core/index.js";
import { Icon, type IconName } from "./icons.js";
import { extendsEvents } from "./transcript.js";

type AgentPlanEntry = Extract<RunEvent, { type: "plan" }>["entries"][number];

/** The agent's current plan, as its newest `plan` event wrote it. */
export interface ShownPlan {
  /** The event's index, so a newer plan is a new object and an unchanged one is not. */
  index: number;
  entries: readonly AgentPlanEntry[];
  /** Entries past the stored cap. */
  omitted?: number;
}

/**
 * Follows a conversation's events to its current plan. Each `plan` event replaces the whole plan
 * and an empty one clears it; a new prompt from the person clears it too, so a plan from an
 * earlier turn is never shown as this turn's. Like the transcript builder, a call reads only the
 * events added since the last one and returns the same plan object while nothing changed.
 */
export function planTracker(): (events: readonly RunEvent[]) => ShownPlan | undefined {
  let seen: readonly RunEvent[] = [];
  let plan: ShownPlan | undefined;
  return (events) => {
    if (events === seen) return plan;
    let start = seen.length;
    if (!extendsEvents(seen, events)) {
      plan = undefined;
      start = 0;
    }
    for (let index = start; index < events.length; index++) {
      const event = events[index];
      if (event?.type === "plan")
        plan = event.entries.length
          ? { index, entries: event.entries, ...(event.omitted ? { omitted: event.omitted } : {}) }
          : undefined;
      else if (event?.type === "prompt" && event.origin !== "automatic") plan = undefined;
    }
    seen = events;
    return plan;
  };
}

const statuses: Record<AgentPlanEntry["status"], { icon: IconName; text: string }> = {
  pending: { icon: "radio-button", text: "To do" },
  in_progress: { icon: "in-progress", text: "In progress" },
  completed: { icon: "checkmark--outline", text: "Done" },
};

/** The plan's one-line summary, which is also its accessible name. */
export function planSummary(plan: ShownPlan): string {
  const total = plan.entries.length + (plan.omitted ?? 0);
  const done = plan.entries.filter((entry) => entry.status === "completed").length;
  return `Plan, ${done} of ${total} done`;
}

/**
 * The agent's current plan, after the session notices and before the live status. It is open
 * while the turn is live and collapses to its summary once the turn ends; the reader's own
 * toggle holds until the turn starts or ends. Entry text is untrusted and rendered as text only.
 * Entries change in place, so a status change never moves a row.
 */
export const ChatPlan = memo(function ChatPlan({
  id,
  plan,
  live,
}: {
  id: string;
  plan: ShownPlan;
  live: boolean;
}) {
  const [choice, setChoice] = useState<{ live: boolean; open: boolean }>();
  const open = choice?.live === live ? choice.open : live;
  const listId = `${id}-list`;
  const summary = planSummary(plan);
  return (
    <section className="chat-steps chat-plan" aria-label="Agent plan">
      <button
        type="button"
        className="chat-steps-toggle"
        id={id}
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setChoice({ live, open: !open })}
      >
        <Icon name={open ? "chevron--down" : "chevron--right"} aria-hidden="true" />
        <span>{summary}</span>
      </button>
      {open && (
        <ol id={listId} className="chat-steps-list" aria-label={summary}>
          {plan.entries.map((entry, position) => {
            const status = statuses[entry.status];
            return (
              // Entries have no ids; a replaced plan keeps rows by position.
              // biome-ignore lint/suspicious/noArrayIndexKey: the position is the entry's identity.
              <li key={position} className="chat-step chat-plan-entry" data-status={entry.status}>
                <Icon name={status.icon} aria-hidden="true" />
                <span className="chat-step-text">
                  <span className="sr-only">{status.text}: </span>
                  <span className="chat-step-title">{entry.content}</span>
                  {entry.priority === "high" && (
                    <span className="chat-step-meta">high priority</span>
                  )}
                </span>
              </li>
            );
          })}
          {plan.omitted ? (
            <li className="chat-step chat-plan-entry">
              <span className="chat-step-text">{plan.omitted} more not shown</span>
            </li>
          ) : null}
        </ol>
      )}
    </section>
  );
});
