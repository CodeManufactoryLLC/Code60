import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectTask, WorkflowRecord, WorkflowSpec } from "../src/bridge/index.js";

const runtime = vi.hoisted(() => ({
  current: undefined as
    | ReturnType<typeof import("./support/hook-harness.js").createHookHarness>
    | undefined,
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  return { ...actual, ...runtime.current.hooks };
});

import {
  type LineGroup,
  type LineRow,
  lineWaitingFor,
} from "../src/renderer/plugins/factory/factory-line.js";
import {
  lineHasRuns,
  runsBySpec,
  useLineRuns,
  withRuns,
} from "../src/renderer/plugins/factory/factory-line-runs.js";

const harness = () => {
  if (!runtime.current) throw new Error("The hook harness is not ready.");
  return runtime.current;
};

const SPEC_A = "11111111-1111-4111-8111-111111111111";
const SPEC_B = "22222222-2222-4222-8222-222222222222";

const record = (
  id: string,
  createdAt: string,
  patch: Partial<WorkflowRecord> = {},
): WorkflowRecord => ({
  id,
  name: id,
  repository: "/repo",
  worktree: "/repo-wt",
  branch: `wf/${id}`,
  baseline: "abc",
  repositoryIdentity: "repo-id",
  repositoryGitIdentity: "git-id",
  worktreeIdentity: "wt-id",
  definition: {
    name: id,
    tasks: [{ name: "Build", instructions: "build", verify: "check", checks: [] }],
    repairs: 1,
    retries: 1,
    autoApprove: false,
  },
  key: id,
  createdAt,
  state: "starting",
  ...patch,
});
const factoryBuild = (id: string, createdAt: string, specId: string) =>
  record(id, createdAt, {
    origin: { kind: "factory", taskId: id.padEnd(36, "0"), specId, specRevision: 1 },
  });

type Snapshot = NonNullable<WorkflowRecord["snapshot"]>;
const snapshot = (patch: Partial<Snapshot>): Snapshot => ({
  runId: "run",
  status: "running",
  tasks: [{ index: 0, name: "Build", state: "implementing" }],
  activeTaskIndex: 0,
  eventCursor: 1,
  attempts: [],
  accepted: [],
  ...patch,
});
const question = (kind?: "question" | "permission") => ({
  id: "d1",
  text: "Which database?",
  taskIndex: 0,
  ...(kind ? { kind } : {}),
});

const row = (specId: string): LineRow => ({
  projectId: "p",
  project: "api",
  specId,
  title: specId,
  updatedAt: "2026-12-14T00:00:00.000Z",
  task: {} as ProjectTask,
});

afterEach(() => {
  harness().unmount();
  vi.useRealTimers();
});

describe("the line's runs", () => {
  it("finds each spec's latest workflow, by its Factory origin or by lookup", () => {
    const old = factoryBuild("wf-old", "2026-12-14T01:00:00.000Z", SPEC_A);
    const repair = factoryBuild("wf-repair", "2026-12-14T02:00:00.000Z", SPEC_A);
    const manual = record("wf-manual", "2026-12-14T03:00:00.000Z");
    const other = record("wf-other", "2026-12-14T04:00:00.000Z");
    const specs = new Map<string, WorkflowSpec>([
      ["wf-manual", { projectId: "p", specId: SPEC_B }],
      ["wf-other", null],
    ]);
    const runs = runsBySpec([repair, old, manual, other], specs);
    expect([...runs.entries()].map(([spec, run]) => [spec, run.id])).toEqual([
      [SPEC_A, "wf-repair"],
      [SPEC_B, "wf-manual"],
    ]);
  });

  it("attaches runs only to building and running specs", () => {
    const groups: LineGroup[] = [
      { stage: "spec", name: "Draft", rows: [row(SPEC_A)] },
      { stage: "factory-building", name: "Building", rows: [row(SPEC_A)] },
      { stage: "running", name: "Running", rows: [row(SPEC_B)] },
    ];
    const run = factoryBuild("wf", "2026-12-14T01:00:00.000Z", SPEC_A);
    const shown = withRuns(groups, new Map([[SPEC_A, run]]));
    expect(shown.map((group) => group.rows.map((entry) => entry.run?.id))).toEqual([
      [undefined],
      ["wf"],
      [undefined],
    ]);
    expect(lineHasRuns(groups)).toBe(true);
    expect(lineHasRuns(groups.slice(0, 1))).toBe(false);
    expect(lineHasRuns(undefined)).toBe(false);
  });

  it("says what a spec waits on a person for, and nothing while it works or has ended", () => {
    const waits = (patch: Partial<WorkflowRecord>) =>
      lineWaitingFor({ run: record("wf", "2026-12-14T01:00:00.000Z", patch) });
    expect(lineWaitingFor({})).toBeUndefined();
    expect(waits({})).toBeUndefined();
    expect(waits({ snapshot: snapshot({}) })).toBeUndefined();
    expect(
      waits({ snapshot: snapshot({ status: "needs_input", decisions: [question("question")] }) }),
    ).toBe("Needs your answer");
    expect(
      waits({
        snapshot: snapshot({
          status: "needs_input",
          decisions: [question("permission"), { ...question("question"), id: "d2" }],
        }),
      }),
    ).toBe("Needs your answer");
    expect(
      waits({ snapshot: snapshot({ status: "needs_input", decisions: [question("permission")] }) }),
    ).toBe("Needs your permission");
    // An older record names one decision and no kind.
    expect(waits({ snapshot: snapshot({ status: "needs_input", decision: question() }) })).toBe(
      "Needs input",
    );
    expect(waits({ snapshot: snapshot({ status: "needs_input" }) })).toBe("Needs input");
    // A paused run with a question still open still waits for its answer.
    expect(
      waits({ snapshot: snapshot({ status: "paused", decisions: [question("question")] }) }),
    ).toBe("Needs your answer");
    // Stopping or ended, the run no longer waits for anyone.
    expect(
      waits({ stopPending: true, snapshot: snapshot({ status: "needs_input" }) }),
    ).toBeUndefined();
    expect(
      waits({ snapshot: snapshot({ status: "cancelled", decisions: [question("question")] }) }),
    ).toBeUndefined();
  });

  it("puts the specs waiting for a person first in their stage", () => {
    const SPEC_C = "33333333-3333-4333-8333-333333333333";
    const groups: LineGroup[] = [
      {
        stage: "factory-building",
        name: "Building",
        rows: [row(SPEC_A), row(SPEC_B), row(SPEC_C)],
      },
    ];
    const working = factoryBuild("wf-a", "2026-12-14T01:00:00.000Z", SPEC_A);
    const waiting = {
      ...factoryBuild("wf-c", "2026-12-14T01:00:00.000Z", SPEC_C),
      snapshot: snapshot({ status: "needs_input" }),
    };
    const shown = withRuns(
      groups,
      new Map([
        [SPEC_A, working],
        [SPEC_C, waiting],
      ]),
    );
    expect(shown[0]?.rows.map((entry) => entry.specId)).toEqual([SPEC_C, SPEC_A, SPEC_B]);
    // With none waiting, the stage keeps its order.
    const calm = withRuns(groups, new Map([[SPEC_A, working]]));
    expect(calm[0]?.rows.map((entry) => entry.specId)).toEqual([SPEC_A, SPEC_B, SPEC_C]);
  });

  it("reads while wanted, looks each manual run up once, and stops when not wanted", async () => {
    vi.useFakeTimers();
    const manual = record("wf-manual", "2026-12-14T03:00:00.000Z");
    const build = factoryBuild("wf-build", "2026-12-14T02:00:00.000Z", SPEC_A);
    const done = record("wf-done", "2026-12-14T01:00:00.000Z", { state: "preparation_failed" });
    const list = vi.fn(async () => [manual, build, done]);
    const specOf = vi.fn(async (): Promise<WorkflowSpec> => ({ projectId: "p", specId: SPEC_B }));
    let found = harness().render(() => useLineRuns({ list, specOf }, true, 1));
    expect(found.size).toBe(0);
    await vi.advanceTimersByTimeAsync(0);
    found = harness().render(() => useLineRuns({ list, specOf }, true, 1));
    expect(found.get(SPEC_A)?.id).toBe("wf-build");
    expect(found.get(SPEC_B)?.id).toBe("wf-manual");
    // Only the manual run still in progress is looked up, and only once.
    expect(specOf.mock.calls).toEqual([["wf-manual"]]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(list).toHaveBeenCalledTimes(2);
    expect(specOf).toHaveBeenCalledOnce();
    // A failed read keeps the last progress.
    list.mockRejectedValueOnce(new Error("offline"));
    await vi.advanceTimersByTimeAsync(5_000);
    found = harness().render(() => useLineRuns({ list, specOf }, true, 1));
    expect(found.get(SPEC_A)?.id).toBe("wf-build");
    // Not wanted, the reads stop.
    harness().render(() => useLineRuns({ list, specOf }, false, 1));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(list).toHaveBeenCalledTimes(3);
    // Without a way to read runs, there is nothing to read.
    harness().unmount();
    expect(harness().render(() => useLineRuns(undefined, true, 1)).size).toBe(0);
  });
});
