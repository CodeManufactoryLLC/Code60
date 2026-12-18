import { z } from "zod";

// Keep code generation disabled when this module is imported directly.
z.config({ jitless: true });

/** When scheduled work recurs: shared by background jobs and conversation schedules. */
const AUTOMATION_MIN_INTERVAL_MINUTES = 1;
const AUTOMATION_MAX_INTERVAL_MINUTES = 7 * 24 * 60;

function validTimeZone(value: string): boolean {
  if (value.length === 0 || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const timeZoneSchema = z
  .string({ error: "Invalid time zone" })
  .refine(validTimeZone, "Invalid time zone");
const localTimeSchema = z
  .string({ error: "Invalid time" })
  .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, "Time must use 24-hour HH:MM");
/** Sunday is 0, matching `Date.getUTCDay`. */
const weekdaySchema = z.number().int().min(0).max(6);
export const isoInstant = z.iso.datetime();

export const automationScheduleSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("interval"),
    everyMinutes: z
      .number()
      .int()
      .min(AUTOMATION_MIN_INTERVAL_MINUTES, "Intervals must be at least one minute")
      .max(AUTOMATION_MAX_INTERVAL_MINUTES, "Intervals must be at most seven days"),
    /** Occurrences fall at anchor + k × interval, so runs never drift by their duration. */
    anchor: isoInstant,
  }),
  z.strictObject({
    type: z.literal("daily"),
    time: localTimeSchema,
    timeZone: timeZoneSchema,
  }),
  z.strictObject({
    type: z.literal("weekly"),
    days: z
      .array(weekdaySchema)
      .min(1, "Choose at least one day")
      .max(7)
      .refine((days) => new Set(days).size === days.length, "Days must be unique"),
    time: localTimeSchema,
    timeZone: timeZoneSchema,
  }),
]);
export type AutomationSchedule = z.infer<typeof automationScheduleSchema>;
