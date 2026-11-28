import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { formatLastChecked, RefreshAction } from "./refresh-action.js";

describe("formatLastChecked (UX-3.2.5)", () => {
  const now = new Date(2026, 10, 28, 20, 0, 0).getTime();

  it("formats missing, recent, same-day, yesterday, and older timestamps concisely", () => {
    expect(formatLastChecked(null, now)).toBe("Never");
    expect(formatLastChecked(undefined, now)).toBe("Never");
    expect(formatLastChecked(now - 2_000, now)).toBe("Just now");
    expect(formatLastChecked(now - 10_000, now)).toBe("10s ago");
    expect(formatLastChecked(now - 12 * 60_000, now)).toBe("12m ago");
    expect(formatLastChecked(new Date(2026, 10, 28, 8, 0, 0).getTime(), now)).toMatch(/8:00\s*AM/);
    expect(formatLastChecked(new Date(2026, 10, 27, 15, 30, 0).getTime(), now)).toBe("Yesterday");
    expect(formatLastChecked(new Date(2026, 10, 5, 8, 0, 0).getTime(), now)).toContain("Nov");
  });
});

describe("RefreshAction (UX-3.2.5)", () => {
  it("renders a Last checked indicator beside the Refresh button", () => {
    const html = renderToStaticMarkup(<RefreshAction lastCheckedAt={null} onRefresh={vi.fn()} />);
    expect(html).toContain("Last checked: Never");
    expect(html).toContain('aria-label="Refresh"');
  });

  it("renders a labeled button when showLabel is true", () => {
    const html = renderToStaticMarkup(
      <RefreshAction lastCheckedAt={null} label="Recheck passive" showLabel onRefresh={vi.fn()} />,
    );
    expect(html).toContain("Last checked: Never");
    expect(html).toContain("Recheck passive");
  });
});
