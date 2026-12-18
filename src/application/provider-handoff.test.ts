import { describe, expect, it } from "vitest";
import { HANDOFF_PROMPT_LIMIT } from "../core/index.js";
import { activeWorkersBlock, formatProviderHandoffSummary } from "./provider-handoff.js";

const worker = { id: "run-7", provider: "claude", label: "backend", status: "running" };

describe("formatProviderHandoffSummary", () => {
  it("joins a summary that fits with the workers handed over", () => {
    expect(formatProviderHandoffSummary("  Summary  ", [worker])).toBe(
      `Summary${activeWorkersBlock([worker])}`,
    );
    expect(formatProviderHandoffSummary("Summary")).toBe("Summary");
    expect(formatProviderHandoffSummary("", [worker])).toBe(
      activeWorkersBlock([worker]).trimStart(),
    );
  });

  it("keeps the newest text and every worker when the summary is too long", () => {
    const base = `OLDEST ${"x".repeat(HANDOFF_PROMPT_LIMIT)} NEWEST`;
    const summary = formatProviderHandoffSummary(base, [worker]);
    expect(summary.length).toBeLessThanOrEqual(HANDOFF_PROMPT_LIMIT);
    expect(summary.startsWith("[Earlier conversation omitted")).toBe(true);
    expect(summary).toContain(" NEWEST");
    expect(summary).not.toContain("OLDEST");
    expect(summary.endsWith(activeWorkersBlock([worker]))).toBe(true);
  });

  it("never splits a character made of two UTF-16 units", () => {
    const summary = formatProviderHandoffSummary("😀".repeat(400), [], 300);
    expect(summary.length).toBeLessThanOrEqual(300);
    expect(summary).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
    );
  });
});
