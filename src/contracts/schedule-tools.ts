import { z } from "zod";

// Keep code generation disabled when this module is imported directly.
z.config({ jitless: true });

import { SCHEDULE_LIMITS, type ScheduleDraft, scheduleIdSchema } from "./schedules.js";

/**
 * The tools a conversation uses for anything timed or recurring: a reminder, a recurring duty
 * whose every run has its own done-when, or a goal it sees through. Relay, Custom Assistants and
 * project chats get them; workers, workflows and background jobs never do. Only Relay and Custom
 * Assistants may set a goal, and only Relay may watch a project's Factory (`SEC-1.3.11`).
 */
export const SCHEDULE_TOOLS = [
  "code60_set_schedule",
  "code60_list_schedules",
  "code60_report_run",
  "code60_end_schedule",
] as const;
export type ScheduleTool = (typeof SCHEDULE_TOOLS)[number];

export const isScheduleTool = (name: string): name is ScheduleTool =>
  (SCHEDULE_TOOLS as readonly string[]).includes(name);

const timeZone = z.string().min(1).max(64);
const localTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM");

const setScheduleArgs = z
  .strictObject({
    name: z.string().trim().min(1).max(SCHEDULE_LIMITS.name),
    brief: z.string().trim().min(1).max(SCHEDULE_LIMITS.brief),
    inSeconds: z
      .number()
      .int()
      .min(SCHEDULE_LIMITS.minDelaySeconds)
      .max(SCHEDULE_LIMITS.maxDelaySeconds)
      .optional(),
    at: z.iso.datetime({ offset: true }).optional(),
    everyMinutes: z
      .number()
      .int()
      .min(SCHEDULE_LIMITS.minEveryMinutes)
      .max(SCHEDULE_LIMITS.maxEveryMinutes)
      .optional(),
    firstInSeconds: z
      .number()
      .int()
      .min(SCHEDULE_LIMITS.minDelaySeconds)
      .max(SCHEDULE_LIMITS.maxDelaySeconds)
      .optional(),
    dailyAt: localTime.optional(),
    weeklyOn: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
    weeklyAt: localTime.optional(),
    timeZone: timeZone.optional(),
    times: z.number().int().min(1).max(SCHEDULE_LIMITS.maxRuns).optional(),
    eachRunDoneWhen: z.string().trim().min(1).max(SCHEDULE_LIMITS.doneWhen).optional(),
    goal: z
      .strictObject({
        statement: z.string().trim().min(1).max(SCHEDULE_LIMITS.statement),
        doneWhen: z.string().trim().min(1).max(SCHEDULE_LIMITS.doneWhen),
      })
      .optional(),
    onlyIfChanged: z.boolean().optional(),
    projects: z.array(z.string().min(1).max(4096)).max(SCHEDULE_LIMITS.projects).optional(),
  })
  .superRefine((args, context) => {
    const issue = (message: string) => context.addIssue({ code: "custom", message });
    const kinds = [
      args.inSeconds !== undefined,
      args.at !== undefined,
      args.everyMinutes !== undefined,
      args.dailyAt !== undefined,
      args.weeklyOn !== undefined,
    ].filter(Boolean).length;
    if (kinds !== 1) issue("Give exactly one of inSeconds, at, everyMinutes, dailyAt or weeklyOn");
    if (args.firstInSeconds !== undefined && args.everyMinutes === undefined)
      issue("firstInSeconds goes with everyMinutes");
    if ((args.weeklyOn === undefined) !== (args.weeklyAt === undefined))
      issue("weeklyOn and weeklyAt go together");
    if ((args.dailyAt !== undefined || args.weeklyOn !== undefined) && !args.timeZone)
      issue("dailyAt and weeklyOn need a timeZone");
  });

const scheduleToolSchemas = {
  code60_set_schedule: setScheduleArgs,
  code60_list_schedules: z.strictObject({}),
  code60_report_run: z.strictObject({
    scheduleId: scheduleIdSchema,
    outcome: z.enum(["done", "not_done"]),
    note: z.string().trim().min(1).max(SCHEDULE_LIMITS.note),
  }),
  code60_end_schedule: z.strictObject({
    scheduleId: scheduleIdSchema,
    reason: z.string().trim().min(1).max(SCHEDULE_LIMITS.reason),
    outcome: z.enum(["achieved", "abandoned"]).optional(),
  }),
};

export type ScheduleToolArgs<T extends ScheduleTool> = z.infer<(typeof scheduleToolSchemas)[T]>;

/** Checks a schedule tool's arguments; a failure names the first problem in one line. */
export function parseScheduleTool<T extends ScheduleTool>(
  name: T,
  value: unknown,
): ScheduleToolArgs<T> {
  const result = scheduleToolSchemas[name].safeParse(value ?? {});
  if (result.success) return result.data as ScheduleToolArgs<T>;
  const issue = result.error.issues[0];
  const field = issue?.path.length ? `${issue.path.join(".")}: ` : "";
  throw new Error(`${field}${issue?.message ?? "Invalid arguments"}`);
}

