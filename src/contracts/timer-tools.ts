import { z } from "zod";

// Keep code generation disabled when this module is imported directly.
z.config({ jitless: true });

/**
 * Timers a project chat sets for itself: Code60 wakes the chat with an automatic message when one
 * comes due, once or on a repeating interval, so it can check on something later. Timers belong
 * to the chat that set it, live in the backend's memory, and end when the backend stops. Relay,
 * Custom Assistants and workers get none of these tools.
 */
export const TIMER_TOOLS = [
  "code60_set_timer",
  "code60_list_timers",
  "code60_cancel_timer",
] as const;
export type TimerTool = (typeof TIMER_TOOLS)[number];

export const isTimerTool = (name: string): name is TimerTool =>
  (TIMER_TOOLS as readonly string[]).includes(name);

const WEEK_SECONDS = 7 * 24 * 60 * 60;

export const TIMER_LIMITS = {
  /** Timers one chat may have waiting at a time. */
  timers: 10,
  note: 2_000,
  minDelaySeconds: 10,
  maxDelaySeconds: WEEK_SECONDS,
  minRepeatSeconds: 60,
  maxRepeatSeconds: WEEK_SECONDS,
  maxTimes: 1_000,
} as const;

/** A timer's ID, as `code60_set_timer` returns it. */
export const TIMER_ID_PATTERN = /^timer-[0-9a-f]{8}$/;
const timerId = z.string().regex(TIMER_ID_PATTERN);

const setTimerArgs = z
  .strictObject({
    note: z.string().trim().min(1).max(TIMER_LIMITS.note),
    delaySeconds: z
      .number()
      .int()
      .min(TIMER_LIMITS.minDelaySeconds)
      .max(TIMER_LIMITS.maxDelaySeconds)
      .optional(),
    at: z.iso.datetime({ offset: true }).optional(),
    repeatSeconds: z
      .number()
      .int()
      .min(TIMER_LIMITS.minRepeatSeconds)
      .max(TIMER_LIMITS.maxRepeatSeconds)
      .optional(),
    times: z.number().int().min(1).max(TIMER_LIMITS.maxTimes).optional(),
  })
  .superRefine((args, context) => {
    if (args.delaySeconds !== undefined && args.at !== undefined)
      context.addIssue({ code: "custom", message: "Give delaySeconds or at, not both" });
    if (
      args.delaySeconds === undefined &&
      args.at === undefined &&
      args.repeatSeconds === undefined
    )
      context.addIssue({
        code: "custom",
        message: "Give delaySeconds or at for the first wake-up, or repeatSeconds",
      });
    if (args.times !== undefined && args.repeatSeconds === undefined)
      context.addIssue({ code: "custom", message: "times needs repeatSeconds" });
  });

const timerToolSchemas = {
  code60_set_timer: setTimerArgs,
  code60_list_timers: z.strictObject({}),
  code60_cancel_timer: z.strictObject({ timerId }),
};

export type TimerToolArgs<T extends TimerTool> = z.infer<(typeof timerToolSchemas)[T]>;

/** Checks a timer tool's arguments; a failure names the first problem in one line. */
export function parseTimerTool<T extends TimerTool>(name: T, value: unknown): TimerToolArgs<T> {
  const result = timerToolSchemas[name].safeParse(value ?? {});
  if (result.success) return result.data as TimerToolArgs<T>;
  const issue = result.error.issues[0];
  const field = issue?.path.length ? `${issue.path.join(".")}: ` : "";
  throw new Error(`${field}${issue?.message ?? "Invalid arguments"}`);
}

/** One timer as the tools report it. */
export interface TimerSummary {
  timerId: string;
  note: string;
  /** The next time it comes due (ISO 8601, UTC). */
  nextAt: string;
  /** How it repeats, in words. */
  schedule: string;
  repeatSeconds?: number;
  /** Wake-ups left, counting the next one; absent when it repeats until cancelled. */
  remaining?: number;
  /** Times it has come due so far. */
  fired: number;
}

const WHEN =
  "Code60 sends this chat an automatic message with your note when the timer comes due. If the chat is busy then, the message waits for its next free turn; while the user has stopped the chat, wake-ups wait until the user sends a message, and a repeating timer's missed wake-ups are merged into one, never queued.";
const LIFETIME = `A chat can have at most ${TIMER_LIMITS.timers} timers. Timers live in Code60's memory: they end when Code60 stops, and a chat rewind removes the timers set after the point it rewinds to.`;

export const MCP_TIMER_TOOL_DEFINITIONS = [
  {
    name: "code60_set_timer" as const,
    title: "Set a timer",
    description: `Set a timer that wakes this chat later, once or on a repeating interval, so you can come back to something without the user prompting you: check on a long build or deploy, watch a pull request's checks, or poll for a condition. ${WHEN} Give delaySeconds or at for the first wake-up; add repeatSeconds to repeat, and times to stop after that many wake-ups. A repeating timer without times runs until you cancel it with code60_cancel_timer, so cancel it as soon as what you watch is settled. ${LIFETIME}`,
    properties: {
      note: {
        type: "string",
        minLength: 1,
        maxLength: TIMER_LIMITS.note,
        description:
          "What to do when the timer comes due, written to your future self: what to check, how, and what to do with the result. It is sent back to you word for word.",
      },
      delaySeconds: {
        type: "integer",
        minimum: TIMER_LIMITS.minDelaySeconds,
        maximum: TIMER_LIMITS.maxDelaySeconds,
        description: "Seconds from now until the first wake-up. Not with at.",
      },
      at: {
        type: "string",
        format: "date-time",
        description:
          "The first wake-up as an ISO 8601 date-time with a UTC offset, such as 2026-12-12T15:30:00Z. At least 10 seconds and at most 7 days from now. Not with delaySeconds.",
      },
      repeatSeconds: {
        type: "integer",
        minimum: TIMER_LIMITS.minRepeatSeconds,
        maximum: TIMER_LIMITS.maxRepeatSeconds,
        description:
          "Repeat every this many seconds after the first wake-up. Without delaySeconds or at, the first wake-up is one interval from now.",
      },
      times: {
        type: "integer",
        minimum: 1,
        maximum: TIMER_LIMITS.maxTimes,
        description:
          "With repeatSeconds: the total number of wake-ups, counting the first. Omit to repeat until cancelled.",
      },
    },
    required: ["note"],
    readOnly: false,
  },
  {
    name: "code60_list_timers" as const,
    title: "List timers",
    description:
      "List the timers this chat has waiting, soonest first, with each one's ID, note, next wake-up and how it repeats.",
    properties: {},
    required: [] as string[],
    readOnly: true,
  },
  {
    name: "code60_cancel_timer" as const,
    title: "Cancel a timer",
    description:
      "Cancel one of this chat's timers by ID, as code60_set_timer or code60_list_timers returns it. A wake-up of that timer that has not been delivered yet is dropped too.",
    properties: {
      timerId: {
        type: "string",
        pattern: "^timer-[0-9a-f]{8}$",
        description: "The timer's ID, such as timer-1a2b3c4d.",
      },
    },
    required: ["timerId"],
    readOnly: false,
  },
].map((tool) => ({
  kind: "timer" as const,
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
