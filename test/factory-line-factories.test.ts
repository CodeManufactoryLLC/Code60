import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AllProjectTasks,
  AllSpecs,
  Factory,
  FactoryIdentity,
  ProjectSpecSummary,
  ProjectTask,
  SpecSteps,
} from "../src/bridge/index.js";
import { FACTORY_DEFAULT_SETTINGS } from "../src/bridge/index.js";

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

import type { LineGroup, LineRow } from "../src/renderer/plugins/factory/factory-line.js";
import { withProgress } from "../src/renderer/plugins/factory/factory-line.js";
import {
  LINE_FACTORIES_REFRESH_MS,
  lineFactoryProjects,
  lineHasWork,
  mergeFactories,
  specStepsOf,
  useLineFactories,
  useLineSpecSteps,
} from "../src/renderer/plugins/factory/factory-line-factories.js";

const harness = () => {
  if (!runtime.current) throw new Error("The hook harness is not ready.");
  return runtime.current;
};

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const P3 = "33333333-3333-4333-8333-333333333333";

const task = (name: string, status: ProjectTask["status"]): ProjectTask =>
  ({
    id: `${name}-task`,
    specId: `${name}-spec`,
    name,
    status,
    tags: [],
    position: 0,
    revision: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  }) as ProjectTask;

const boards = (...entries: [string, ProjectTask[]][]): AllProjectTasks => ({
  boards: entries.map(([projectId, tasks]) => ({ projectId, tasks })),
  omitted: 0,
});

const factory = (revision: number, items: Factory["items"] = []): Factory => ({
  enabled: true,
  revision,
  settings: FACTORY_DEFAULT_SETTINGS,
  items,
});

const steps = (status: "empty" | "draft" | "approved"): SpecSteps => ({
  intent: { status },
  requirements: { status },
  design: { status },
  plan: { status },
});

/** Lets every pending read answer. */
const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await Promise.resolve();
};

afterEach(() => {
  harness().unmount();
  vi.useRealTimers();
});

describe("the Factories the line reads", () => {
  it("keys on every project with a spec from Queued to Done, each once and sorted", () => {
    const all = boards(
      [P3, [task("a", "done")]],
      [P2, [task("b", "spec"), task("c", "ready"), task("d", "running")]],
      [P1, [task("e", "factory-attention"), task("f", "factory-queued")]],
      [P1, [task("g", "factory-review")]],
    );
    expect(lineFactoryProjects(all)).toEqual([P1, P3]);
    expect(lineFactoryProjects(undefined)).toEqual([]);
  });

  it("polls only while a spec builds, is reviewed or deploys", () => {
    expect(lineHasWork(undefined)).toBe(false);
    for (const status of ["factory-queued", "factory-attention", "done", "spec", "ready"] as const)
      expect(lineHasWork(boards([P1, [task("a", status)]]))).toBe(false);
    for (const status of ["factory-building", "factory-review", "factory-deploying"] as const)
      expect(lineHasWork(boards([P1, [task("a", "done")]], [P2, [task("b", status)]]))).toBe(true);
  });

  it("keeps a Factory whose read failed and drops a project no longer on the line", () => {
    const shown = new Map([
      [P1, factory(1)],
      [P2, factory(1)],
    ]);
    const merged = mergeFactories(shown, [P1, P3], new Map([[P3, factory(2)]]));
    expect([...merged]).toEqual([
      [P1, factory(1)],
      [P3, factory(2)],
    ]);
  });

  it("reads every 5 seconds while work runs, keeps the last map on failure and stops when idle", async () => {
    vi.useFakeTimers();
    let revision = 1;
    const get = vi.fn(async ({ projectId }: FactoryIdentity) => {
      if (projectId === P2) throw new Error("offline");
      return factory(revision);
    });
    const api = { get };
    const building = boards([P1, [task("a", "factory-building")]]);
    let found = harness().render(() => useLineFactories(api, building, 3, "k1"));
    expect(found.factories.size).toBe(0);
    await vi.advanceTimersByTimeAsync(0);
    found = harness().render(() => useLineFactories(api, building, 3, "k1"));
    expect(found.factories.get(P1)?.revision).toBe(1);
    expect(get).toHaveBeenCalledWith({ databaseEpoch: 3, projectId: P1 });
    revision = 2;
    await vi.advanceTimersByTimeAsync(LINE_FACTORIES_REFRESH_MS);
    found = harness().render(() => useLineFactories(api, building, 3, "k1"));
    expect(found.factories.get(P1)?.revision).toBe(2);
    // A failed read keeps the Factory last read.
    get.mockRejectedValueOnce(new Error("offline"));
    await vi.advanceTimersByTimeAsync(LINE_FACTORIES_REFRESH_MS);
    found = harness().render(() => useLineFactories(api, building, 3, "k1"));
    expect(found.factories.get(P1)?.revision).toBe(2);
    expect(get).toHaveBeenCalledTimes(3);
    // A second project whose Factory cannot be read shows none, and does not hide the first.
    const queued = boards([P1, [task("a", "factory-queued")]], [P2, [task("b", "done")]]);
    harness().render(() => useLineFactories(api, queued, 3, "k1"));
    await vi.advanceTimersByTimeAsync(0);
    found = harness().render(() => useLineFactories(api, queued, 3, "k1"));
    expect([...found.factories.keys()]).toEqual([P1]);
    expect(get).toHaveBeenCalledTimes(5);
    // With nothing building, in review or deploying, the reads stop.
    await vi.advanceTimersByTimeAsync(LINE_FACTORIES_REFRESH_MS * 4);
    expect(get).toHaveBeenCalledTimes(5);
    // A person's Pull now shows its answer at once.
    found.show(P1, factory(9));
    found = harness().render(() => useLineFactories(api, queued, 3, "k1"));
    expect(found.factories.get(P1)?.revision).toBe(9);
  });

  it("reads nothing without a database or a project in a Factory stage", async () => {
    const get = vi.fn(async () => factory(1));
    harness().render(() => useLineFactories({ get }, boards([P1, [task("a", "spec")]]), 3, "k"));
    harness().render(() =>
      useLineFactories({ get }, boards([P1, [task("a", "done")]]), undefined, undefined),
    );
    await settle();
    expect(get).not.toHaveBeenCalled();
  });
});

