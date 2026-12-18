import { z } from "zod";

// Keep code generation disabled when this module is imported directly.
z.config({ jitless: true });

import { automationScheduleSchema, isoInstant } from "./schedule-times.js";
import { isAbsoluteLocalPath } from "./values.js";

const MINUTE_SECONDS = 60;
const DAY_SECONDS = 24 * 60 * MINUTE_SECONDS;

/**
 * Schedules a conversation owns, kept in the backend scheduler's store beside background jobs: one
 * system for every timed or recurring piece of work. A due run is saved as pending and the owner
 * conversation sends it at its next free turn; the scheduler itself never runs a conversation's
 * turn.
 */
export const SCHEDULE_LIMITS = {
  /** Schedules one conversation may own at a time. */
  perOwner: 10,
  /** Of those, schedules with a goal. */
  goalsPerOwner: 3,
  /** Conversation schedules in the whole store. */
  total: 1_000,
  name: 80,
  brief: 2_000,
  doneWhen: 600,
  statement: 600,
  note: 400,
  reason: 600,
  /** Project folders whose Factory one schedule watches. */
  projects: 5,
  minDelaySeconds: 10,
  maxDelaySeconds: 7 * DAY_SECONDS,
  minEveryMinutes: 1,
  maxEveryMinutes: 7 * 24 * 60,
  /** A goal is checked at most every 15 minutes. */
  minGoalEveryMinutes: 15,
  maxRuns: 1_000,
  /** Change lines one pending run keeps. */
  changes: 20,
  /** Pending runs sent in one message. */
  perDelivery: 16,
} as const;

/** A schedule's ID, as `code60_set_schedule` returns it. */
export const SCHEDULE_ID_PATTERN = /^sched-[0-9a-f]{8}$/;
export const scheduleIdSchema = z.string().regex(SCHEDULE_ID_PATTERN, "Invalid schedule ID");

/** The conversation a schedule belongs to. Project chats are named by their chat folder's id. */
export const scheduleOwnerSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("relay") }),
  z.strictObject({ kind: z.literal("assistant"), id: z.string().regex(/^[A-Za-z0-9-]{1,64}$/) }),
  z.strictObject({ kind: z.literal("chat"), id: z.string().regex(/^[A-Za-z0-9-]{1,64}$/) }),
]);
export type ScheduleOwner = z.infer<typeof scheduleOwnerSchema>;

export const sameOwner = (a: ScheduleOwner, b: ScheduleOwner): boolean =>
  a.kind === b.kind && (a.kind === "relay" || a.id === (b as { id: string }).id);

/** What a schedule remembers of one spec on a Factory line, to tell what changed. */
const specLineSchema = z.strictObject({
  title: z.string().max(200),
  stage: z.string().max(100),
  waiting: z.literal(true).optional(),
  pull: z.number().int().positive().optional(),
});
/** One project's Factory line by spec id, or null when Code60 could not read it. */
export const watchedLineSchema = z.record(z.string().max(100), specLineSchema).nullable();
export type WatchedLine = z.infer<typeof watchedLineSchema>;

const projectFolder = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (path) => !path.includes("\0") && isAbsoluteLocalPath(path),
    "projects must be absolute project folders",
  );

/** When a conversation schedule runs: once, or on a recurring schedule as jobs do. */
export const scheduleWhenSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("once"), at: isoInstant }),
  ...automationScheduleSchema.options,
]);
export type ScheduleWhen = z.infer<typeof scheduleWhenSchema>;

const goalSchema = z.strictObject({
  statement: z.string().min(1).max(SCHEDULE_LIMITS.statement),
  doneWhen: z.string().min(1).max(SCHEDULE_LIMITS.doneWhen),
});

/** A run that came due and waits for the owner conversation's next free turn. */
const pendingRunSchema = z.strictObject({
  /** When the run first came due. */
  dueAt: isoInstant,
  /** The last delivered run, or when the schedule was set. */
  since: isoInstant,
  /** Later runs merged into this one while it waited. */
  merged: z.number().int().min(0),
  /** What changed, for schedules that run only if something changed. */
  changes: z.array(z.string().max(500)).max(SCHEDULE_LIMITS.changes),
});
export type PendingRun = z.infer<typeof pendingRunSchema>;

