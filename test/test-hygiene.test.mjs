import { describe, expect, it } from "vitest";
import {
  baselineFrom,
  hygieneFailures,
  scanRepository,
  scanSource,
  stripComments,
} from "../scripts/check-test-hygiene.mjs";

const clean = { only: false, sleep: 0, timeout: 0 };

describe("scanning test sources", () => {
  it("flags focus modifiers, bare sleeps and numeric timeouts", () => {
    expect(scanSource('it.only("x", () => {});').only).toBe(true);
    expect(scanSource("describe.only('x', () => {});").only).toBe(true);
    expect(scanSource("await new Promise((r) => setTimeout(r, 50));").sleep).toBe(1);
    expect(scanSource("await sleep(10); await delay(5);").sleep).toBe(2);
    expect(scanSource("expect.poll(f, { timeout: 90_000 });").timeout).toBe(1);
    expect(scanSource('it("x", async () => {\n}, 20_000);').timeout).toBe(1);
  });

  it("ignores named budgets, small numbers, fake timers and comments", () => {
    expect(scanSource("expect.poll(f, { timeout: BUDGET_MS });")).toEqual(clean);
    expect(scanSource("expect.poll(f, { timeout: 5 });")).toEqual(clean);
    expect(scanSource("vi.useFakeTimers(); vi.advanceTimersByTime(60_000);")).toEqual(clean);
    expect(scanSource("// setTimeout(r, 5); it.only(\n/* sleep( */")).toEqual(clean);
    expect(stripComments("a\n/* x\ny */ b")).toBe("a\n    \n     b");
  });
});

describe("baseline comparison", () => {
  const baseline = { version: 1, sleep: { "test/a.test.ts": 2 }, timeout: { "test/a.test.ts": 1 } };

  it("passes while counts stay at or under the baseline", () => {
    expect(
      hygieneFailures({ "test/a.test.ts": { ...clean, sleep: 2, timeout: 1 } }, baseline),
    ).toEqual([]);
  });

  it("fails when a file gains a sleep or timeout, or a new file has any", () => {
    const grown = hygieneFailures(
      { "test/a.test.ts": { ...clean, sleep: 3, timeout: 1 } },
      baseline,
    );
    expect(grown).toHaveLength(1);
    expect(grown[0]).toContain("3 sleep occurrence(s), baseline 2");
    const added = hygieneFailures(
      {
        "test/a.test.ts": { ...clean, sleep: 2, timeout: 1 },
        "test/new.test.ts": { ...clean, timeout: 1 },
      },
      baseline,
    );
    expect(added[0]).toContain("test/new.test.ts");
    expect(added[0]).toContain("named budget");
  });

  it("fails on .only everywhere", () => {
    expect(
      hygieneFailures(
        { "test/a.test.ts": { ...clean, only: true, sleep: 2, timeout: 1 } },
        baseline,
      )[0],
    ).toContain(".only");
  });

  it("makes a stale baseline fail so the list can only shrink", () => {
    const failures = hygieneFailures(
      { "test/a.test.ts": { ...clean, sleep: 1, timeout: 1 } },
      baseline,
    );
    expect(failures[0]).toContain("baseline 2 is higher than the 1 found");
    expect(hygieneFailures({}, baseline)).toHaveLength(2);
  });

  it("builds a baseline from findings", () => {
    expect(
      baselineFrom({
        "test/b.test.ts": { ...clean, sleep: 1 },
        "test/a.test.ts": { ...clean, timeout: 2 },
      }),
    ).toEqual({
      version: 1,
      sleep: { "test/b.test.ts": 1 },
      timeout: { "test/a.test.ts": 2 },
    });
  });
});

describe("the repository", () => {
  it("matches its checked-in baseline exactly and has no focused tests", async () => {
    const { readFile } = await import("node:fs/promises");
    const baseline = JSON.parse(
      await readFile(new URL("./hygiene-baseline.json", import.meta.url), "utf8"),
    );
    expect(hygieneFailures(scanRepository(), baseline)).toEqual([]);
  });
});
