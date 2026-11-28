import { formatDateTime } from "./date-format.js";

export const automationWeekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function automationDate(value: string | null): string {
  return formatDateTime(value, {
    showTimeZone: true,
    empty: "Not scheduled",
    invalid: "Unavailable",
  });
}
