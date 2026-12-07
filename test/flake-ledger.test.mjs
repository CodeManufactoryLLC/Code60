import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildReport,
  collect,
  detectFlakes,
  jobOs,
  parsePlaywrightJson,
  parseVitestResults,
  percentile,
  readDirectory,
  readLedger,
  renderReport,
  renderSummary,
} from "../scripts/flake-ledger.mjs";
import FlakeReporter, { outcomeOf } from "../scripts/flaky-reporter.mjs";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const rec = (over) => ({
  suite: "vitest",
  file: "test/x.test.ts",
  name: "works",
  outcome: "pass",
  durationMs: 100,
  retries: 0,
  commit: SHA_A,
  ...over,
});
const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const temp = async () => {
  const root = await mkdtemp(join(tmpdir(), "code60-ledger-"));
  roots.push(root);
  return root;
};

describe("parsing", () => {
  it("reads Vitest records and ignores malformed entries", () => {
    expect(
      parseVitestResults([
        { file: "test/a.test.ts", name: "a", outcome: "flaky", durationMs: 12.4, retries: 1 },
        { file: "test/a.test.ts", name: "b", outcome: "nonsense" },
        null,
      ]),
    ).toEqual([
      {
        suite: "vitest",
        file: "test/a.test.ts",
        name: "a",
        outcome: "flaky",
        durationMs: 12.4,
        retries: 1,
      },
    ]);
    expect(() => parseVitestResults({})).toThrow("Invalid Vitest results");
  });

  it("reads Playwright JSON, where a retried pass has status flaky, including nested suites", () => {
    const json = {
      suites: [
        {
          title: "pw.spec.mjs",
          file: "pw.spec.mjs",
          specs: [
            {
              title: "retry",
              file: "pw.spec.mjs",
              tests: [{ status: "flaky", results: [{ duration: 2 }, { duration: 1 }] }],
            },
            {
              title: "clean",
              file: "pw.spec.mjs",
              tests: [{ status: "expected", results: [{ duration: 0 }] }],
            },
          ],
          suites: [
            {
              title: "group",
              specs: [
                {
                  title: "nested",
                  file: "pw.spec.mjs",
                  tests: [{ status: "unexpected", results: [{ duration: 9 }] }],
                },
              ],
            },
          ],
        },
      ],
    };
    expect(
      parsePlaywrightJson(json).map(({ name, outcome, retries, durationMs }) => [
        name,
        outcome,
        retries,
        durationMs,
      ]),
    ).toEqual([
      ["retry", "flaky", 1, 1],
      ["clean", "pass", 0, 0],
      ["group > nested", "fail", 0, 9],
    ]);
    expect(parsePlaywrightJson({})).toEqual([]);
  });
});

describe("flake detection", () => {
  it("counts a retried pass, and a fail plus pass on the same commit, and nothing else", () => {
    const flakes = detectFlakes([
      rec({ name: "retried", outcome: "flaky" }),
      rec({ name: "rerun", outcome: "fail" }),
      rec({ name: "rerun", outcome: "pass" }),
      rec({ name: "fixed later", commit: SHA_A, outcome: "fail" }),
      rec({ name: "fixed later", commit: SHA_B, outcome: "pass" }),
      rec({ name: "steady" }),
      rec({ name: "broken", outcome: "fail" }),
    ]);
    expect(flakes.map((flake) => flake.name).sort()).toEqual(["rerun", "retried"]);
  });

  it("ranks by evidence", () => {
    const flakes = detectFlakes([
      rec({ name: "once", outcome: "flaky" }),
      rec({ name: "often", outcome: "flaky" }),
      rec({ name: "often", outcome: "flaky", commit: SHA_B }),
    ]);
    expect(flakes[0].name).toBe("often");
  });
});