export const conversationScheduleSchema = z.strictObject({
  id: scheduleIdSchema,
  owner: scheduleOwnerSchema,
  name: z.string().min(1).max(SCHEDULE_LIMITS.name),
  brief: z.string().min(1).max(SCHEDULE_LIMITS.brief),
  eachRunDoneWhen: z.string().min(1).max(SCHEDULE_LIMITS.doneWhen).optional(),
  goal: goalSchema.optional(),
  when: scheduleWhenSchema,
  /** Runs left, counting the next one; absent when it runs until it is ended. */
  runsLeft: z.number().int().min(0).max(SCHEDULE_LIMITS.maxRuns).optional(),
  /** Present when the schedule runs only if something changed: worker turns and these Factories. */
  watch: z
    .strictObject({ projects: z.array(projectFolder).max(SCHEDULE_LIMITS.projects) })
    .optional(),
  setAt: isoInstant,
  setBy: z.enum(["agent", "person"]),
  /** The request that set it, so Undo of that request ends it. */
  setByTask: z.string().min(1).max(100).optional(),
  /** False while the person has paused it. */
  enabled: z.boolean(),
  nextRunAt: isoInstant.nullable(),
  pending: pendingRunSchema.nullable(),
  lastRun: z
    .strictObject({
      at: isoInstant,
      outcome: z.enum(["done", "not_done"]).optional(),
      note: z.string().max(SCHEDULE_LIMITS.note).optional(),
    })
    .optional(),
  /** Runs skipped in a row because nothing it watches changed. */
  quietSkips: z.number().int().min(0),
  /** Runs missed while the backend was stopped, most recent first. */
  missed: z.strictObject({ at: isoInstant, count: z.number().int().positive() }).optional(),
  /** Worker turns that ended in the owner conversation since the last delivered run. */
  workerTurns: z.number().int().min(0),
  /** The Factory lines as they were at the last delivered run, or when it was set. */
  baseline: z.record(z.string().max(4096), watchedLineSchema),
});
export type ConversationSchedule = z.infer<typeof conversationScheduleSchema>;

/** A change the person made to a conversation's schedule, told to it before its next message. */
export const scheduleNoticeSchema = z.strictObject({
  owner: scheduleOwnerSchema,
  scheduleId: scheduleIdSchema,
  name: z.string().max(SCHEDULE_LIMITS.name),
  change: z.enum(["ended", "paused", "resumed"]),
  at: isoInstant,
});
export type ScheduleNotice = z.infer<typeof scheduleNoticeSchema>;

/** What a person or agent supplies to set a schedule; the scheduler fills in the rest. */
export const scheduleDraftSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(SCHEDULE_LIMITS.name),
    brief: z.string().trim().min(1).max(SCHEDULE_LIMITS.brief),
    eachRunDoneWhen: z.string().trim().min(1).max(SCHEDULE_LIMITS.doneWhen).optional(),
    goal: goalSchema.optional(),
    when: scheduleWhenSchema,
    times: z.number().int().min(1).max(SCHEDULE_LIMITS.maxRuns).optional(),
    onlyIfChanged: z.boolean().optional(),
    projects: z.array(projectFolder).max(SCHEDULE_LIMITS.projects).optional(),
  })
  .superRefine((draft, context) => {
    const issue = (message: string) => context.addIssue({ code: "custom", message });
    if (draft.when.type === "once") {
      if (draft.times !== undefined) issue("A one-time schedule runs once; leave times out");
      if (draft.goal) issue("A goal needs a repeating schedule");
      if (draft.eachRunDoneWhen)
        issue("A one-time schedule has one run; put what done means in the brief");
    }
    if (
      draft.goal &&
      draft.when.type === "interval" &&
      draft.when.everyMinutes < SCHEDULE_LIMITS.minGoalEveryMinutes
    )
      issue("A goal is checked at most every 15 minutes");
    if (draft.projects?.length && !draft.onlyIfChanged)
      issue("projects are watched only when onlyIfChanged is true");
    if (draft.projects && new Set(draft.projects).size !== draft.projects.length)
      issue("projects must be unique");
  });
export type ScheduleDraft = z.input<typeof scheduleDraftSchema>;

