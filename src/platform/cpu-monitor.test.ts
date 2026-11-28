import { describe, expect, it } from "vitest";
import { computeCpuUtilizationPercent, readHostCpuTicks } from "./cpu-monitor.js";

describe("cpu-monitor", () => {
  it("computes bounded host CPU utilization percentage from cumulative tick deltas", () => {
    expect(
      computeCpuUtilizationPercent({ idle: 1000, total: 2000 }, { idle: 1250, total: 3000 }),
    ).toBe(75);
    expect(computeCpuUtilizationPercent({ idle: 100, total: 100 }, { idle: 400, total: 400 })).toBe(
      0,
    );
    expect(
      computeCpuUtilizationPercent({ idle: 500, total: 1000 }, { idle: 500, total: 2000 }),
    ).toBe(100);
    expect(
      computeCpuUtilizationPercent({ idle: 1000, total: 2000 }, { idle: 1666, total: 3000 }),
    ).toBe(33.4);
  });

  it("returns null when cumulative total ticks do not advance", () => {
    expect(
      computeCpuUtilizationPercent({ idle: 1000, total: 2000 }, { idle: 1000, total: 2000 }),
    ).toBeNull();
    expect(
      computeCpuUtilizationPercent({ idle: 1000, total: 2000 }, { idle: 900, total: 1900 }),
    ).toBeNull();
  });

  it("reads positive finite tick totals from the local host", () => {
    const ticks = readHostCpuTicks();
    expect(Number.isFinite(ticks.total)).toBe(true);
    expect(Number.isFinite(ticks.idle)).toBe(true);
    expect(ticks.total).toBeGreaterThan(0);
    expect(ticks.idle).toBeGreaterThanOrEqual(0);
    expect(ticks.idle).toBeLessThanOrEqual(ticks.total);
  });
});