describe("report", () => {
  it("computes nearest-rank percentiles", () => {
    expect(percentile([], 95)).toBe(0);
    expect(percentile([5], 50)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
  });

  it("reports flake rate, near-timeout tests and slowest tests", () => {
    const records = [
      rec({ name: "slow", durationMs: 4500 }),
      rec({ name: "slow", durationMs: 4700, commit: SHA_B }),
      rec({ name: "fast", durationMs: 10 }),
      rec({ name: "flaky", outcome: "flaky", durationMs: 20 }),
      rec({ suite: "playwright", file: "test/e.e2e.ts", name: "journey", durationMs: 61_000 }),
    ];
    const report = buildReport(records);
    expect(report.suites.vitest).toMatchObject({ tests: 3, flakyTests: 1 });
    expect(report.suites.vitest.flakeRate).toBeCloseTo(1 / 3);
    expect(report.nearTimeout.map((entry) => entry.name)).toEqual(["journey", "slow"]);
    expect(report.slowest[0].name).toBe("journey");
    const text = renderReport(report);
    expect(text).toContain("## Flake report");
    expect(text).toContain("test/x.test.ts: flaky");
    expect(text).toContain("within 20% of their timeout");
  });

  it("escapes test names in markdown tables", () => {
    const text = renderReport(buildReport([rec({ name: "<b>|x</b>", outcome: "flaky" })]));
    expect(text).not.toContain("<b>");
    expect(text).toContain("&lt;b&gt;\\|x");
  });

  it("summarizes a single job without counting retried passes as clean", () => {
    expect(renderSummary([rec()])).toContain("No failures and no retried passes.");
    const text = renderSummary([
      rec({ name: "r", outcome: "flaky" }),
      rec({ name: "f", outcome: "fail" }),
    ]);
    expect(text).toContain("passed only on retry. These are not clean passes");
    expect(text).toContain("test/x.test.ts: r");
    expect(text).toContain("test/x.test.ts: f");
  });
});

describe("collecting a ledger", () => {
  it("writes one line per test with run metadata, naming the job and OS from the artifact", async () => {
    const root = await temp();
    await mkdir(join(root, "reports-native-test"), { recursive: true });
    await mkdir(join(root, "reports-linux-browser"), { recursive: true });
    await writeFile(
      join(root, "reports-native-test", "vitest-results.json"),
      JSON.stringify([
        { file: "test/a.test.ts", name: "a", outcome: "pass", durationMs: 1, retries: 0 },
      ]),
    );
    await writeFile(
      join(root, "reports-linux-browser", "playwright.json"),
      JSON.stringify({
        suites: [
          {
            title: "s",
            file: "e.e2e.ts",
            specs: [
              {
                title: "t",
                file: "e.e2e.ts",
                tests: [{ status: "flaky", results: [{ duration: 3 }, { duration: 2 }] }],
              },
            ],
          },
        ],
      }),
    );
    const lines = collect(root, {
      runId: "7",
      attempt: 1,
      commit: SHA_A,
      at: "2026-11-30T00:00:00Z",
    }).map((line) => JSON.parse(line));
    expect(lines).toHaveLength(2);
    expect(lines.find((line) => line.suite === "vitest")).toMatchObject({
      job: "reports-native-test",
      os: "macos",
      runId: "7",
      commit: SHA_A,
    });
    expect(lines.find((line) => line.suite === "playwright")).toMatchObject({
      job: "reports-linux-browser",
      os: "linux",
      outcome: "flaky",
    });
    expect(() => collect(root, { commit: "short" })).toThrow("40-character commit");
  });

  it("reads the operating system from the name of the job that produced a record", () => {
    expect(jobOs("flake-hunt-platform-windows-2025")).toBe("windows");
    expect(jobOs("flake-hunt-platform-macos-15")).toBe("macos");
    expect(jobOs("reports-native-test")).toBe("macos");
    expect(jobOs("flake-hunt-platform-ubuntu-24.04")).toBe("linux");
    expect(jobOs("flake-hunt-shuffle-3")).toBe("linux");
    expect(jobOs("")).toBe("linux");
  });

  it("round-trips through a ledger file and filters by age", async () => {
    const root = await temp();
    const path = join(root, "ledger.jsonl");
    await writeFile(
      path,
      `${JSON.stringify(rec({ at: "2026-11-29T00:00:00Z" }))}\n${JSON.stringify(rec({ at: "2026-10-01T00:00:00Z" }))}\n\n`,
    );
    expect(readLedger([path])).toHaveLength(2);
    expect(readLedger([path], Date.parse("2026-11-01T00:00:00Z"))).toHaveLength(1);
    expect(readDirectory(root)).toEqual([]);
  });

  it("the command summarizes a results directory and rejects unknown subcommands", async () => {
    const root = await temp();
    await writeFile(
      join(root, "vitest-results.json"),
      JSON.stringify([
        { file: "test/a.test.ts", name: "wobbly", outcome: "flaky", durationMs: 1, retries: 1 },
      ]),
    );
    const script = fileURLToPath(new URL("../scripts/flake-ledger.mjs", import.meta.url));
    const run = promisify(execFile);
    const ok = await run(process.execPath, [script, "summarize", "--dir", root], {
      env: { ...process.env, GITHUB_STEP_SUMMARY: "" },
    });
    expect(ok.stdout).toContain("wobbly");
    const bad = await run(process.execPath, [script, "nope"]).catch((error) => error);
    expect(bad.code).toBe(1);
  });
});

describe("Vitest reporter", () => {
  it("marks a retried pass as flaky, never as a clean pass", () => {
    expect(outcomeOf("passed", { flaky: true })).toBe("flaky");
    expect(outcomeOf("passed", { flaky: false })).toBe("pass");
    expect(outcomeOf("failed", { flaky: false, retryCount: 1 })).toBe("fail");
    expect(outcomeOf("skipped", undefined)).toBe("skip");
    expect(outcomeOf("pending", undefined)).toBe("skip");
  });

  it("writes one record per test when the run ends", async () => {
    const root = await temp();
    const outputFile = join(root, "out", "vitest-results.json");
    const reporter = new FlakeReporter({ outputFile });
    reporter.onTestCaseResult({
      module: { moduleId: join(process.cwd(), "test/a.test.ts") },
      fullName: "suite > a",
      result: () => ({ state: "passed" }),
      diagnostic: () => ({ flaky: true, duration: 12.6, retryCount: 1 }),
    });
    reporter.onTestRunEnd();
    expect(JSON.parse(await readFile(outputFile, "utf8"))).toEqual([
      {
        suite: "vitest",
        file: "test/a.test.ts",
        name: "suite > a",
        outcome: "flaky",
        durationMs: 13,
        retries: 1,
      },
    ]);
  });
});
