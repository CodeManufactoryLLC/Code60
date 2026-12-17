import { describe, expect, it } from "vitest";
import { FACTORY_LIMITS, type FactoryItem } from "../../../bridge/index.js";
import type { LineRow } from "./factory-line.js";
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
  it("shows Merge, Checks and Built, nothing reached before the merge is asked for", () => {
    const progress = deployProgress(base, { requireChecks: true }, MERGED_MS);
    expect(progress.segments.map((segment) => segment.name)).toEqual(["Merge", "Checks", "Built"]);
    expect(states(progress)).toEqual(["empty", "empty", "empty"]);
    expect(progress.caption).toBeUndefined();
    expect(progress.label).toBe("Deploying: step 1 of 3, Merge");
  });

  it("shows Merge waiting while a person's Deploying gate holds the spec", () => {
    const progress = deployProgress(
      { ...base, heldFor: "factory-deploying" },
      undefined,
      MERGED_MS,
    );
    expect(states(progress)).toEqual(["waiting", "empty", "empty"]);
    expect(progress.caption).toBe("Waiting to merge");
  });

  it("shows Merge working while merging or once the merge is asked, until the commit is known", () => {
    for (const item of [
      { ...base, merging: true },
      { ...base, mergeAsked: true },
    ]) {
      const progress = deployProgress(item, { requireChecks: false }, MERGED_MS);
      expect(states(progress)).toEqual(["working", "empty", "empty"]);
      expect(progress.caption).toBe("Merging");
    }
  });

  it("shows Merge done and one segment per check run on the merge commit", () => {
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
      { requireChecks: true },
      MERGED_MS,
    );
    expect(progress.segments.map((segment) => segment.name)).toEqual([
      "Merge",
      "lint",
      "test",
      "build",
      "Built",
    ]);
    expect(states(progress)).toEqual(["done", "done", "working", "done", "empty"]);
    expect(new Set(progress.segments.map((segment) => segment.key)).size).toBe(5);
    expect(progress.caption).toBe("2 of 3 checks passed");
    expect(progress.label).toBe("Deploying: step 2 of 3, Checks, 2 of 3 checks passed");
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
      { requireChecks: false },
      MERGED_MS,
    );
    expect(states(progress)).toEqual(["done", "failed", "done", "empty"]);
    expect(progress.caption).toBe("1 of 2 checks failed");
  });

  it("fills a quiet window bar from the merge time when no check runs and none is required", () => {
    const at = (offset: number) =>
      deployProgress(merged, { requireChecks: false }, MERGED_MS + offset).segments[1];
    expect(at(0)).toEqual({ key: "checks", name: "Quiet window", state: "working", fill: 0 });
    expect(at(WINDOW_MS / 2)?.fill).toBeCloseTo(0.5);
    expect(at(WINDOW_MS * 3)?.fill).toBe(1);
    expect(at(-60_000)?.fill).toBe(0);
    expect(deployProgress(merged, { requireChecks: false }, MERGED_MS).caption).toBe(
      "No checks yet",
    );
  });

  it("times the quiet window from the item's start, not from when the merge was asked", () => {
    const later = MERGED_MS + WINDOW_MS;
    const item: FactoryItem = {
      ...merged,
      startedAt: new Date(later).toISOString(),
      sent: [{ kind: "merge", outcome: "done", at: MERGED_AT }],
    };
    const fill = deployProgress(item, { requireChecks: false }, later + WINDOW_MS / 4).segments[1]
      ?.fill;
    expect(fill).toBeCloseTo(0.25);
  });

  it("leaves the fill out when the item records no start", () => {
    const item: FactoryItem = { ...base, mergeCommit: COMMIT, pullState: "merged" };
    const checks = deployProgress(item, { requireChecks: false }, MERGED_MS).segments[1];
    expect(checks).toEqual({ key: "checks", name: "Quiet window", state: "working" });
    const unreadable = deployProgress(
      { ...item, startedAt: "not a time" },
      { requireChecks: false },
      MERGED_MS,
    ).segments[1];
    expect(unreadable).not.toHaveProperty("fill");
  });

  it("waits for checks when no check runs and the Factory requires them", () => {
    const progress = deployProgress(merged, { requireChecks: true }, MERGED_MS + WINDOW_MS * 2);
    expect(progress.segments).toEqual([
      { key: "merge", name: "Merge", state: "done" },
      { key: "checks", name: "Checks", state: "working" },
      { key: "built", name: "Built", state: "empty" },
    ]);
    expect(progress.caption).toBe("Waiting for checks");
  });

  it("waits for checks when the Factory's settings are not read yet, as the default requires", () => {
    expect(deployProgress(merged, undefined, MERGED_MS).caption).toBe("Waiting for checks");
  });
});

describe("rowProgress for Deploying", () => {
  const row = (fields: Partial<LineRow>) => fields as LineRow;

  it("draws a Deploying row from its item and settings", () => {
    const progress = rowProgress(
      row({ stage: "factory-deploying", item: merged, settings: undefined }),
      { now: MERGED_MS },
    );
    expect(progress?.caption).toBe("Waiting for checks");
  });

  it("draws nothing for a Deploying row whose item is not read, or another stage", () => {
    expect(rowProgress(row({ stage: "factory-deploying" }), { now: 0 })).toBeUndefined();
    expect(rowProgress(row({ stage: "factory-queued", item: merged }), { now: 0 })).toBeUndefined();
  });
});
