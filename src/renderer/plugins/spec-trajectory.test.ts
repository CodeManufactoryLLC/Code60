import { describe, expect, it } from "vitest";
import type { FactoryItem, SpecSteps } from "../../bridge/index.js";
import {
  isTrajectoryStage,
  nextPullOf,
  pullBlock,
  specAdvance,
  stageStanding,
  standingWords,
  TRAJECTORY,
  TRAJECTORY_ABOUT,
  trajectoryLabel,
  trajectoryNumber,
  trajectoryPlace,
} from "./spec-trajectory.js";

type StepStatus = SpecSteps["intent"]["status"];
const steps = (
  intent: StepStatus,
  requirements: StepStatus = "empty",
  design: StepStatus = "empty",
  plan: StepStatus = "empty",
): SpecSteps => ({
  intent: { status: intent },
  requirements: { status: requirements },
  design: { status: design },
  plan: { status: plan },
});
const written = steps("draft", "draft", "draft", "draft");
const approved = steps("approved", "approved", "approved", "approved");
const item = (fields: Partial<FactoryItem>): FactoryItem =>
  ({
    taskId: "01900000-0000-4000-8000-000000000001",
    specId: "01900000-0000-4000-8000-000000000002",
    ...fields,
  }) as FactoryItem;
const at = (stage: (typeof TRAJECTORY)[number]["id"]) => ({ stage, stalled: false, byHand: false });

describe("a spec's trajectory", () => {
  it("has ten numbered stages, each with what happens in it", () => {
    expect(TRAJECTORY.map((stage) => trajectoryLabel(stage.id))).toEqual([
      "1 Intent",
      "2 Requirements",
      "3 Design",
      "4 Plan",
      "5 Ready",
      "6 Queued",
      "7 Building",
      "8 In review",
      "9 Deploying",
      "10 Done",
    ]);
    expect(trajectoryNumber("factory-review")).toBe(8);
    expect(Object.keys(TRAJECTORY_ABOUT)).toEqual(TRAJECTORY.map((stage) => stage.id));
    expect(isTrajectoryStage("design")).toBe(true);
    expect(isTrajectoryStage("activity")).toBe(false);
  });

  it("places a draft on its next step to write, then on Plan until it is approved", () => {
    expect(trajectoryPlace(steps("empty"), "spec")).toEqual(at("intent"));
    expect(trajectoryPlace(steps("draft"), "spec")).toEqual(at("requirements"));
    expect(trajectoryPlace(steps("draft", "draft"), undefined)).toEqual(at("design"));
    expect(trajectoryPlace(written, "spec")).toEqual(at("plan"));
    // An out-of-date step is written again before the spec goes on.
    expect(
      trajectoryPlace({ ...written, design: { status: "draft", outdated: true } }, "spec"),
    ).toEqual(at("design"));
    // Steps not read yet: the draft waits on Intent.
    expect(trajectoryPlace(undefined, "spec")).toEqual(at("intent"));
  });

  it("places a spec past its draft on its task's stage", () => {
    expect(trajectoryPlace(approved, "ready")).toEqual(at("ready"));
    expect(trajectoryPlace(approved, "factory-queued")).toEqual(at("factory-queued"));
    expect(trajectoryPlace(approved, "done")).toEqual(at("done"));
    expect(trajectoryPlace(approved, "running")).toEqual({
      stage: "factory-building",
      stalled: false,
      byHand: true,
    });
  });

  it("keeps a spec that needs attention on the stage where it stopped", () => {
    const stalled = (stage: string) => ({ stage, stalled: true, byHand: false });
    const place = (fields: Partial<FactoryItem> | undefined) =>
      trajectoryPlace(approved, "factory-attention", fields && item(fields));
    expect(place({ stoppedAt: "build" })).toEqual(stalled("factory-building"));
    expect(place({ stoppedAt: "review" })).toEqual(stalled("factory-review"));
    expect(place({ stoppedAt: "repair" })).toEqual(stalled("factory-review"));
    expect(place({ stoppedAt: "merge" })).toEqual(stalled("factory-deploying"));
    expect(place({ stoppedAt: "deploy" })).toEqual(stalled("factory-deploying"));
    // Nothing recorded: where its pull request shows it got to.
    expect(place({ mergeCommit: "a".repeat(40) })).toEqual(stalled("factory-deploying"));
    expect(place({ pull: 7 })).toEqual(stalled("factory-review"));
    expect(place({})).toEqual(stalled("factory-building"));
    expect(place(undefined)).toEqual(stalled("factory-building"));
  });

  it("says how each stage stands for a spec", () => {
    const place = at("factory-building");
    expect(stageStanding("plan", place)).toBe("done");
    expect(stageStanding("factory-building", place)).toBe("current");
    expect(stageStanding("done", place)).toBe("ahead");
    expect(stageStanding("factory-building", { ...place, stalled: true })).toBe("stalled");
    // A spec in Done has finished the line.
    expect(stageStanding("done", at("done"))).toBe("done");
    expect(standingWords("plan", place)).toBe("Finished");
    expect(standingWords("factory-building", place)).toBe("This spec is here");
    expect(standingWords("factory-building", { ...place, byHand: true })).toBe(
      "This spec is here, run by hand",
    );
    expect(standingWords("factory-building", { ...place, stalled: true })).toBe(
      "Needs attention: the work stopped here",
    );
    expect(standingWords("done", place)).toBe("Not reached yet: this spec is at 7 Building");
  });
});

