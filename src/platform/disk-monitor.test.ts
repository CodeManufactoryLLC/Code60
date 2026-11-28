import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeDiskUsedPercent, readDiskUsedPercent } from "./disk-monitor.js";

describe("disk-monitor", () => {
  it("computes bounded disk used percentage from block counts", () => {
    expect(computeDiskUsedPercent(1000, 250)).toBe(75);
    expect(computeDiskUsedPercent(1000, 1000)).toBe(0);
    expect(computeDiskUsedPercent(1000, 0)).toBe(100);
    expect(computeDiskUsedPercent(3000, 2000)).toBe(33.3);
    expect(computeDiskUsedPercent(1000n, 400n)).toBe(60);
    expect(computeDiskUsedPercent(1000, 1500)).toBe(0);
    expect(computeDiskUsedPercent(1000, -50)).toBe(100);
  });

  it("returns null when total blocks are invalid or non-positive", () => {
    expect(computeDiskUsedPercent(0, 0)).toBeNull();
    expect(computeDiskUsedPercent(-10, 0)).toBeNull();
    expect(computeDiskUsedPercent(Number.NaN, 10)).toBeNull();
  });

  it("reads disk usage for existing paths and falls back to existing ancestors", () => {
    const pct = readDiskUsedPercent(join(tmpdir(), "code60-nonexistent-subdir", "nested"));
    expect(pct).not.toBeNull();
    expect(pct ?? -1).toBeGreaterThanOrEqual(0);
    expect(pct ?? 101).toBeLessThanOrEqual(100);
  });
});
