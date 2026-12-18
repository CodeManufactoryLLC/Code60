import { Flag, Time } from "@carbon/icons-react";
import { OverflowMenu, OverflowMenuItem } from "@carbon/react";
import type { ScheduleSummary } from "../bridge/index.js";
import { formatDateTime } from "./date-format.js";

/** When a schedule runs next, or why it does not, and what its last run found. */
export function scheduleStatus(
  schedule: Pick<
    ScheduleSummary,
    "nextRunAt" | "paused" | "pending" | "quietSkips" | "lastRun" | "onlyIfChanged"
  >,
  format: (value: string) => string = (value) => formatDateTime(value),
): string {
  const parts: string[] = [];
  if (schedule.paused) parts.push("Paused");
  else if (schedule.pending) parts.push("A run is waiting");
  else if (schedule.nextRunAt) parts.push(`Next run ${format(schedule.nextRunAt)}`);
  else parts.push("No more runs");
  if (schedule.lastRun?.outcome)
    parts.push(`last run ${schedule.lastRun.outcome === "done" ? "done" : "not done"}`);
  if (schedule.onlyIfChanged && schedule.quietSkips)
    parts.push(`${schedule.quietSkips} quiet run${schedule.quietSkips === 1 ? "" : "s"} skipped`);
  return parts.join("; ");
}

/** The hover text of a schedule: what each run does, and what done means. */
export function scheduleDetail(schedule: ScheduleSummary): string {
  return [
    schedule.when,
    `Each run: ${schedule.brief}`,
    schedule.eachRunDoneWhen ? `A run is done when: ${schedule.eachRunDoneWhen}` : "",
    schedule.goal ? `Goal: ${schedule.goal.statement}` : "",
    schedule.goal ? `Achieved when: ${schedule.goal.doneWhen}` : "",
    schedule.lastRun?.note ? `Last run: ${schedule.lastRun.note}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export interface ChatScheduleListProps {
  /** The schedules this conversation owns, next run first. */
  schedules: readonly ScheduleSummary[];
  disabled: boolean;
  onPause(schedule: ScheduleSummary, paused: boolean): void;
  onEnd(schedule: ScheduleSummary): void;
}

/**
 * Everything timed the conversation set for itself: one-time reminders, recurring duties and
 * goals, shown in the composer beside its queued messages. Pause holds a schedule; End stops it
 * for good. Either way the conversation is told before its next message.
 */
export function ChatScheduleList({ schedules, disabled, onPause, onEnd }: ChatScheduleListProps) {
  if (!schedules.length) return null;
  return (
    <ul className="chat-schedules" aria-label="Schedules">
      {schedules.map((schedule) => (
        <li key={schedule.scheduleId} className="chat-schedule">
          {schedule.goal ? (
            <Flag size={16} aria-hidden="true" className="chat-schedule-icon" />
          ) : (
            <Time size={16} aria-hidden="true" className="chat-schedule-icon" />
          )}
          <span className="chat-schedule-name" title={scheduleDetail(schedule)}>
            {schedule.name}
          </span>
          <span className="chat-schedule-meta">
            <span className="chat-schedule-when">{scheduleStatus(schedule)}</span>
            <OverflowMenu
              id={`chat-schedule-actions-${schedule.scheduleId}`}
              aria-label={`Actions for ${schedule.name}`}
              iconDescription={`Actions for ${schedule.name}`}
              flipped
              size="sm"
              disabled={disabled}
            >
              <OverflowMenuItem
                itemText={schedule.paused ? "Resume" : "Pause"}
                disabled={!schedule.paused && !schedule.nextRunAt && !schedule.pending}
                onClick={() => onPause(schedule, !schedule.paused)}
              />
              <OverflowMenuItem
                itemText="End"
                isDelete
                hasDivider
                onClick={() => onEnd(schedule)}
              />
            </OverflowMenu>
          </span>
        </li>
      ))}
    </ul>
  );
}
