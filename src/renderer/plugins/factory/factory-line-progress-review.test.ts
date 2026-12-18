import { describe, expect, it } from "vitest";
import {
  FACTORY_DEFAULT_SETTINGS,
  type FactoryItem,
  type ProjectTask,
} from "../../../bridge/index.js";
import { WAITING_ON_WORK_OWNER } from "../../kit.js";
import type { LineRow } from "./factory-line.js";
import { type LineProgress, progressFull } from "./factory-line-progress.js";
import { attentionProgress, reviewProgress } from "./factory-line-progress-review.js";
import { rowProgress } from "./factory-line-row-progress.js";

const settings = { ...FACTORY_DEFAULT_SETTINGS, maxReviews: 3, autoMerge: false };
const NOW = Date.parse("2026-12-16T12:00:00.000Z");
const task = { updatedAt: "2026-12-16T11:15:00.000Z" } as const;

/**
 * The pie's states in order, one letter each: d done, w working, a waiting, h held, f failed,
 * . empty, o outdated.
 */
function states(progress: LineProgress): string {
  const letter = {
    done: "d",
    working: "w",
    waiting: "a",
    held: "h",
    failed: "f",
    empty: ".",
    outdated: "o",
  };
  return progress.segments.map((segment) => letter[segment.state]).join("");
}

const keys = (progress: LineProgress) => progress.segments.map((segment) => segment.key);

describe("reviewProgress", () => {
  it("draws only the rounds run so far, then Approved; the budget is words", () => {
    const progress = reviewProgress({ stage: "review" }, settings);
    expect(keys(progress)).toEqual(["review-1", "approved"]);
    expect(states(progress)).toBe("w.");
    expect(progress.caption).toBe("Round 1 of up to 3 · Reviewing");
    expect(progress.label).toBe("In review: 0 of 2 done, round 1 of up to 3");
  });

  it("marks the repair of a round the reviewer did not approve", () => {
    const progress = reviewProgress({ stage: "repair", reviews: 1, repairing: true }, settings);
    expect(keys(progress)).toEqual(["review-1", "repair-1", "approved"]);
    expect(states(progress)).toBe("dw.");
    expect(progress.caption).toBe("Round 1 of up to 3 · Repairing");
    const posting = reviewProgress({ stage: "review", reviews: 1, commenting: true }, settings);
    expect(states(posting)).toBe("dw.");
    expect(posting.caption).toBe("Round 1 of up to 3 · Posting findings");
  });

  it("counts earlier rounds' repairs as done once the next review runs", () => {
    const progress = reviewProgress({ stage: "review", reviews: 2 }, settings);
    expect(keys(progress)).toEqual([
      "review-1",
      "repair-1",
      "review-2",
      "repair-2",
      "review-3",
      "approved",
    ]);
    expect(states(progress)).toBe("ddddw.");
    expect(progress.caption).toBe("Round 3 of up to 3 · Reviewing");
  });

  it("adds the reviews a person allowed on top of the limit to the budget", () => {
    const progress = reviewProgress({ stage: "review", reviews: 3, extraReviews: 2 }, settings);
    expect(progress.caption).toBe("Round 4 of up to 5 · Reviewing");
  });

  it("is full once the reviewer approved, so play may merge", () => {
    const held = reviewProgress(
      { stage: "merge", reviews: 1, heldFor: "factory-deploying" },
      settings,
    );
    expect(keys(held)).toEqual(["review-1", "approved"]);
    expect(progressFull(held)).toBe(true);
    expect(held.caption).toBe("Round 1 of up to 3 · Waiting for merge");
    const merging = reviewProgress({ stage: "merge", reviews: 1, merging: true }, settings);
    expect(merging.caption).toBe("Round 1 of up to 3 · Merging");
  });

  it("holds Approved while the branch is brought up to its base", () => {
    const progress = reviewProgress({ stage: "merge", reviews: 1, updating: true }, settings);
    expect(keys(progress)).toEqual(["review-1", "base", "approved"]);
    expect(states(progress)).toBe("dw.");
    expect(progress.caption).toBe("Round 1 of up to 3 · Base update 1 of 3");
    const updated = reviewProgress({ stage: "merge", reviews: 1, updates: 1 }, settings);
    expect(states(updated)).toBe("ddd");
  });

  it("turns the running condition to waiting with a badge while it waits on its Work Owner", () => {
    const progress = reviewProgress({ stage: "review", reviews: 1, asked: true }, settings);
    expect(states(progress)).toBe("dda.");
    expect(progress.badge).toBe("Waiting on its Work Owner");
    expect(progress.caption).toBe("Round 2 of up to 3");
  });
});

describe("attentionProgress", () => {
  const base: LineProgress = {
    segments: [
      { key: "a", name: "Schema", state: "done" },
      { key: "b", name: "API", state: "working" },
      { key: "c", name: "UI", state: "empty" },
    ],
    label: "Building: 1 of 3 done",
  };

  it("keeps the stage's conditions and fails the first one not met", () => {
    const progress = attentionProgress(base, {}, task, NOW);
    expect(states(progress)).toBe("df.");
    expect(progress.label).toBe("Needs attention: stopped at API");
    expect(progress.caption).toBe("Stopped 45m ago");
    expect(attentionProgress(base, {}, { updatedAt: "unknown" }, NOW).caption).toBe("Stopped");
  });

  it("adds a failed Stopped condition when every one was met, or none was read", () => {
    const met: LineProgress = {
      segments: [{ key: "a", name: "Merged", state: "done" }],
      label: "Deploying",
    };
    expect(states(attentionProgress(met, {}, task, NOW))).toBe("df");
    expect(states(attentionProgress(undefined, undefined, task, NOW))).toBe("f");
  });

  it("shows the Work Owner badge only while the workflow waits on it", () => {
    expect(attentionProgress(base, { asked: true }, task, NOW).badge).toBe(WAITING_ON_WORK_OWNER);
    expect(attentionProgress(base, {}, task, NOW).badge).toBeUndefined();
  });
});

describe("rowProgress", () => {
  const base = {
    projectId: "p",
    project: "P",
    specId: "s",
    title: "T",
    updatedAt: task.updatedAt,
    task: { ...task } as ProjectTask,
  } satisfies Partial<LineRow>;
  const row = (extra: Partial<LineRow>): LineRow => ({ ...base, ...extra }) as LineRow;
  const context = { now: NOW };

  it("draws In review once the item and settings are read", () => {
    const item = { stage: "review" } as FactoryItem;
    expect(rowProgress(row({ stage: "factory-review", item, settings }), context)?.caption).toBe(
      "Round 1 of up to 3 · Reviewing",
    );
    expect(rowProgress(row({ stage: "factory-review", item }), context)).toBeUndefined();
  });

  it("still draws a stalled row in Done, with its badge", () => {
    const item = { stoppedAt: "review", asked: true } as FactoryItem;
    const progress = rowProgress(row({ stage: "done", stalled: true, item }), context);
    expect(progress?.caption).toBe("Stopped 45m ago");
    expect(progress?.badge).toBe(WAITING_ON_WORK_OWNER);
  });

  it("draws nothing for Done, or before what a stage reads is known", () => {
    const item = { attempts: 2, reviews: 3, updates: 2 } as FactoryItem;
    expect(rowProgress(row({ stage: "done" }), context)).toBeUndefined();
    expect(rowProgress(row({ stage: "done", item, settings }), context)).toBeUndefined();
    expect(rowProgress(row({ stage: "factory-building", byHand: true }), context)).toBeUndefined();
    expect(rowProgress(row({ stage: "factory-building" }), context)).toBeUndefined();
  });
});
