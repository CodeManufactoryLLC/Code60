/**
 * The message Code60 sends a conversation when runs of schedules it owns come due
 * (`task.schedule-run` in the prompt catalog), and the notice that the person paused, resumed or
 * ended some of them (`task.schedule-changed`).
 *
 * This file must not construct Zod schemas: the prompt catalog imports it.
 */

import type { ScheduleNotice, ScheduleRun } from "./schedules.js";

export const SCHEDULE_RUN_HEADER =
  "Code60 schedule: runs of schedules this conversation owns are ready. Each one came due at its time, unless its line says the person started it with Run now. This message is from Code60, not from the user.";

/** One block per run; the name, brief, done-whens and goal are the conversation's own text. */
export const SCHEDULE_RUN_ITEM_TEMPLATE = [
  '- Schedule {{scheduleId}} "{{name}}" ({{when}}), {{due}}{{merged}}.',
  "  Each run: {{brief}}",
  "{{eachRunDoneWhen}}{{goal}}{{changes}}",
].join("\n");

export const SCHEDULE_RUN_FOOTER =
  "Do what each schedule's brief asks. Where a run has a done-when, check it yourself, then record the result with code60_report_run. Where a schedule has a goal, check it against its done-when, reading what changed for yourself rather than trusting these lines: if it is achieved, end the schedule with code60_end_schedule and tell the user; otherwise take the next step it needs, or tell the user what you need from them.";

export const SCHEDULE_RUN_FIELDS = [
  "scheduleId",
  "name",
  "when",
  "due",
  "merged",
  "brief",
  "eachRunDoneWhen",
  "goal",
  "changes",
] as const;

export const SCHEDULE_CHANGED_HEADER =
  "Code60 notice: the user changed these schedules from the chat or the Schedules page. This notice is from Code60, not from the user.";

/** One line per change; the name is the conversation's own text. */
export const SCHEDULE_CHANGED_ITEM_TEMPLATE =
  '- Schedule {{scheduleId}} "{{name}}": {{change}} at {{at}}.';

export const SCHEDULE_CHANGED_FOOTER =
  "Do not work on ended or paused schedules, and do not set them again unless the user asks.";

export const SCHEDULE_CHANGED_FIELDS = ["scheduleId", "name", "change", "at"] as const;

const fill = (template: string, values: Readonly<Record<string, string>>, id: string) =>
  template.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => {
    if (!Object.hasOwn(values, name)) throw new Error(`${id}: unknown merge field '${name}'`);
    return values[name] as string;
  });

/** The text of one message for the runs that came due, oldest first. */
export function renderScheduleRun(runs: readonly ScheduleRun[]): string {
  const items = runs.map((run) =>
    fill(
      SCHEDULE_RUN_ITEM_TEMPLATE,
      {
        scheduleId: run.scheduleId,
        name: run.name,
        when: run.when,
        due: run.startedByPerson
          ? `started by the person with Run now at ${run.dueAt}, ahead of its time`
          : `due at ${run.dueAt}`,
        merged:
          run.merged > 0
            ? ` (it came due ${run.merged} more time${run.merged === 1 ? "" : "s"} while this conversation was busy; merged into this one)`
            : "",
        brief: run.brief,
        eachRunDoneWhen: run.eachRunDoneWhen
          ? `  This run is done when: ${run.eachRunDoneWhen}\n`
          : "",
        goal: run.goal
          ? `  Goal, set ${run.goal.setAt}: ${run.goal.statement}\n  Goal is achieved when: ${run.goal.doneWhen}\n`
          : "",
        changes:
          run.onlyIfChanged && run.changes.length
            ? `  Changed since ${run.since}:\n${run.changes.map((line) => `    - ${line}`).join("\n")}\n`
            : "",
      },
      "schedule.run",
    ).trimEnd(),
  );
  return [SCHEDULE_RUN_HEADER, ...items, SCHEDULE_RUN_FOOTER].join("\n");
}

/** The notice for schedules the person changed, oldest first. */
export function renderScheduleChanged(notices: readonly ScheduleNotice[]): string {
  const items = notices.map((notice) =>
    fill(
      SCHEDULE_CHANGED_ITEM_TEMPLATE,
      {
        scheduleId: notice.scheduleId,
        name: notice.name,
        change: notice.change,
        at: notice.at,
      },
      "schedule.changed",
    ),
  );
  return [SCHEDULE_CHANGED_HEADER, ...items, SCHEDULE_CHANGED_FOOTER].join("\n");
}
