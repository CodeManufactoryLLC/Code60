/**
 * The message Code60 sends a project chat when timers it set come due (`timer.wake` in the prompt
 * catalog). It states recorded facts and the chat's own notes only, so it has `render` coverage.
 *
 * This file must not construct Zod schemas: the prompt catalog imports it.
 */

export const TIMER_WAKE_HEADER =
  "Code60 timer wake-up: a timer you set in this chat came due. This message is from Code60, not from the user.";

/** One line per timer that came due; the note is the chat's own text from code60_set_timer. */
export const TIMER_WAKE_ITEM_TEMPLATE =
  "- Timer {{timerId}} ({{schedule}}), due at {{dueAt}}{{merged}}. Your note: {{note}}";

export const TIMER_WAKE_FIELDS = ["timerId", "schedule", "dueAt", "merged", "note"] as const;

/** A timer that came due and is waiting for the chat's next free turn. */
export interface TimerWake {
  timerId: string;
  note: string;
  /** When the timer came due, in epoch milliseconds. */
  dueAt: number;
  /** Later times the same timer came due before this wake-up was delivered. */
  merged: number;
  /** Repeat interval in milliseconds; absent for a one-time timer. */
  repeatMs?: number | undefined;
  /** Wake-ups the timer has left after this one; absent when it repeats until cancelled. */
  remaining?: number | undefined;
}

/** An interval in words, such as "5 minutes" or "90 seconds". */
export function timerInterval(milliseconds: number): string {
  const seconds = Math.round(milliseconds / 1000);
  const units: [number, string][] = [
    [86_400, "day"],
    [3_600, "hour"],
    [60, "minute"],
    [1, "second"],
  ];
  for (const [size, unit] of units)
    if (seconds % size === 0) {
      const count = seconds / size;
      return `${count} ${unit}${count === 1 ? "" : "s"}`;
    }
  return `${seconds} seconds`;
}

/** How a timer repeats, in the words the wake-up message and the tool results use. */
export function timerSchedule(repeatMs: number | undefined, remaining: number | undefined): string {
  if (repeatMs === undefined) return "one-time";
  const every = `repeats every ${timerInterval(repeatMs)}`;
  if (remaining === undefined) return `${every} until cancelled`;
  if (remaining === 0) return `${every}; this was its last wake-up`;
  return `${every}; ${remaining} more wake-up${remaining === 1 ? "" : "s"}`;
}

const fill = (template: string, values: Readonly<Record<string, string>>) =>
  template.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => {
    if (!Object.hasOwn(values, name)) throw new Error(`timer.wake: unknown merge field '${name}'`);
    return values[name] as string;
  });

/** The text of one wake-up message for the timers that came due, oldest first. */
export function renderTimerWake(wakes: readonly TimerWake[]): string {
  const items = wakes.map((wake) =>
    fill(TIMER_WAKE_ITEM_TEMPLATE, {
      timerId: wake.timerId,
      schedule: timerSchedule(wake.repeatMs, wake.remaining),
      dueAt: new Date(wake.dueAt).toISOString(),
      merged:
        wake.merged > 0
          ? ` (it also came due ${wake.merged} more time${wake.merged === 1 ? "" : "s"} while this chat was busy or paused; merged into this one)`
          : "",
      note: wake.note,
    }),
  );
  return [TIMER_WAKE_HEADER, ...items].join("\n");
}
