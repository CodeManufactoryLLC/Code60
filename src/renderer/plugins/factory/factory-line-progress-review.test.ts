import { describe, expect, it } from "vitest";
import {
  FACTORY_DEFAULT_SETTINGS,
  type FactoryItem,
  type ProjectTask,
} from "../../../bridge/index.js";
import type { LineRow } from "./factory-line.js";
import type { LineProgress } from "./factory-line-progress.js";
import {
  attentionProgress,
  doneProgress,
  QUESTION_WAITING,
  reviewProgress,
  totalTimeText,
} from "./factory-line-progress-review.js";
import { rowProgress } from "./factory-line-row-progress.js";

const settings = { ...FACTORY_DEFAULT_SETTINGS, maxReviews: 3, autoMerge: false };
const NOW = Date.parse("2026-12-16T12:00:00.000Z");
const task = { updatedAt: "2026-12-16T11:15:00.000Z" } as const;

/**
 * The strip's states in order, one letter each: d done, w working, a waiting, h held, f failed,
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

describe("reviewProgress", () => {
  it("shows a Review and a Repair slot per allowed round, then Merge", () => {
    const progress = reviewProgress({ stage: "review" }, settings);
    expect(progress.segments.map((segment) => segment.key)).toEqual([
      "review-1",
      "repair-1",
      "review-2",
      "repair-2",
      "review-3",
      "repair-3",
      "merge",
    ]);
    expect(states(progress)).toBe("w......");
    expect(progress.caption).toBe("Reviewing");
    expect(progress.label).toBe("In review: round 1 of 3, Reviewing");
  });

  it("adds the reviews a person allowed on top of the limit", () => {
    const progress = reviewProgress({ stage: "review", reviews: 3, extraReviews: 2 }, settings);
    expect(progress.segments).toHaveLength(11);
    expect(states(progress)).toBe("ddddddw....");
    expect(progress.label).toBe("In review: round 4 of 5, Reviewing");
  });

  it("fills the finished rounds and leaves the rest empty while the next review runs", () => {
    expect(states(reviewProgress({ stage: "review", reviews: 2 }, settings))).toBe("ddddw..");
  });

  it("names Posting findings while a review's findings are posted", () => {
    const progress = reviewProgress({ stage: "review", reviews: 1, commenting: true }, settings);
    expect(states(progress)).toBe("dw.....");
    expect(progress.caption).toBe("Posting findings");
  });

  it("marks the repair after a review that asked for changes", () => {
    const repairing = reviewProgress({ stage: "repair", reviews: 2, repairing: true }, settings);
    expect(states(repairing)).toBe("dddw...");
    expect(repairing.caption).toBe("Repairing");
    // Between the posted comment and the repair's start.
    expect(reviewProgress({ stage: "repair", reviews: 1 }, settings).caption).toBe("Repairing");
  });

  it("leaves the approving round's Repair empty and waits still for a person's merge", () => {
    const progress = reviewProgress(
      { stage: "merge", reviews: 2, heldFor: "factory-deploying" },
      settings,
    );
    expect(states(progress)).toBe("ddd...a");
    expect(progress.caption).toBe("Waiting for merge");
  });

  it("shows Merge working while the merge is asked for or Deploying's gate lets it through", () => {
    // The old auto merge setting only seeds Deploying's gate: a person's gate sets heldFor, so
    // the setting itself decides nothing here.
    const autoMerging = { ...settings, autoMerge: true };
    for (const merges of [settings, autoMerging])
      for (const flags of [{ merging: true }, { mergeAsked: true }, {}]) {
        const progress = reviewProgress({ stage: "merge", reviews: 1, ...flags }, merges);
        expect(states(progress)).toBe("d.....w");
        expect(progress.caption).toBe("Merging");
      }
    const held = reviewProgress(
      { stage: "merge", reviews: 1, heldFor: "factory-deploying" },
      autoMerging,
    );
    expect(held.caption).toBe("Waiting for merge");
    // A person pressed play: the gate let it through, whatever the old auto merge setting says.
    const played = reviewProgress(
      { stage: "merge", reviews: 1, passed: "factory-deploying" } as FactoryItem,
      settings,
    );
    expect(states(played)).toBe("d.....w");
  });

  it("counts base updates from 1 while Git merges the base and after, while it is repaired", () => {
    const merging = reviewProgress({ stage: "merge", reviews: 1, updating: true }, settings);
    expect(states(merging)).toBe("dw.....");
    expect(merging.caption).toBe("Updating from base · Update 1 of 3");
    // Git's merge is done: the count went up and a review was allowed on top.
    const repairing = reviewProgress(
      { stage: "repair", reviews: 1, updating: true, updates: 1, extraReviews: 1 },
      settings,
    );
    expect(states(repairing)).toBe("dw.......");
    expect(repairing.caption).toBe("Updating from base · Update 1 of 3");
    // Any other stage while updating reads the count as it stands.
    const pushing = reviewProgress(
      { stage: "review", reviews: 2, updating: true, updates: 2, extraReviews: 1 },
      settings,
    );
    expect(states(pushing)).toBe("dddw.....");
    expect(pushing.caption).toBe("Updating from base · Update 2 of 3");
    expect(
      reviewProgress({ stage: "merge", reviews: 1, updating: true, updates: 5 }, settings).caption,
    ).toBe("Updating from base · Update 3 of 3");
  });

  it("fills the update's round and reviews again in the next one", () => {
    const progress = reviewProgress(
      { stage: "review", reviews: 1, updates: 1, extraReviews: 1 },
      settings,
    );
    expect(states(progress)).toBe("ddw......");
  });

  it("waits at the step a question stopped, with the badge and no working caption", () => {
    const merge = reviewProgress({ stage: "merge", reviews: 1, asked: true }, settings);
    expect(states(merge)).toBe("d.....a");
    expect(merge.badge).toBe(QUESTION_WAITING);
    expect(merge.caption).toBeUndefined();
    expect(merge.label).toBe("In review: round 1 of 3, Question waiting");
    const review = reviewProgress({ stage: "review", reviews: 1, asked: true }, settings);
    expect(states(review)).toBe("dda....");
    expect(
      reviewProgress({ stage: "repair", reviews: 1, asked: true }, settings).segments[1]?.state,
    ).toBe("waiting");
    expect(reviewProgress({ stage: "review" }, settings).badge).toBeUndefined();
  });

  it("shows a finished Merge once the deploy is next, with no caption", () => {
    const progress = reviewProgress({ stage: "deploy", reviews: 1 }, settings);
    expect(states(progress)).toBe("d.....d");
    expect(progress.caption).toBeUndefined();
    expect(progress.label).toBe("In review: round 1 of 3");
  });

  it("keeps a slot for every finished review, even past the limit", () => {
    const progress = reviewProgress({ reviews: 4 }, { ...settings, maxReviews: 2 });
    expect(progress.segments).toHaveLength(9);
  });
});

describe("attentionProgress", () => {
  const stops: [NonNullable<FactoryItem["stoppedAt"]>, string][] = [
    ["build", "f...."],
    ["review", "df..."],
    ["repair", "ddf.."],
    ["merge", "dddf."],
    ["deploy", "ddddf"],
  ];
  for (const [stoppedAt, expected] of stops)
    it(`fails ${stoppedAt} and completes the steps before it`, () => {
      expect(states(attentionProgress({ stoppedAt }, task, NOW))).toBe(expected);
    });

  it("fails Build when no stopping point was saved, or no item was read", () => {
    const progress = attentionProgress({}, task, NOW);
    expect(states(progress)).toBe("f....");
    expect(progress.label).toBe("Needs attention: stopped at step 1 of 5, Build");
    expect(states(attentionProgress(undefined, task, NOW))).toBe("f....");
  });

  it("names the steps and says how long ago it stopped", () => {
    const progress = attentionProgress({ stoppedAt: "merge" }, task, NOW);
    expect(progress.segments.map((segment) => segment.name)).toEqual([
      "Build",
      "Review",
      "Repair",
      "Merge",
      "Deploy",
    ]);
    expect(progress.caption).toBe("Stopped 45m ago");
    expect(progress.label).toBe("Needs attention: stopped at step 4 of 5, Merge");
    expect(attentionProgress({}, { updatedAt: "unknown" }, NOW).caption).toBe("Stopped");
  });

  it("shows the Question waiting badge only while a question waits", () => {
    expect(attentionProgress({ stoppedAt: "review", asked: true }, task, NOW).badge).toBe(
      QUESTION_WAITING,
    );
    expect(QUESTION_WAITING).toBe("Question waiting");
    expect(attentionProgress({ stoppedAt: "review" }, task, NOW).badge).toBeUndefined();
  });
});

describe("doneProgress", () => {
  it("shows one still, full segment and every count it took", () => {
    const progress = doneProgress({ attempts: 2, reviews: 3, updates: 2 });
    expect(states(progress)).toBe("d");
    expect(progress.caption).toBe("2 attempts · 3 reviews · 2 base updates");
    expect(progress.label).toBe("Done: step 1 of 1, 2 attempts · 3 reviews · 2 base updates");
  });

  it("leaves out the counts that are zero and says one in the singular", () => {
    expect(doneProgress({ attempts: 1, reviews: 0, updates: 0 }).caption).toBe("1 attempt");
    expect(doneProgress({ attempts: 1, reviews: 1, updates: 1 }).caption).toBe(
      "1 attempt · 1 review · 1 base update",
    );
  });

  it("leads with the total time from the first build's start to Done", () => {
    const progress = doneProgress({
      firstStartedAt: "2026-12-14T09:00:00.000Z",
      doneAt: "2026-12-16T12:30:00.000Z",
      attempts: 2,
      reviews: 1,
    });
    expect(progress.caption).toBe("2d 3h · 2 attempts · 1 review");
    expect(progress.label).toBe("Done: step 1 of 1, in 2d 3h, 2 attempts · 1 review");
    expect(
      doneProgress({ firstStartedAt: "2026-12-16T10:00:00Z", doneAt: "2026-12-16T10:45:30Z" })
        .label,
    ).toBe("Done: step 1 of 1, in 45m");
  });

  it("leaves the time out when the first build's start is missing or after Done", () => {
    expect(doneProgress({ doneAt: "2026-12-16T12:30:00Z", attempts: 1 }).caption).toBe("1 attempt");
    // Marked done by hand: no Done time, so no total.
    expect(doneProgress({ firstStartedAt: "2026-12-16T10:00:00Z", attempts: 1 }).label).toBe(
      "Done: step 1 of 1, 1 attempt",
    );
    expect(
      doneProgress({ firstStartedAt: "2026-12-16T13:00:00Z", doneAt: "2026-12-16T12:00:00Z" })
        .label,
    ).toBe("Done: step 1 of 1");
  });

  it("writes total times in their two largest units", () => {
    const minute = 60_000;
    expect(totalTimeText(20_000)).toBe("under 1m");
    expect(totalTimeText(35 * minute)).toBe("35m");
    expect(totalTimeText(60 * minute)).toBe("1h");
    expect(totalTimeText(252 * minute)).toBe("4h 12m");
    expect(totalTimeText(1440 * minute)).toBe("1d");
    expect(totalTimeText(1620 * minute + 59_000)).toBe("1d 3h");
  });

  it("has no caption when nothing is known", () => {
    const progress = doneProgress(undefined);
    expect(progress.caption).toBeUndefined();
    expect(progress.label).toBe("Done: step 1 of 1");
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
      "Reviewing",
    );
    expect(rowProgress(row({ stage: "factory-review", item }), context)).toBeUndefined();
  });

  it("draws Needs attention for a stalled row in whichever stage it stopped", () => {
    const item = { stoppedAt: "deploy" } as FactoryItem;
    const progress = rowProgress(row({ stage: "factory-deploying", stalled: true, item }), context);
    expect(progress && states(progress)).toBe("ddddf");
  });

  it("draws Done, and nothing for Running or the other stages", () => {
    expect(rowProgress(row({ stage: "done" }), context)?.label).toBe("Done: step 1 of 1");
    expect(rowProgress(row({ stage: "factory-building", byHand: true }), context)).toBeUndefined();
    expect(rowProgress(row({ stage: "factory-building" }), context)).toBeUndefined();
  });
});
