import { describe, expect, it } from "vitest";
import {
  MANY_FILES,
  RUNS,
  RUNS_FOR_MANY,
  runsFor,
  selectTestFiles,
  vitestArguments,
} from "../scripts/burn-in.mjs";

describe("burn-in selection", () => {
  it("keeps only changed Vitest files, deduplicated and sorted", () => {
    expect(
      selectTestFiles([
        "src/b.test.ts",
        "test/a.test.mjs",
        "src/b.test.ts",
        "test/x.e2e.ts",
        "src/core/run.ts",
        "scripts/burn-in.mjs",
        "test/fixtures/fake.test.ts",
      ]),
    ).toEqual(["src/b.test.ts", "test/a.test.mjs", "test/fixtures/fake.test.ts"]);
  });

  it("skips quarantined files, which are already known to be flaky", () => {
    expect(selectTestFiles(["test/a.test.ts", "test/b.test.ts"], ["test/a.test.ts"])).toEqual([
      "test/b.test.ts",
    ]);
  });

  it("runs twenty times, fewer when many files changed", () => {
    expect(runsFor(1)).toBe(RUNS);
    expect(runsFor(MANY_FILES)).toBe(RUNS);
    expect(runsFor(MANY_FILES + 1)).toBe(RUNS_FOR_MANY);
    expect(runsFor(1, 3)).toBe(3);
  });

  it("shuffles with an explicit seed and disables retries so a single failure counts", () => {
    expect(vitestArguments(["test/a.test.ts"], 42)).toEqual([
      "vitest",
      "run",
      "--sequence.shuffle",
      "--sequence.seed=42",
      "--retry=0",
      "test/a.test.ts",
    ]);
  });
});
