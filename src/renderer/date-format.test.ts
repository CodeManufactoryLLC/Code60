import { describe, expect, it } from "vitest";
import { formatDateTime, ordinalDay } from "./date-format.js";

describe("ordinalDay", () => {
  it("formats standard, teen, and twenty/thirty ordinals correctly", () => {
    expect(ordinalDay(1)).toBe("1st");
    expect(ordinalDay(2)).toBe("2nd");
    expect(ordinalDay(3)).toBe("3rd");
    expect(ordinalDay(4)).toBe("4th");
    expect(ordinalDay(5)).toBe("5th");
    expect(ordinalDay(11)).toBe("11th");
    expect(ordinalDay(12)).toBe("12th");
    expect(ordinalDay(13)).toBe("13th");
    expect(ordinalDay(21)).toBe("21st");
    expect(ordinalDay(22)).toBe("22nd");
    expect(ordinalDay(23)).toBe("23rd");
    expect(ordinalDay(31)).toBe("31st");
  });
});

describe("formatDateTime (UX-3.2.3)", () => {
  it("formats dates as 'November 5th, 2026, 8:00 AM' with timezone when requested or non-local", () => {
    // 2026-11-05T15:00:00Z is 8:00 AM MST (America/Denver is UTC-7 in November)
    expect(
      formatDateTime("2026-11-05T15:00:00.000Z", {
        timeZone: "America/Denver",
        showTimeZone: true,
      }),
    ).toBe("November 5th, 2026, 8:00 AM MST");

    expect(
      formatDateTime("2026-01-01T00:05:00.000Z", {
        timeZone: "UTC",
        showTimeZone: true,
      }),
    ).toBe("January 1st, 2026, 12:05 AM UTC");
  });

  it("omits timezone by default when rendering in the user's detected timezone", () => {
    const formatted = formatDateTime("2026-11-05T15:00:00.000Z");
    expect(formatted).toMatch(/^[A-Z][a-z]+ \d{1,2}(st|nd|rd|th), 2026, \d{1,2}:\d{2} (AM|PM)$/);
  });

  it("handles empty and invalid inputs with configurable fallbacks", () => {
    expect(formatDateTime(null)).toBe("—");
    expect(formatDateTime(undefined, { empty: "Never" })).toBe("Never");
    expect(formatDateTime("", { empty: "Not scheduled" })).toBe("Not scheduled");
    expect(formatDateTime("not-a-date")).toBe("Unavailable");
    expect(formatDateTime("not-a-date", { invalid: "Unknown" })).toBe("Unknown");
  });
});