/** The draft the scheduler saves for `code60_set_schedule`; `now` anchors a repeating schedule. */
export function scheduleDraftFromTool(
  args: ScheduleToolArgs<"code60_set_schedule">,
  now: Date,
): ScheduleDraft {
  const when: ScheduleDraft["when"] =
    args.inSeconds !== undefined
      ? { type: "once", at: new Date(now.getTime() + args.inSeconds * 1000).toISOString() }
      : args.at !== undefined
        ? { type: "once", at: new Date(Date.parse(args.at)).toISOString() }
        : args.everyMinutes !== undefined
          ? {
              type: "interval",
              everyMinutes: args.everyMinutes,
              anchor: new Date(
                now.getTime() + (args.firstInSeconds ?? args.everyMinutes * 60) * 1000,
              ).toISOString(),
            }
          : args.dailyAt !== undefined
            ? { type: "daily", time: args.dailyAt, timeZone: args.timeZone ?? "" }
            : {
                type: "weekly",
                days: [...new Set(args.weeklyOn ?? [])],
                time: args.weeklyAt ?? "",
                timeZone: args.timeZone ?? "",
              };
  return {
    name: args.name,
    brief: args.brief,
    when,
    ...(args.times === undefined ? {} : { times: args.times }),
    ...(args.eachRunDoneWhen ? { eachRunDoneWhen: args.eachRunDoneWhen } : {}),
    ...(args.goal ? { goal: args.goal } : {}),
    ...(args.onlyIfChanged ? { onlyIfChanged: true } : {}),
    ...(args.projects?.length ? { projects: args.projects } : {}),
  };
}

const WHEN =
  "Give exactly one of: inSeconds or at for a single run; everyMinutes for a repeating one (add firstInSeconds to choose when the first run comes, else it is one interval from now); dailyAt, or weeklyOn with weeklyAt, each with a timeZone, for a time of day.";
const DELIVERY =
  "When a run comes due Code60 sends this conversation one message with the schedule's name and brief at its next free turn, after the user's queued messages and worker updates. A run that comes due again before the last one was sent is merged into it, never queued. While the user has stopped this conversation, runs wait until the user writes.";
const LIFETIME = `A conversation can own at most ${SCHEDULE_LIMITS.perOwner} schedules, at most ${SCHEDULE_LIMITS.goalsPerOwner} of them with a goal. Schedules are saved: they resume after Code60 restarts, and runs missed while Code60 was stopped are not caught up. The user sees every schedule and can pause or end it.`;

