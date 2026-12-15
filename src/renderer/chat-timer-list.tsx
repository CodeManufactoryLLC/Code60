import { Time } from "@carbon/icons-react";
import { type TimerSummary, timerInterval } from "../bridge/index.js";
import { Button } from "./carbon/button.js";
import { formatDateTime } from "./date-format.js";
import { Icon } from "./icons.js";

/** When a timer next wakes its chat, and how it repeats after that. */
export function timerWhen(
  timer: Pick<TimerSummary, "nextAt" | "repeatSeconds" | "remaining">,
  format: (value: string) => string = (value) => formatDateTime(value),
): string {
  const next = format(timer.nextAt);
  if (timer.repeatSeconds === undefined) return next;
  if (timer.remaining === 1) return `${next}, last time`;
  const every = `then every ${timerInterval(timer.repeatSeconds * 1000)}`;
  if (timer.remaining === undefined) return `${next}, ${every}`;
  const more = timer.remaining - 1;
  return `${next}, ${every}, ${more} more time${more === 1 ? "" : "s"}`;
}

export interface ChatTimerListProps {
  /** The chat's timers, soonest first. */
  timers: readonly TimerSummary[];
  disabled: boolean;
  onCancel(timer: TimerSummary): void;
}

/**
 * Timers the agent set for itself with `code60_set_timer`, shown inside the composer beside the
 * queued messages: each one reaches the chat later. Cancel stops a timer for good.
 */
export function ChatTimerList({ timers, disabled, onCancel }: ChatTimerListProps) {
  if (!timers.length) return null;
  return (
    <ul className="chat-timers" aria-label="Timers">
      {timers.map((timer) => (
        <li key={timer.timerId} className="chat-timer">
          <Time size={16} aria-hidden="true" className="chat-timer-icon" />
          <span className="chat-timer-note" title={timer.note}>
            {timer.note}
          </span>
          <span className="chat-timer-meta">
            <span className="chat-timer-when">{timerWhen(timer)}</span>
            <Button
              type="button"
              className="icon-button"
              disabled={disabled}
              aria-label={`Cancel timer ${timer.timerId}`}
              data-tooltip="Cancel timer"
              onClick={() => onCancel(timer)}
            >
              <Icon name="close" />
            </Button>
          </span>
        </li>
      ))}
    </ul>
  );
}