/** One schedule as tools, the chat and the Schedules page report it. */
export interface ScheduleSummary {
  scheduleId: string;
  owner: ScheduleOwner;
  name: string;
  brief: string;
  eachRunDoneWhen?: string;
  goal?: { statement: string; doneWhen: string };
  /** How it runs, in words. */
  when: string;
  /** ISO 8601 UTC, or absent when it runs no more. */
  nextRunAt?: string;
  paused: boolean;
  onlyIfChanged: boolean;
  projects: string[];
  runsLeft?: number;
  setAt: string;
  setBy: "agent" | "person";
  pending?: { dueAt: string; merged: number };
  lastRun?: { at: string; outcome?: "done" | "not_done" | undefined; note?: string | undefined };
  quietSkips: number;
  missed?: { at: string; count: number };
}

/** An interval in words, such as "5 minutes" or "1 day". */
export function scheduleInterval(minutes: number): string {
  const units: [number, string][] = [
    [24 * 60, "day"],
    [60, "hour"],
    [1, "minute"],
  ];
  for (const [size, unit] of units)
    if (minutes % size === 0) {
      const count = minutes / size;
      return `${count} ${unit}${count === 1 ? "" : "s"}`;
    }
  return `${minutes} minutes`;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** How a schedule runs, in the words the tools, messages and pages use. */
export function scheduleWhenText(when: ScheduleWhen, runsLeft?: number): string {
  const base =
    when.type === "once"
      ? `once, at ${when.at}`
      : when.type === "interval"
        ? `every ${scheduleInterval(when.everyMinutes)}`
        : when.type === "daily"
          ? `daily at ${when.time} ${when.timeZone}`
          : `weekly on ${when.days.map((day) => WEEKDAYS[day]).join(", ")} at ${when.time} ${when.timeZone}`;
  if (when.type === "once" || runsLeft === undefined) return base;
  return `${base}; ${runsLeft} more run${runsLeft === 1 ? "" : "s"}`;
}

export function summarizeSchedule(schedule: ConversationSchedule): ScheduleSummary {
  return {
    scheduleId: schedule.id,
    owner: schedule.owner,
    name: schedule.name,
    brief: schedule.brief,
    ...(schedule.eachRunDoneWhen ? { eachRunDoneWhen: schedule.eachRunDoneWhen } : {}),
    ...(schedule.goal ? { goal: { ...schedule.goal } } : {}),
    when: scheduleWhenText(schedule.when, schedule.runsLeft),
    ...(schedule.nextRunAt ? { nextRunAt: schedule.nextRunAt } : {}),
    paused: !schedule.enabled,
    onlyIfChanged: !!schedule.watch,
    projects: [...(schedule.watch?.projects ?? [])],
    ...(schedule.runsLeft === undefined ? {} : { runsLeft: schedule.runsLeft }),
    setAt: schedule.setAt,
    setBy: schedule.setBy,
    ...(schedule.pending
      ? { pending: { dueAt: schedule.pending.dueAt, merged: schedule.pending.merged } }
      : {}),
    ...(schedule.lastRun ? { lastRun: { ...schedule.lastRun } } : {}),
    quietSkips: schedule.quietSkips,
    ...(schedule.missed ? { missed: { ...schedule.missed } } : {}),
  };
}

/** A pending run as the owner conversation delivers it. */
export interface ScheduleRun {
  scheduleId: string;
  name: string;
  when: string;
  brief: string;
  eachRunDoneWhen?: string;
  goal?: { statement: string; doneWhen: string; setAt: string };
  dueAt: string;
  since: string;
  merged: number;
  changes: string[];
  onlyIfChanged: boolean;
}

export function scheduleRun(schedule: ConversationSchedule): ScheduleRun | undefined {
  const pending = schedule.pending;
  if (!pending) return undefined;
  return {
    scheduleId: schedule.id,
    name: schedule.name,
    when: scheduleWhenText(schedule.when, schedule.runsLeft),
    brief: schedule.brief,
    ...(schedule.eachRunDoneWhen ? { eachRunDoneWhen: schedule.eachRunDoneWhen } : {}),
    ...(schedule.goal ? { goal: { ...schedule.goal, setAt: schedule.setAt } } : {}),
    dueAt: pending.dueAt,
    since: pending.since,
    merged: pending.merged,
    changes: [...pending.changes],
    onlyIfChanged: !!schedule.watch,
  };
}

/** What one owner conversation has waiting: runs to send and the person's changes to tell. */
export interface ScheduleInbox {
  runs: ScheduleRun[];
  notices: ScheduleNotice[];
  /** True while the person has stopped the conversation and not written since. */
  held: boolean;
}
