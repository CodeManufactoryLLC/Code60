import { describe, expect, it } from "vitest";
import { FACTORY_DEFAULT_SETTINGS, FACTORY_LIMITS, FACTORY_METHODS } from "./factory.js";

const identity = { projectId: crypto.randomUUID(), databaseEpoch: 1 } as const;
const item = {
  taskId: crypto.randomUUID(),
  specId: crypto.randomUUID(),
  stage: "deploy",
  mergeCommit: "b".repeat(40),
} as const;
const factory = (entry: Record<string, unknown>) => ({
  enabled: true,
  revision: 1,
  settings: FACTORY_DEFAULT_SETTINGS,
  items: [entry],
});
const runs = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ name: `check ${index}`, state: "passed" }));

describe("the Factory read's check runs", () => {
  it("lets a read carry the merge commit's check runs, each passed, failed or running", () => {
    const read = {
      ...item,
      checks: {
        runs: [
          { name: "build", state: "passed" },
          { name: "test", state: "failed" },
          { name: "e2e", state: "running" },
        ],
      },
    };
    expect(FACTORY_METHODS.get.result.parse(factory(read)).items[0]?.checks).toEqual(read.checks);
    expect(FACTORY_METHODS.get.result.parse(factory(item)).items[0]).not.toHaveProperty("checks");
    const most = { ...item, checks: { runs: runs(FACTORY_LIMITS.checkRuns) } };
    expect(FACTORY_METHODS.pullNow.result.parse(factory(most)).items[0]?.checks?.runs).toHaveLength(
      FACTORY_LIMITS.checkRuns,
    );
  });

  it("refuses more runs, longer names, other states and extra fields", () => {
    for (const checks of [
      { runs: runs(FACTORY_LIMITS.checkRuns + 1) },
      { runs: [{ name: "x".repeat(FACTORY_LIMITS.checkRunName + 1), state: "passed" }] },
      { runs: [{ name: "build", state: "success" }] },
      { runs: [{ name: "build", state: "passed", url: "https://example.com" }] },
      { runs: [], total: 3 },
      { runs: null },
    ])
      expect(() => FACTORY_METHODS.get.result.parse(factory({ ...item, checks }))).toThrow();
  });

  it("never takes check runs from the browser in a save", () => {
    const checks = { runs: runs(1) };
    expect(() =>
      FACTORY_METHODS.saveSettings.parse({
        ...identity,
        settings: { ...FACTORY_DEFAULT_SETTINGS, checks },
        revision: 1,
      }),
    ).toThrow();
    expect(() =>
      FACTORY_METHODS.saveSettings.parse({
        ...identity,
        settings: FACTORY_DEFAULT_SETTINGS,
        revision: 1,
        checks,
      }),
    ).toThrow();
    expect(() =>
      FACTORY_METHODS.setEnabled.parse({ ...identity, enabled: true, revision: 1, checks }),
    ).toThrow();
  });
});

describe("the first build's start", () => {
  it("is read with an item and never taken from the browser", () => {
    const at = "2026-12-16T10:00:00.000Z";
    expect(
      FACTORY_METHODS.get.result.parse(factory({ ...item, firstStartedAt: at })).items[0]
        ?.firstStartedAt,
    ).toBe(at);
    expect(() =>
      FACTORY_METHODS.get.result.parse(factory({ ...item, firstStartedAt: "x".repeat(41) })),
    ).toThrow();
    expect(() =>
      FACTORY_METHODS.setEnabled.parse({
        ...identity,
        enabled: true,
        revision: 1,
        firstStartedAt: at,
      }),
    ).toThrow();
    expect(() =>
      FACTORY_METHODS.saveSettings.parse({
        ...identity,
        settings: { ...FACTORY_DEFAULT_SETTINGS, firstStartedAt: at },
        revision: 1,
      }),
    ).toThrow();
  });
});
