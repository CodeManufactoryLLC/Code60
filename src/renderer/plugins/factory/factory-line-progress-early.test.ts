import { describe, expect, it } from "vitest";
import type { FactoryItem, FactorySettings, SpecSteps } from "../../../bridge/index.js";
import type { LineGroup, LineRow } from "./factory-line.js";
import {
  buildingProgress,
  draftCount,
  draftProgress,
  progressTicks,
  progressWarns,
  queuedProgress,
} from "./factory-line-progress-early.js";
import type { LinePull } from "./factory-line-pull.js";
import { lineProgressContext, rowProgress } from "./factory-line-row-progress.js";
import type { FactoryNextPull } from "./factory-model.js";

const NOW = Date.parse("2026-12-16T12:00:00.000Z");
const MINUTE = 60_000;

const approved: SpecSteps = {
  intent: { status: "approved" },
  requirements: { status: "approved" },
  design: { status: "approved" },
  plan: { status: "approved" },
};

const mixed: SpecSteps = {
  intent: { status: "approved" },
  requirements: { status: "draft" },
  design: { status: "draft", outdated: true },
  plan: { status: "empty" },
};

const settings = { maxAttempts: 3, maxMinutes: 100, everyMinutes: 15 } as FactorySettings;

function row(specId: string, extra: Partial<LineRow> = {}): LineRow {
  return {
    projectId: "p1",
    project: "One",
    specId,
    title: `Spec ${specId}`,
    updatedAt: "2026-12-16T00:00:00.000Z",
    task: { id: specId, position: 0 } as LineRow["task"],
    ...extra,
  };
}

function pullOf(next: FactoryNextPull, count = 3): LinePull {
  return {
    projectId: "p1",
    next,
    queued: Array.from({ length: count }, (_, index) => row(`s${index + 1}`)),
  };
}

describe("draftProgress", () => {
  it("shows every step done for an approved spec", () => {
    const progress = draftProgress(approved, "Ready");
    expect(progress.segments.map((segment) => segment.state)).toEqual([
      "done",
      "done",
      "done",
      "done",
    ]);
    expect(progress.segments.map((segment) => segment.name)).toEqual([
      "Intent",
      "Requirements",
      "Design",
      "Plan",
    ]);
    expect(progress.label).toBe("Ready: 4 of 4 steps approved");
  });

  it("shows a draft as waiting, an outdated draft as outdated and an empty step as empty", () => {
    const progress = draftProgress(mixed, "Draft");
    expect(progress.segments.map((segment) => segment.state)).toEqual([
      "done",
      "waiting",
      "outdated",
      "empty",
    ]);
    expect(progress.segments.some((segment) => segment.state === "working")).toBe(false);
    expect(progress.label).toBe("Draft: 1 of 4 steps approved");
  });

  it("shows an unwritten spec as four empty steps", () => {
    const empty = { status: "empty" } as const;
    const progress = draftProgress(
      { intent: empty, requirements: empty, design: empty, plan: empty },
      "Draft",
    );
    expect(progress.segments.every((segment) => segment.state === "empty")).toBe(true);
  });
});

describe("draftCount", () => {
  it("counts the specs whose steps are all approved, and unread specs as not approved", () => {
    expect(draftCount([{ steps: approved }, { steps: mixed }, {}])).toBe("1 of 3 approved");
    expect(draftCount([])).toBe("0 of 0 approved");
  });
});

describe("queuedProgress", () => {
  const waiting: FactoryNextPull = { kind: "waiting", from: NOW + 5 * MINUTE };

  it("gives every spec its place in its project's queue", () => {
    const pull = pullOf(waiting);
    expect(queuedProgress(row("s2"), pull, NOW)).toEqual({
      segments: [],
      caption: "2 of 3",
      label: "Queued: 2 of 3",
    });
    expect(queuedProgress(row("s9"), pull, NOW)).toBeUndefined();
  });

  it("drains the first spec's bar toward the next pull while the Factory waits", () => {
    const progress = queuedProgress(row("s1"), pullOf(waiting), NOW, { everyMinutes: 20 });
    expect(progress?.caption).toBe("1 of 3");
    expect(progress?.segments).toEqual([
      { key: "pull", name: "Next pull", state: "working", fill: 0.25 },
    ]);
    expect(progress?.label).toBe("Queued: 1 of 3, next pull in 5:00");
    expect(progressTicks(progress)).toBe(true);
  });

  it("empties the bar when the next pull may come at the next check", () => {
    const progress = queuedProgress(row("s1"), pullOf({ kind: "waiting", from: 0 }), NOW, {
      everyMinutes: 15,
    });
    expect(progress?.segments[0]?.fill).toBe(0);
    expect(progress?.label).toBe("Queued: 1 of 3, next pull soon");
  });

  it("fills the bar when the wait is longer than the gate's minutes, or they are unknown", () => {
    const long = queuedProgress(row("s1"), pullOf(waiting), NOW, { everyMinutes: 1 });
    expect(long?.segments[0]?.fill).toBe(1);
    const unknown = queuedProgress(row("s1"), pullOf(waiting), NOW);
    expect(unknown?.segments[0]?.fill).toBe(1);
  });

  it("holds the bar still and names the building spec while the project builds", () => {
    const progress = queuedProgress(row("s1"), pullOf({ kind: "busy", limit: 1 }, 1), NOW, {
      building: "Add login",
    });
    // Held for a build, not a person's turn: never `waiting`.
    expect(progress?.segments).toEqual([{ key: "pull", name: "Next pull", state: "held" }]);
    expect(progress?.caption).toBe("1 of 1 · Waiting for Add login");
    expect(progressTicks(progress)).toBe(false);
    const unnamed = queuedProgress(row("s1"), pullOf({ kind: "busy", limit: 1 }, 1), NOW);
    expect(unnamed?.caption).toBe("1 of 1 · Waiting for a build");
  });

  it("leaves the bar empty with Off or Closed", () => {
    for (const [kind, words] of [
      ["off", "Off"],
      ["closed", "Closed"],
      ["manual", "By hand"],
      ["full", "Full"],
    ] as const) {
      const progress = queuedProgress(row("s1"), pullOf({ kind }), NOW);
      expect(progress?.segments).toEqual([{ key: "pull", name: "Next pull", state: "empty" }]);
      expect(progress?.caption).toBe(`1 of 3 · ${words}`);
    }
  });
});

