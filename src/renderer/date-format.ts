/**
 * Canonical date and time formatting (UX-3.2.3, UX-3.2.4):
 * - Default: "November 5th, 2026, 8:00 AM" in the user's detected timezone
 * - With timezone: "November 5th, 2026, 8:00 AM MST" when requested or when an
 *   explicit timeZone differs from the user's local timezone.
 */

export function ordinalDay(day: number): string {
  const mod100 = day % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${day}th`;
  switch (day % 10) {
    case 1:
      return `${day}st`;
    case 2:
      return `${day}nd`;
    case 3:
      return `${day}rd`;
    default:
      return `${day}th`;
  }
}

export interface FormatDateTimeOptions {
  /** Append a short timezone abbreviation (e.g. "MST"). */
  showTimeZone?: boolean;
  /** Render in a specific IANA timezone instead of the user's detected timezone. */
  timeZone?: string;
  /** Fallback text when value is null, undefined, or empty string. */
  empty?: string;
  /** Fallback text when value cannot be parsed as a valid date. */
  invalid?: string;
}

function localTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

export function formatDateTime(
  value: string | number | Date | null | undefined,
  options: FormatDateTimeOptions = {},
): string {
  const { showTimeZone = false, timeZone, empty = "—", invalid = "Unavailable" } = options;
  if (value === null || value === undefined || value === "") return empty;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return invalid;

  const detectedTz = localTimeZone();
  const includeTz = showTimeZone || Boolean(timeZone && timeZone !== detectedTz);

  const formatter = new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    ...(timeZone ? { timeZone } : {}),
    ...(includeTz ? { timeZoneName: "short" } : {}),
  });

  const parts = formatter.formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? "";

  const month = part("month");
  const dayNumber = Number.parseInt(part("day"), 10);
  const day = Number.isNaN(dayNumber) ? part("day") : ordinalDay(dayNumber);
  const year = part("year");
  const hour = part("hour");
  const minute = part("minute");
  const dayPeriod = part("dayPeriod");
  const tz = includeTz ? part("timeZoneName") : "";

  const base = `${month} ${day}, ${year}, ${hour}:${minute} ${dayPeriod}`;
  return tz ? `${base} ${tz}` : base;
}
