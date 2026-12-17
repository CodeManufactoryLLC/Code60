import { Flag } from "@carbon/icons-react";
import { type GoalSummary, timerInterval } from "../bridge/index.js";
import { Button } from "./carbon/button.js";
import { formatDateTime } from "./date-format.js";
import { Icon } from "./icons.js";

/** When a goal next checks in, how often, and how many quiet check-ins it skipped in a row. */
export function goalWhen(
  goal: Pick<GoalSummary, "nextCheckAt" | "checkEverySeconds" | "quietSkips">,
  format: (value: string) => string = (value) => formatDateTime(value),
): string {
  const when = `Checks in ${format(goal.nextCheckAt)}, then every ${timerInterval(goal.checkEverySeconds * 1000)}`;
  if (!goal.quietSkips) return when;
  return `${when}; ${goal.quietSkips} quiet check-in${goal.quietSkips === 1 ? "" : "s"} skipped`;
}

export interface ChatGoalListProps {
  /** The goals Relay or this Custom Assistant owns, next check-in first. */
  goals: readonly GoalSummary[];
  disabled: boolean;
  onEnd(goal: GoalSummary): void;
}

/**
 * Goals the conversation owns over days or weeks, shown in the composer beside its timers. Each
 * checks in on its schedule while something it watches changes. End stops a goal for good.
 */
export function ChatGoalList({ goals, disabled, onEnd }: ChatGoalListProps) {
  if (!goals.length) return null;
  return (
    <ul className="chat-timers chat-goals" aria-label="Goals">
      {goals.map((goal) => (
        <li key={goal.goalId} className="chat-timer">
          <Flag size={16} aria-hidden="true" className="chat-timer-icon" />
          <span
            className="chat-timer-note"
            title={`${goal.statement}\nDone when: ${goal.doneWhen}`}
          >
            {goal.statement}
          </span>
          <span className="chat-timer-meta">
            <span className="chat-timer-when">{goalWhen(goal)}</span>
            <Button
              type="button"
              className="icon-button"
              disabled={disabled}
              aria-label={`End goal ${goal.goalId}`}
              data-tooltip="End goal"
              onClick={() => onEnd(goal)}
            >
              <Icon name="close" />
            </Button>
          </span>
        </li>
      ))}
    </ul>
  );
}
