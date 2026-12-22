import { describe, expect, it } from "vitest";
import { FACTORY_LIMITS, type FactoryItem } from "../../../bridge/index.js";
import type { LineRow } from "./factory-line.js";
import { progressFull } from "./factory-line-progress.js";
import { deployProgress } from "./factory-line-progress-deploy.js";
import { rowProgress } from "./factory-line-row-progress.js";

const COMMIT = "a".repeat(40);
const MERGED_AT = "2026-12-16T10:00:00.000Z";
const MERGED_MS = Date.parse(MERGED_AT);
const WINDOW_MS = FACTORY_LIMITS.quietMinutes * 60_000;

const base: FactoryItem = {
  taskId: "00000000-0000-4000-8000-000000000001",
  specId: "00000000-0000-4000-8000-000000000002",
};
const merged: FactoryItem = {
  ...base,
  mergeAsked: true,
  mergeCommit: COMMIT,
  startedAt: MERGED_AT,
};
const states = (progress: { segments: { state: string }[] }) =>
  progress.segments.map((segment) => segment.state);

describe("deployProgress", () => {
  it("has one Merged condition before the merge commit is known", () => {
    const progress = deployProgress(base, MERGED_MS);
    expect(progress.segments.map((segment) => segment.name)).toEqual(["Merged"]);
    expect(states(progress)).toEqual(["empty"]);
    expect(progress.caption).toBeUndefined();
    expect(progress.label).toBe("Deploying: 0 of 1 done");
  });

  it("waits for a person to merge while Deploying's gate holds the spec", () => {
    const progress = deployProgress({ ...base, heldFor: "factory-deploying" }, MERGED_MS);
    expect(states(progress)).toEqual(["waiting"]);
  });

  it("shows Merged at work while merging or once the merge is asked", () => {
    for (const item of [
      { ...base, merging: true },
      { ...base, mergeAsked: true },
    ]) {
      const progress = deployProgress(item, MERGED_MS);
      expect(states(progress)).toEqual(["working"]);
      expect(progress.caption).toBe("Merging");
    }
  });

  it("has Merged and one condition per check run on the merge commit, and no Built", () => {
    const progress = deployProgress(
      {
        ...merged,
        checks: {
          runs: [
            { name: "lint", state: "passed" },
            { name: "test", state: "running" },
            { name: "build", state: "passed" },
          ],
        },
      },
      MERGED_MS,
    );
    expect(progress.segments.map((segment) => segment.name)).toEqual([
      "Merged",
      "lint",
      "test",
      "build",
    ]);
    expect(states(progress)).toEqual(["done", "done", "working", "done"]);
    expect(new Set(progress.segments.map((segment) => segment.key)).size).toBe(4);
    expect(progress.caption).toBe("2 of 3 checks passed");
    expect(progress.label).toBe("Deploying: 3 of 4 done");
  });

  it("is full once every check passed, so play may mark it done", () => {
    const progress = deployProgress(
      { ...merged, checks: { runs: [{ name: "test", state: "passed" }] } },
      MERGED_MS,
    );
    expect(progressFull(progress)).toBe(true);
  });

  it("shows a failed check run as failed and counts the failures", () => {
    const progress = deployProgress(
      {
        ...merged,
        checks: {
          runs: [
            { name: "lint", state: "failed" },
            { name: "test", state: "passed" },
          ],
        },
      },
      MERGED_MS,
    );
    expect(states(progress)).toEqual(["done", "failed", "done"]);
    expect(progress.caption).toBe("1 of 2 checks failed");
  });

  it("fills the quiet window from the merge time when no check ran on the merge commit", () => {
    const at = (offset: number) => deployProgress(merged, MERGED_MS + offset).segments[1];
    expect(at(0)).toEqual({ key: "checks", name: "Quiet window", state: "working", fill: 0 });
    expect(at(WINDOW_MS / 2)?.fill).toBeCloseTo(0.5);
    // Its minutes passed, the window is met.
    expect(at(WINDOW_MS * 3)).toEqual({ key: "checks", name: "Quiet window", state: "done" });
    expect(at(-60_000)?.fill).toBe(0);
    expect(deployProgress(merged, MERGED_MS).caption).toBe("No checks yet");
  });

  it("times the quiet window from the item's start, not from when the merge was asked", () => {
    const later = MERGED_MS + WINDOW_MS;
    const item: FactoryItem = {
      ...merged,
      startedAt: new Date(later).toISOString(),
      sent: [{ kind: "merge", outcome: "done", at: MERGED_AT }],
    };
    const fill = deployProgress(item, later + WINDOW_MS / 4).segments[1]?.fill;
    expect(fill).toBeCloseTo(0.25);
  });

  it("leaves the fill out when the item records no start", () => {
    const item: FactoryItem = { ...base, mergeCommit: COMMIT, pullState: "merged" };
    const checks = deployProgress(item, MERGED_MS).segments[1];
    expect(checks).toEqual({ key: "checks", name: "Quiet window", state: "working" });
    const unreadable = deployProgress({ ...item, startedAt: "not a time" }, MERGED_MS).segments[1];
    expect(unreadable).not.toHaveProperty("fill");
  });
});

describe("rowProgress for Deploying", () => {
  const row = (fields: Partial<LineRow>) => fields as LineRow;

  it("draws the quiet window for a Deploying row with no check run, with checks required or not", () => {
    for (const settings of [undefined, { requireChecks: true }, { requireChecks: false }]) {
      const at = (offset: number) =>
        rowProgress(
          row({
            stage: "factory-deploying",
            item: merged,
            settings: settings as LineRow["settings"],
          }),
          { now: MERGED_MS + offset },
        );
      expect(at(0)?.caption).toBe("No checks yet");
      expect(at(WINDOW_MS / 2)?.segments[1]).toMatchObject({
        name: "Quiet window",
        state: "working",
      });
      expect(at(WINDOW_MS)?.segments).toEqual([
        { key: "merge", name: "Merged", state: "done" },
        { key: "checks", name: "Quiet window", state: "done" },
      ]);
    }
  });

  it("counts the check runs once one reported, with checks required or not", () => {
    for (const requireChecks of [true, false]) {
      const progress = rowProgress(
        row({
          stage: "factory-deploying",
          item: { ...merged, checks: { runs: [{ name: "test", state: "running" }] } },
          settings: { requireChecks } as LineRow["settings"],
        }),
        { now: MERGED_MS + WINDOW_MS * 2 },
      );
      expect(progress?.caption).toBe("0 of 1 checks passed");
      expect(progress?.segments[1]).toEqual({ key: "check-0", name: "test", state: "working" });
    }
  });

  it("draws nothing for a Deploying row whose item is not read, or another stage", () => {
    expect(rowProgress(row({ stage: "factory-deploying" }), { now: 0 })).toBeUndefined();
    expect(rowProgress(row({ stage: "factory-queued", item: merged }), { now: 0 })).toBeUndefined();
  });
});
