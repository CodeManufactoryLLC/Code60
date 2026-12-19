import { describe, expect, it } from "vitest";
import type {
  FactoryItem,
  FactorySettings,
  SpecSteps,
  WorkflowRecord,
} from "../../../bridge/index.js";
import type { LineGroup, LineRow } from "./factory-line.js";
import { progressFull } from "./factory-line-progress.js";
import {
  buildingProgress,
  draftCount,
  draftProgress,
  progressTicks,
  progressWarns,
  queuedProgress,
  readyProgress,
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

const written: SpecSteps = {
  intent: { status: "draft" },
  requirements: { status: "draft" },
  design: { status: "draft" },
  plan: { status: "draft" },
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

const states = (progress: { segments: { state: string }[] } | undefined) =>
  progress?.segments.map((segment) => segment.state);

describe("draftProgress", () => {
  it("counts a column's steps up to its own, each done once written", () => {
    const progress = draftProgress(mixed, "design");
    expect(progress.segments.map((segment) => segment.name)).toEqual([
      "Intent written",
      "Requirements written",
      "Design written",
    ]);
    // Written is enough: approval comes on Plan. An outdated step is not met.
    expect(states(progress)).toEqual(["done", "done", "outdated"]);
    expect(progress.label).toBe("Design: 2 of 3 done");
    expect(progressFull(progress)).toBe(false);
  });

  it("fills Plan's pie once all four are written, so play approves the spec", () => {
    const progress = draftProgress(written, "plan");
    expect(states(progress)).toEqual(["done", "done", "done", "done"]);
    expect(progressFull(progress)).toBe(true);
  });

  it("shows the step the Work Owner was asked to write as at work", () => {
    const empty = { status: "empty" } as const;
    const progress = draftProgress(
      { intent: { status: "draft" }, requirements: empty, design: empty, plan: empty },
      "requirements",
      "requirements",
    );
    expect(states(progress)).toEqual(["done", "working"]);
    expect(states(draftProgress({ ...written, intent: empty }, "intent"))).toEqual(["empty"]);
  });
});

describe("readyProgress", () => {
  it("is full when all four steps are approved, so play queues the spec", () => {
    const progress = readyProgress(approved);
    expect(progressFull(progress)).toBe(true);
    expect(progress.label).toBe("Ready: 4 of 4 done");
    expect(states(readyProgress(mixed))).toEqual(["done", "empty", "empty", "empty"]);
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

  it("is full for the first in line while Pull now may start its build", () => {
    const progress = queuedProgress(row("s1"), pullOf(waiting), NOW);
    expect(progress?.segments.map((segment) => segment.name)).toEqual([
      "Factory on",
      "Project open",
      "Room to build",
      "First in line",
    ]);
    expect(progressFull(progress)).toBe(true);
    // The next pull is words, not a condition: the system acts on a spec that may already go.
    expect(progress?.caption).toBe("1 of 3 · Next pull in 5:00");
    expect(progressTicks(progress)).toBe(true);
    const soon = queuedProgress(row("s1"), pullOf({ kind: "waiting", from: 0 }), NOW);
    expect(soon?.caption).toBe("1 of 3 · Next pull soon");
  });

  it("holds the rest behind the first, with their place in line", () => {
    const progress = queuedProgress(row("s2"), pullOf(waiting), NOW);
    expect(states(progress)).toEqual(["done", "done", "done", "held"]);
    expect(progress?.caption).toBe("2 of 3");
    expect(progress?.label).toBe("Queued: 3 of 4 done, 2 of 3 in line");
    expect(progressTicks(progress)).toBe(false);
    expect(queuedProgress(row("s9"), pullOf(waiting), NOW)).toBeUndefined();
  });

  it("holds Room to build while the project builds, naming the building spec", () => {
    const progress = queuedProgress(row("s1"), pullOf({ kind: "busy", limit: 1 }, 1), NOW, {
      building: "Add login",
    });
    // Held for a build, not a person's turn: never `waiting`.
    expect(states(progress)).toEqual(["done", "done", "held", "done"]);
    expect(progress?.caption).toBe("1 of 1 · Waiting for Add login");
    const unnamed = queuedProgress(row("s1"), pullOf({ kind: "busy", limit: 1 }, 1), NOW);
    expect(unnamed?.caption).toBe("1 of 1 · Waiting for a build");
  });

  it("waits for a person while the Factory is off or the project closed", () => {
    const off = queuedProgress(row("s1"), pullOf({ kind: "off" }), NOW);
    expect(states(off)).toEqual(["waiting", "empty", "empty", "done"]);
    expect(off?.caption).toBe("1 of 3 · Factory off");
    const closed = queuedProgress(row("s1"), pullOf({ kind: "closed" }), NOW);
    expect(states(closed)).toEqual(["done", "waiting", "empty", "done"]);
    expect(closed?.caption).toBe("1 of 3 · Project closed");
  });

  it("stays full when the gate is a person's or Building is full: Pull now still may", () => {
    for (const [kind, words] of [
      ["manual", "Pulled by hand"],
      ["full", "Building is full"],
    ] as const) {
      const progress = queuedProgress(row("s1"), pullOf({ kind }), NOW);
      expect(progressFull(progress)).toBe(true);
      expect(progress?.caption).toBe(`1 of 3 · ${words}`);
    }
  });
});

function run(tasks: { name: string; state: string }[]): WorkflowRecord {
  return {
    state: "running",
    definition: { tasks: tasks.map(({ name }) => ({ name })) },
    snapshot: { status: "running", tasks: tasks.map((task, index) => ({ index, ...task })) },
  } as unknown as WorkflowRecord;
}

describe("buildingProgress", () => {
  const started = new Date(NOW - 50 * MINUTE).toISOString();

  it("has one condition per workflow task, met once the task is accepted", () => {
    const progress = buildingProgress(
      {},
      settings,
      NOW,
      run([
        { name: "Schema", state: "accepted" },
        { name: "API", state: "implementing" },
        { name: "UI", state: "pending" },
      ]),
    );
    expect(progress.segments.map((segment) => segment.name)).toEqual(["Schema", "API", "UI"]);
    expect(states(progress)).toEqual(["done", "working", "empty"]);
    expect(progress.label).toBe("Building: 1 of 3 done");
  });

  it("stands one Build condition for the tasks until the workflow is read", () => {
    expect(states(buildingProgress({}, settings, NOW))).toEqual(["working"]);
    // Held for review, the build is done: the pie is full and play sends it to review.
    const held = buildingProgress({ heldFor: "factory-review" }, settings, NOW);
    expect(progressFull(held)).toBe(true);
  });

  it("counts attempts and minutes in the caption, never in the pie", () => {
    expect(buildingProgress({ attempts: 2 }, settings, NOW).caption).toBe("Attempt 2 of 3");
    expect(buildingProgress({}, settings, NOW).caption).toBe("Attempt 1 of 3");
    const progress = buildingProgress({ attempts: 1, startedAt: started }, settings, NOW);
    expect(progress.caption).toBe("Attempt 1 of 3 · 50 of 100 min");
    expect(progress.label).toBe("Building: 0 of 1 done, 50 of 100 minutes used");
    expect(progress.segments.every((segment) => segment.fill === undefined)).toBe(true);
    expect(progressTicks(progress)).toBe(true);
    expect(progressWarns(progress)).toBe(false);
  });

  it("warns past 80 percent of the time budget", () => {
    const at80 = buildingProgress({ startedAt: started }, settings, NOW + 30 * MINUTE);
    expect(progressWarns(at80)).toBe(false);
    const past = buildingProgress({ startedAt: started }, settings, NOW + 31 * MINUTE);
    expect(progressWarns(past)).toBe(true);
  });
  it("says in a badge what a waiting workflow waits on, and nothing while it works", () => {
    const waiting = (origin: object) =>
      ({
        ...run([{ name: "API", state: "needs_input" }]),
        origin,
        snapshot: {
          status: "needs_input",
          tasks: [{ index: 0, name: "API", state: "needs_input" }],
        },
      }) as unknown as WorkflowRecord;
    const factory = { kind: "factory", taskId: "t", specId: "s", specRevision: 1 };
    expect(buildingProgress({}, settings, NOW, waiting(factory)).badge).toBe(
      "Waiting on its Work Owner",
    );
    const chat = { kind: "chat", chatId: "c", projectId: "p" };
    expect(buildingProgress({ startedAt: started }, settings, NOW, waiting(chat)).badge).toBe(
      "Waiting on the chat that started it",
    );
    const working = run([{ name: "API", state: "implementing" }]);
    expect(buildingProgress({}, settings, NOW, working).badge).toBeUndefined();
  });
});

describe("rowProgress", () => {
  const groups = (rows: Partial<Record<string, LineRow[]>>): LineGroup[] =>
    Object.entries(rows).map(([stage, list]) => ({
      stage: stage as LineGroup["stage"],
      name: stage,
      rows: list ?? [],
    }));

  it("reads a draft's column and Ready's approvals once the steps are read", () => {
    expect(rowProgress(row("a", { stage: "design", steps: mixed }), { now: NOW })?.label).toBe(
      "Design: 2 of 3 done",
    );
    expect(rowProgress(row("a", { stage: "ready", steps: approved }), { now: NOW })?.label).toBe(
      "Ready: 4 of 4 done",
    );
    expect(rowProgress(row("a", { stage: "plan" }), { now: NOW })).toBeUndefined();
  });

  it("reads a queued row's pull and the project's building spec", () => {
    const building = row("b", { stage: "factory-building", title: "Add login" });
    const context = lineProgressContext(groups({ "factory-building": [building] }), {
      pulls: [pullOf({ kind: "busy", limit: 1 })],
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

  it("reads a building row's workflow once its item and settings are read", () => {
    const item = { attempts: 2 } as FactoryItem;
    const tasks = run([{ name: "Schema", state: "accepted" }]);
    const progress = rowProgress(
      row("a", { stage: "factory-building", item, settings, run: tasks }),
      {
        now: NOW,
      },
    );
    expect(progressFull(progress)).toBe(true);
    expect(
      rowProgress(row("a", { stage: "factory-building", item }), { now: NOW }),
    ).toBeUndefined();
    expect(rowProgress(row("a", { stage: undefined }), { now: NOW })).toBeUndefined();
  });

  it("shows a run by hand as its workflow's tasks", () => {
    const tasks = run([{ name: "Fix", state: "implementing" }]);
    const progress = rowProgress(
      row("h", { stage: "factory-building", byHand: true, settings, run: tasks }),
      { now: NOW },
    );
    expect(states(progress)).toEqual(["working"]);
    expect(rowProgress(row("h", { stage: "factory-building", byHand: true }), { now: NOW })).toBe(
      undefined,
    );
  });

  it("keeps a stopped spec's stage conditions with the one that stopped it failed", () => {
    const progress = rowProgress(
      row("x", {
        stage: "factory-building",
        stalled: true,
        item: {} as FactoryItem,
        settings,
        task: { id: "x", updatedAt: new Date(NOW - 5 * MINUTE).toISOString() } as LineRow["task"],
        run: run([
          { name: "Schema", state: "accepted" },
          { name: "API", state: "failed" },
        ]),
      }),
      { now: NOW },
    );
    expect(states(progress)).toEqual(["done", "failed"]);
    expect(progress?.label).toBe("Needs attention: stopped at API");
    expect(progress?.caption).toMatch(/^Stopped /);
  });
});