describe("the spec steps the line reads", () => {
  const summary = (id: string, state: SpecSteps): ProjectSpecSummary => ({
    id,
    projectId: P1,
    title: id,
    steps: state,
    revision: 1,
    updatedAt: "2026-12-01T00:00:00.000Z",
    contextItems: 0,
  });

  it("maps each spec to its four step states", () => {
    const summaries = new Map([["s1", summary("s1", steps("draft"))]]);
    expect(specStepsOf(summaries).get("s1")).toEqual(steps("draft"));
    expect(specStepsOf(undefined).size).toBe(0);
  });

  it("reads once per key and keeps the last read when a read fails", async () => {
    const listAll = vi.fn(
      async (): Promise<AllSpecs> => ({ specs: [summary("s1", steps("approved"))] }),
    );
    let read = harness().render(() => useLineSpecSteps(listAll, 3, "a"));
    expect(read.summaries).toBeUndefined();
    await settle();
    read = harness().render(() => useLineSpecSteps(listAll, 3, "a"));
    expect(read.steps.get("s1")).toEqual(steps("approved"));
    expect(listAll).toHaveBeenCalledOnce();
    expect(listAll).toHaveBeenCalledWith({ databaseEpoch: 3 });
    listAll.mockRejectedValueOnce(new Error("offline"));
    harness().render(() => useLineSpecSteps(listAll, 3, "b"));
    await settle();
    read = harness().render(() => useLineSpecSteps(listAll, 3, "b"));
    expect(listAll).toHaveBeenCalledTimes(2);
    expect(read.steps.get("s1")).toEqual(steps("approved"));
  });

  it("shows no steps when the first read fails or there is no way to read", async () => {
    const listAll = vi.fn(async (): Promise<AllSpecs> => Promise.reject(new Error("offline")));
    harness().render(() => useLineSpecSteps(listAll, 3, "a"));
    await settle();
    const read = harness().render(() => useLineSpecSteps(listAll, 3, "a"));
    expect(read.summaries?.size).toBe(0);
    harness().unmount();
    harness().render(() => useLineSpecSteps(undefined, 3, "a"));
    const none = harness().render(() => useLineSpecSteps(undefined, 3, "a"));
    expect(none.summaries?.size).toBe(0);
    expect(none.steps.size).toBe(0);
  });
});

describe("withProgress", () => {
  const row = (name: string, projectId: string): LineRow => ({
    projectId,
    project: "app",
    specId: `${name}-spec`,
    title: name,
    updatedAt: "2026-12-01T00:00:00.000Z",
    task: task(name, "factory-building"),
  });

  it("attaches each row's item, its project's settings and its step states", () => {
    const item = { taskId: "a-task", specId: "a-spec", building: true };
    const groups: LineGroup[] = [
      { stage: "factory-building", name: "Building", rows: [row("a", P1), row("b", P1)] },
      { stage: "intent", name: "Plan", rows: [row("c", P2), row("d", P3)] },
    ];
    const shown = withProgress(
      groups,
      new Map([[P1, factory(1, [item])]]),
      new Map([["c-spec", steps("draft")]]),
    );
    const [a, b] = shown[0]?.rows ?? [];
    expect(a?.item).toEqual(item);
    expect(a?.settings).toBe(FACTORY_DEFAULT_SETTINGS);
    expect(b?.item).toBeUndefined();
    expect(b?.settings).toBe(FACTORY_DEFAULT_SETTINGS);
    expect(shown[1]?.rows[0]?.steps).toEqual(steps("draft"));
    expect(shown[1]?.rows[0]?.settings).toBeUndefined();
    // A row with nothing read is left as it was, so it shows no strip.
    expect(shown[1]?.rows[1]).toBe(groups[1]?.rows[1]);
  });
});
