import { Timer } from "@carbon/icons-react";
import { Button, FeatureFlags, MenuItem, MenuItemDivider, OverflowMenu } from "@carbon/react";
import { useState } from "react";
import { createPortal } from "react-dom";
import type { ScheduleSummary } from "../bridge/index.js";
import { durationText } from "./chat-presentation.js";
import { formatDateTime } from "./date-format.js";
import { useDialogMenuTarget } from "./menu-items.js";
import { Modal } from "./modal.js";
import { useTicker } from "./ticker.js";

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
  onRun(schedule: ScheduleSummary): void;
  onPause(schedule: ScheduleSummary, paused: boolean): void;
  onEnd(schedule: ScheduleSummary): void;
}

export function timerCountdown(schedule: ScheduleSummary, now: number): string {
  if (schedule.paused) return "Paused";
  if (schedule.pending) return "Waiting";
  if (!schedule.nextRunAt) return "No more runs";
  const remaining = Date.parse(schedule.nextRunAt) - now;
  return remaining > 0 ? durationText(Math.ceil(remaining / 1000) * 1000) : "Due";
}

/** Only the open dialog needs a ticking clock. */
export function ChatTimersDialog({
  busy,
  onClose,
  ...props
}: ChatScheduleListProps & { busy: boolean; onClose(): void }) {
  const { ref, menuProps } = useDialogMenuTarget();
  const now = useTicker(
    props.schedules.some((s) => !s.paused && !s.pending && !!s.nextRunAt),
    1000,
  );
  return (
    <Modal
      title="Timers"
      titleContent={
        <span className="chat-timer-title">
          <Timer size={20} aria-hidden="true" />
          Timers
        </span>
      }
      size="sm"
      busy={busy}
      onClose={onClose}
    >
      <div ref={ref}>
        <ChatScheduleList {...props} {...menuProps} now={now} />
      </div>
    </Modal>
  );
}

export function ChatScheduleList({
  schedules,
  disabled,
  onRun,
  onPause,
  onEnd,
  now,
  ...menuProps
}: ChatScheduleListProps & { now: number; menuTarget?: Element }) {
  if (!schedules.length) return null;
  return (
    <FeatureFlags flags={{ "enable-v12-overflowmenu": true }}>
      <ul className="chat-schedules" aria-label="Timers">
        {schedules.map((schedule) => {
          const when = schedule.when.startsWith("once, at ")
            ? "Once"
            : schedule.when.charAt(0).toUpperCase() + schedule.when.slice(1);
          return (
            <li
              key={schedule.scheduleId}
              className="chat-schedule"
              title={[schedule.name, scheduleStatus(schedule), scheduleDetail(schedule)].join("\n")}
            >
              <span className="chat-schedule-countdown" role="timer" aria-live="off">
                {timerCountdown(schedule, now)}
              </span>
              <span className="chat-schedule-when">{when}</span>
              <span className="chat-schedule-name">“{schedule.name}”</span>
              <OverflowMenu
                {...menuProps}
                label={`Actions for ${schedule.name}`}
                menuAlignment="bottom-end"
                autoAlign
                // Beside the button and fixed, so it never widens the dialog's scrolling body.
                tooltipAlignment="left"
                tooltipAutoAlign
                size="sm"
                disabled={disabled}
              >
                <MenuItem label="Run Now" onClick={() => onRun(schedule)} />
                <MenuItem
                  label={schedule.paused ? "Resume" : "Pause"}
                  disabled={!schedule.paused && !schedule.nextRunAt && !schedule.pending}
                  onClick={() => onPause(schedule, !schedule.paused)}
                />
                <MenuItemDivider />
                <MenuItem label="End" kind="danger" onClick={() => onEnd(schedule)} />
              </OverflowMenu>
            </li>
          );
        })}
      </ul>
    </FeatureFlags>
  );
}

export function ChatTimers({
  target,
  busy,
  ...props
}: ChatScheduleListProps & { target: HTMLElement | null | undefined; busy: boolean }) {
  const [open, setOpen] = useState(false);
  const count = props.schedules.length;
  const trigger = (
    <Button
      type="button"
      kind="ghost"
      size="sm"
      className="chat-timer-button"
      aria-label={`Timers (${count})`}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={() => setOpen(true)}
    >
      <Timer size={16} aria-hidden="true" />
      {count}
    </Button>
  );
  // When a surrounding header owns placement (`target !== undefined`), wait for its ref instead
  // of rendering inline above the chat for one frame before teleporting into the header.
  return (
    <>
      {target ? createPortal(trigger, target) : target === undefined ? trigger : null}
      {open && <ChatTimersDialog {...props} busy={busy} onClose={() => setOpen(false)} />}
    </>
  );
}