export const MCP_SCHEDULE_TOOL_DEFINITIONS = [
  {
    name: "code60_set_schedule" as const,
    title: "Set a schedule",
    description: `Schedule work for this conversation to come back to without the user prompting it. Pick the kind the user's request needs: a single reminder or check (inSeconds or at), such as looking at a build or deploy later; a recurring duty (everyMinutes, dailyAt or weeklyOn), such as triaging new issues every morning, with eachRunDoneWhen saying what makes one run done; or a goal to see through over days or weeks (goal, with onlyIfChanged and, for Relay, the projects whose Factory it waits on, so Relay's quiet runs cost nothing), set only when the user asks you to own or see something through. When the work has an end the user wants to reach or hear about, such as a pull request merging, set a goal whose doneWhen is that end, not a recurring duty that names the end only in its brief: a duty never ends itself. ${WHEN} ${DELIVERY} ${LIFETIME}`,
    properties: {
      name: {
        type: "string",
        minLength: 1,
        maxLength: SCHEDULE_LIMITS.name,
        description: "A short name the user sees in lists, such as Morning issue triage.",
      },
      brief: {
        type: "string",
        minLength: 1,
        maxLength: SCHEDULE_LIMITS.brief,
        description:
          "What to do on each run, written to your future self: what to check or do, how, and what to do with the result. It is sent back to you word for word.",
      },
      inSeconds: {
        type: "integer",
        minimum: SCHEDULE_LIMITS.minDelaySeconds,
        maximum: SCHEDULE_LIMITS.maxDelaySeconds,
        description: "Run once, this many seconds from now (10 seconds to 7 days).",
      },
      at: {
        type: "string",
        format: "date-time",
        description:
          "Run once at this ISO 8601 date-time with a UTC offset, such as 2026-12-12T15:30:00Z: 10 seconds to 7 days from now.",
      },
      everyMinutes: {
        type: "integer",
        minimum: SCHEDULE_LIMITS.minEveryMinutes,
        maximum: SCHEDULE_LIMITS.maxEveryMinutes,
        description:
          "Repeat every this many minutes, 1 to 10080 (7 days); at least 15 with a goal. Pick the slowest pace that still catches what you watch in time.",
      },
      firstInSeconds: {
        type: "integer",
        minimum: SCHEDULE_LIMITS.minDelaySeconds,
        maximum: SCHEDULE_LIMITS.maxDelaySeconds,
        description: "With everyMinutes: seconds from now until the first run.",
      },
      dailyAt: {
        type: "string",
        description: "Run every day at this 24-hour local time, HH:MM, in timeZone.",
      },
      weeklyOn: {
        type: "array",
        items: { type: "integer", minimum: 0, maximum: 6 },
        description: "Run on these days of the week, 0 for Sunday to 6 for Saturday, at weeklyAt.",
      },
      weeklyAt: {
        type: "string",
        description: "With weeklyOn: the 24-hour local time, HH:MM, in timeZone.",
      },
      timeZone: {
        type: "string",
        description: "With dailyAt or weeklyOn: an IANA time zone, such as Europe/London.",
      },
      times: {
        type: "integer",
        minimum: 1,
        maximum: SCHEDULE_LIMITS.maxRuns,
        description:
          "For a repeating schedule: the total number of runs. Omit to run until it is ended.",
      },
      eachRunDoneWhen: {
        type: "string",
        minLength: 1,
        maxLength: SCHEDULE_LIMITS.doneWhen,
        description:
          "For a repeating schedule: what must be true for one run to count as done, as something you can check. Each run, check it and record the result with code60_report_run.",
      },
      goal: {
        type: "object",
        description:
          "Something to see through, which ends the schedule once achieved. Relay and Custom Assistants only.",
        properties: {
          statement: {
            type: "string",
            minLength: 1,
            maxLength: SCHEDULE_LIMITS.statement,
            description: "The goal: what you are responsible for and for whom.",
          },
          doneWhen: {
            type: "string",
            minLength: 1,
            maxLength: SCHEDULE_LIMITS.doneWhen,
            description:
              "What must be true for the goal to be achieved, as something you can check, such as which pull requests are merged.",
          },
        },
        required: ["statement", "doneWhen"],
        additionalProperties: false,
      },
      onlyIfChanged: {
        type: "boolean",
        description:
          "Before each run Code60 looks, in code, at what changed since the last one: worker turns of this conversation that ended, and the Factory of each folder in projects. When nothing changed Relay's run is skipped without waking you, however long that lasts; any other conversation's run is skipped only while one of its workers is in a turn, and is sent otherwise.",
      },
      projects: {
        type: "array",
        maxItems: SCHEDULE_LIMITS.projects,
        items: { type: "string" },
        description:
          "With onlyIfChanged: absolute project folders whose Factory the runs watch (a spec moving to another stage, joining or leaving the line, opening a pull request, or a build waiting on a question). Relay only.",
      },
    },
    required: ["name", "brief"],
    readOnly: false,
  },
  {
    name: "code60_list_schedules" as const,
    title: "List schedules",
    description:
      "List the schedules this conversation owns, with each one's ID, name, brief, how it runs, next run, whether a run waits, the last run and its reported outcome, goal, and how many quiet runs were skipped in a row.",
    properties: {},
    required: [] as string[],
    readOnly: true,
  },
  {
    name: "code60_report_run" as const,
    title: "Report a run",
    description:
      "Record whether the latest delivered run of one of this conversation's schedules was done, against its eachRunDoneWhen, which you have checked yourself, with a short note on what you found. The user sees it in the conversation's schedule list.",
    properties: {
      scheduleId: {
        type: "string",
        pattern: "^sched-[0-9a-f]{8}$",
        description: "The schedule's ID, such as sched-1a2b3c4d.",
      },
      outcome: { type: "string", enum: ["done", "not_done"] },
      note: {
        type: "string",
        minLength: 1,
        maxLength: SCHEDULE_LIMITS.note,
        description: "What you checked and found, in one or two sentences.",
      },
    },
    required: ["scheduleId", "outcome", "note"],
    readOnly: false,
  },
  {
    name: "code60_end_schedule" as const,
    title: "End a schedule",
    description:
      "End one of this conversation's schedules, so it runs no more. For a schedule with a goal, give outcome: achieved when its done-when holds, which you have checked; abandoned when it can no longer or should no longer be reached. Say why in reason, and tell the user you ended it. End a schedule as soon as what it watches is settled.",
    properties: {
      scheduleId: {
        type: "string",
        pattern: "^sched-[0-9a-f]{8}$",
        description: "The schedule's ID, such as sched-1a2b3c4d.",
      },
      reason: {
        type: "string",
        minLength: 1,
        maxLength: SCHEDULE_LIMITS.reason,
        description: "Why it ends: the evidence a goal is achieved, or why it is no longer needed.",
      },
      outcome: { type: "string", enum: ["achieved", "abandoned"] },
    },
    required: ["scheduleId", "reason"],
    readOnly: false,
  },
].map((tool) => ({
  kind: "schedule" as const,
  name: tool.name,
  title: tool.title,
  description: tool.description,
  inputSchema: {
    type: "object" as const,
    properties: tool.properties as Record<string, Record<string, unknown>>,
    required: tool.required,
    additionalProperties: false as const,
  },
  readOnly: tool.readOnly,
  destructive: false,
}));