describe("play", () => {
  it("writes the next step of a draft, then approves it", () => {
    expect(specAdvance(at("intent"), steps("empty"))).toEqual({
      action: { kind: "write", step: "intent" },
      label: "Write intent",
    });
    expect(specAdvance(at("design"), steps("draft", "draft"))).toEqual({
      action: { kind: "write", step: "design" },
      label: "Write design",
    });
    expect(specAdvance(at("plan"), written)).toEqual({
      action: { kind: "approve" },
      label: "Approve spec",
    });
    expect(specAdvance(at("plan"), approved)).toEqual({ label: "Nothing left to approve" });
    expect(specAdvance(at("intent"), undefined)).toEqual({ label: "Reading the spec" });
  });

  it("queues a Ready spec and pulls a queued one unless something blocks the pull", () => {
    expect(specAdvance(at("ready"), approved)).toEqual({
      action: { kind: "queue" },
      label: "Add to Factory queue",
    });
    expect(specAdvance(at("factory-queued"), approved)).toEqual({
      action: { kind: "pull" },
      label: "Pull now",
    });
    expect(specAdvance(at("factory-queued"), approved, "Waits behind Login")).toEqual({
      label: "Waits behind Login",
    });
  });

  it("is off while the Factory works and once the spec is done, saying why", () => {
    expect(specAdvance(at("factory-building"), approved)).toEqual({
      label: "The Factory is building it",
    });
    expect(specAdvance(at("factory-review"), approved)).toEqual({
      label: "The Factory is reviewing it",
    });
    expect(specAdvance(at("factory-deploying"), approved)).toEqual({
      label: "The Factory is deploying it",
    });
    expect(specAdvance(at("done"), approved)).toEqual({ label: "Done" });
    expect(specAdvance({ ...at("factory-building"), byHand: true }, approved)).toEqual({
      label: "Run by hand: follow its workflow",
    });
  });

  it("continues a spec that needs attention, whatever stage it stopped in", () => {
    expect(specAdvance({ ...at("factory-review"), stalled: true }, approved)).toEqual({
      action: { kind: "continue" },
      label: "Continue",
    });
  });
});

describe("pullBlock", () => {
  const first = { id: "a", name: "Login" };
  const second = { id: "b", name: "Signup" };
  const waiting = { kind: "waiting", from: 0 } as const;

  it("lets only a project's first queued spec be pulled, while its Factory can pull", () => {
    expect(pullBlock(first, [first, second], waiting)).toBeUndefined();
    expect(pullBlock(second, [first, second], waiting)).toBe("Waits behind Login");
    expect(pullBlock(first, [first], undefined)).toBe("Reading the Factory");
    expect(pullBlock(first, [first], { kind: "off" })).toBe("The Factory of this project is off");
    expect(pullBlock(first, [first], { kind: "closed" })).toBe(
      "Open the project to build its queue",
    );
    expect(pullBlock(first, [first], { kind: "busy", limit: 1 })).toBe(
      "The Factory is building another spec",
    );
    expect(pullBlock(first, [first], { kind: "busy", limit: 3 })).toBe(
      "The Factory is building 3 specs, its limit of Builds at once",
    );
  });

  it("reads the next pull only once the Factory is read", () => {
    expect(nextPullOf(undefined, true)).toBeUndefined();
    expect(nextPullOf({ enabled: false, items: [] } as never, true)).toEqual({ kind: "off" });
  });
});