describe("buildingProgress", () => {
  const started = new Date(NOW - 50 * MINUTE).toISOString();

  it("counts attempts against the Factory's maximum, the first when none is saved", () => {
    expect(buildingProgress({ attempts: 2 }, settings, NOW).caption).toBe("Attempt 2 of 3");
    expect(buildingProgress({}, settings, NOW).caption).toBe("Attempt 1 of 3");
  });

  it("leaves out the time line without a start time", () => {
    expect(buildingProgress({ attempts: 1 }, settings, NOW).segments).toEqual([]);
  });

  it("fills the time line with the share of the maximum build minutes used", () => {
    const progress = buildingProgress({ attempts: 1, startedAt: started }, settings, NOW);
    expect(progress.segments).toEqual([
      { key: "time", name: "Time used", state: "working", fill: 0.5 },
    ]);
    expect(progress.label).toBe("Building: Attempt 1 of 3, 50% of 100 minutes used");
    expect(progressWarns(progress)).toBe(false);
    expect(progressTicks(progress)).toBe(true);
  });

  it("turns amber past 80 percent and stops at full", () => {
    const at80 = buildingProgress({ startedAt: started }, settings, NOW + 30 * MINUTE);
    expect(progressWarns(at80)).toBe(false);
    const past = buildingProgress({ startedAt: started }, settings, NOW + 31 * MINUTE);
    expect(progressWarns(past)).toBe(true);
    const over = buildingProgress({ startedAt: started }, settings, NOW + 500 * MINUTE);
    expect(over.segments[0]?.fill).toBe(1);
    expect(progressWarns(over)).toBe(true);
  });
});

describe("rowProgress", () => {
  const groups = (rows: Partial<Record<string, LineRow[]>>): LineGroup[] =>
    Object.entries(rows).map(([stage, list]) => ({
      stage: stage as LineGroup["stage"],
      name: stage,
      rows: list ?? [],
    }));

  it("shows the steps on Draft and Ready rows once read", () => {
    expect(rowProgress(row("a", { stage: "design", steps: mixed }), { now: NOW })?.label).toBe(
      "Draft: 1 of 4 steps approved",
    );
    expect(rowProgress(row("a", { stage: "ready", steps: approved }), { now: NOW })?.label).toBe(
      "Ready: 4 of 4 steps approved",
    );
    expect(rowProgress(row("a", { stage: "plan" }), { now: NOW })).toBeUndefined();
  });

  it("reads a queued row's pull, the gate's minutes and the project's building spec", () => {
    const building = row("b", { stage: "factory-building", title: "Add login" });
    const context = lineProgressContext(groups({ "factory-building": [building] }), {
      pulls: [pullOf({ kind: "busy", limit: 1 })],
      pullEveryMinutes: 10,
    });
    expect(context.building?.get("p1")).toBe("Add login");
    const progress = rowProgress(row("s1", { stage: "factory-queued" }), { ...context, now: NOW });
    expect(progress?.caption).toBe("1 of 3 · Waiting for Add login");
    expect(rowProgress(row("s1", { stage: "factory-queued" }), { now: NOW })).toBeUndefined();
  });

  it("names the spec a project's Factory reviews or repairs before its Building rows", () => {
    const reviewed = row("r", {
      stage: "factory-review",
      title: "Fix search",
      item: { stage: "repair" } as FactoryItem,
    });
    const building = row("b", { stage: "factory-building", title: "Add login" });
    const context = lineProgressContext(
      groups({ "factory-building": [building], "factory-review": [reviewed] }),
      {},
    );
    expect(context.building?.get("p1")).toBe("Fix search");
  });

  it("falls back to the Factory's minutes between builds without the gate", () => {
    const waiting = pullOf({ kind: "waiting", from: NOW + 5 * MINUTE });
    const progress = rowProgress(row("s1", { stage: "factory-queued", settings }), {
      now: NOW,
      pulls: [waiting],
    });
    expect(progress?.segments[0]?.fill).toBeCloseTo(1 / 3);
  });

  it("shows a building row's attempts once its item and settings are read", () => {
    const item = { attempts: 2 } as FactoryItem;
    expect(
      rowProgress(row("a", { stage: "factory-building", item, settings }), { now: NOW })?.caption,
    ).toBe("Attempt 2 of 3");
    expect(
      rowProgress(row("a", { stage: "factory-building", item }), { now: NOW }),
    ).toBeUndefined();
    // A row the line has placed in no stage has no strip; Done has its own (T5).
    expect(rowProgress(row("a", { stage: undefined }), { now: NOW })).toBeUndefined();
  });
});
