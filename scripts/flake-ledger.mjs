import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

/** Default per-test timeouts (ms) by suite, used to find tests that run close to their limit. */
export const TIMEOUTS = { vitest: 5000, playwright: 60_000 };
export const NEAR_TIMEOUT_RATIO = 0.8;

const OUTCOMES = new Set(["pass", "fail", "skip", "flaky"]);

export function parseVitestResults(json) {
  if (!Array.isArray(json)) throw new Error("Invalid Vitest results");
  return json
    .filter((entry) => OUTCOMES.has(entry?.outcome) && typeof entry.file === "string")
    .map((entry) => ({
      suite: "vitest",
      file: entry.file,
      name: String(entry.name),
      outcome: entry.outcome,
      durationMs: Number(entry.durationMs) || 0,
      retries: Number(entry.retries) || 0,
    }));
}

const PLAYWRIGHT_OUTCOMES = {
  expected: "pass",
  unexpected: "fail",
  flaky: "flaky",
  skipped: "skip",
};

/** Records from Playwright's JSON reporter, where a retried pass has status "flaky". */
export function parsePlaywrightJson(json) {
  const records = [];
  const walk = (suite, titles) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const results = test.results ?? [];
        records.push({
          suite: "playwright",
          file: String(spec.file ?? suite.file ?? ""),
          name: [...titles, spec.title].join(" > "),
          outcome: PLAYWRIGHT_OUTCOMES[test.status] ?? "skip",
          durationMs: Math.round(Number(results.at(-1)?.duration) || 0),
          retries: Math.max(0, results.length - 1),
        });
      }
    }
    for (const child of suite.suites ?? []) walk(child, [...titles, child.title]);
  };
  for (const root of json?.suites ?? []) walk(root, []);
  return records;
}

const key = (record) => `${record.suite}|${record.file}|${record.name}`;

/** A flake is a test that passed only on retry, or failed and passed on the same commit. */
export function detectFlakes(records) {
  const byTest = new Map();
  for (const record of records) {
    const entry = byTest.get(key(record)) ?? {
      suite: record.suite,
      file: record.file,
      name: record.name,
      flakyRuns: 0,
      failures: 0,
      commits: new Map(),
    };
    if (record.outcome === "flaky") entry.flakyRuns += 1;
    if (record.outcome === "fail") entry.failures += 1;
    const seen = entry.commits.get(record.commit ?? "") ?? new Set();
    seen.add(record.outcome === "flaky" ? "pass" : record.outcome);
    entry.commits.set(record.commit ?? "", seen);
    byTest.set(key(record), entry);
  }
  const flakes = [];
  for (const entry of byTest.values()) {
    const mixedCommits = [...entry.commits].filter(
      ([commit, outcomes]) => commit && outcomes.has("fail") && outcomes.has("pass"),
    );
    if (!entry.flakyRuns && !mixedCommits.length) continue;
    flakes.push({
      suite: entry.suite,
      file: entry.file,
      name: entry.name,
      flakyRuns: entry.flakyRuns,
      failures: entry.failures,
      mixedCommits: mixedCommits.length,
    });
  }
  return flakes.sort(
    (a, b) =>
      b.flakyRuns + b.mixedCommits - (a.flakyRuns + a.mixedCommits) || b.failures - a.failures,
  );
}

/** Nearest-rank percentile of a list of numbers. */
export function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

export function buildReport(records, options = {}) {
  const timeouts = options.timeouts ?? TIMEOUTS;
  const top = options.top ?? 20;
  const flakes = detectFlakes(records);
  const suites = {};
  const durations = new Map();
  for (const record of records) {
    if (!suites[record.suite])
      suites[record.suite] = {
        tests: new Set(),
        runs: 0,
        failures: 0,
        flaky: new Set(),
      };
    const suite = suites[record.suite];
    suite.tests.add(key(record));
    suite.runs += 1;
    if (record.outcome === "fail") suite.failures += 1;
    if (record.outcome === "pass" || record.outcome === "flaky") {
      const list = durations.get(key(record)) ?? {
        suite: record.suite,
        file: record.file,
        name: record.name,
        values: [],
      };
      list.values.push(record.durationMs);
      durations.set(key(record), list);
    }
  }
  for (const flake of flakes) suites[flake.suite]?.flaky.add(key(flake));
  const timing = [...durations.values()].map((entry) => {
    const p95 = percentile(entry.values, 95);
    return {
      suite: entry.suite,
      file: entry.file,
      name: entry.name,
      runs: entry.values.length,
      p50: percentile(entry.values, 50),
      p95,
      max: Math.max(...entry.values),
      ratio: p95 / (timeouts[entry.suite] ?? Number.POSITIVE_INFINITY),
    };
  });
  return {
    suites: Object.fromEntries(
      Object.entries(suites).map(([name, suite]) => [
        name,
        {
          tests: suite.tests.size,
          runs: suite.runs,
          failures: suite.failures,
          flakyTests: suite.flaky.size,
          flakeRate: suite.tests.size ? suite.flaky.size / suite.tests.size : 0,
        },
      ]),
    ),
    topFlaky: flakes.slice(0, top),
    nearTimeout: timing
      .filter((entry) => entry.ratio >= NEAR_TIMEOUT_RATIO)
      .sort((a, b) => b.ratio - a.ratio)
      .slice(0, top),
    slowest: [...timing].sort((a, b) => b.p95 - a.p95).slice(0, top),
  };
}

const cell = (text) =>
  String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("|", "\\|");

export function renderReport(report) {
  const lines = ["## Flake report", ""];
  lines.push(
    "| Suite | Tests | Runs | Failures | Flaky tests | Flake rate |",
    "| --- | --- | --- | --- | --- | --- |",
  );
  for (const [name, s] of Object.entries(report.suites))
    lines.push(
      `| ${cell(name)} | ${s.tests} | ${s.runs} | ${s.failures} | ${s.flakyTests} | ${(s.flakeRate * 100).toFixed(2)}% |`,
    );
  lines.push("", "### Top flaky tests", "");
  if (!report.topFlaky.length) lines.push("None recorded.");
  else {
    lines.push(
      "| Test | Retried passes | Fail and pass on one commit | Failures |",
      "| --- | --- | --- | --- |",
    );
    for (const f of report.topFlaky)
      lines.push(
        `| ${cell(`${f.file}: ${f.name}`)} | ${f.flakyRuns} | ${f.mixedCommits} | ${f.failures} |`,
      );
  }
  lines.push(
    "",
    `### Tests whose p95 is within ${Math.round((1 - NEAR_TIMEOUT_RATIO) * 100)}% of their timeout`,
    "",
  );
  if (!report.nearTimeout.length) lines.push("None recorded.");
  else {
    lines.push(
      "| Test | p50 ms | p95 ms | Max ms | p95 / timeout |",
      "| --- | --- | --- | --- | --- |",
    );
    for (const t of report.nearTimeout)
      lines.push(
        `| ${cell(`${t.file}: ${t.name}`)} | ${t.p50} | ${t.p95} | ${t.max} | ${(t.ratio * 100).toFixed(0)}% |`,
      );
  }
  lines.push(
    "",
    "### Slowest tests (p95)",
    "",
    "| Test | p50 ms | p95 ms | Max ms |",
    "| --- | --- | --- | --- |",
  );
  for (const t of report.slowest)
    lines.push(`| ${cell(`${t.file}: ${t.name}`)} | ${t.p50} | ${t.p95} | ${t.max} |`);
  return `${lines.join("\n")}\n`;
}

/** Short per-job summary: only what needs attention (failures and retried passes). */
export function renderSummary(records) {
  const flaky = records.filter((record) => record.outcome === "flaky");
  const failed = records.filter((record) => record.outcome === "fail");
  const lines = [`### Test results (${records.length} tests)`, ""];
  if (!flaky.length && !failed.length) lines.push("No failures and no retried passes.");
  if (flaky.length) {
    lines.push("**Flaky: passed only on retry. These are not clean passes.**", "");
    for (const record of flaky) lines.push(`- ${cell(`${record.file}: ${record.name}`)}`);
    lines.push("");
  }
  if (failed.length) {
    lines.push("**Failed**", "");
    for (const record of failed) lines.push(`- ${cell(`${record.file}: ${record.name}`)}`);
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

const FILES = { "vitest-results.json": parseVitestResults, "playwright.json": parsePlaywrightJson };

/** Records from every known results file in one directory (no recursion). */
export function readDirectory(directory) {
  const records = [];
  for (const [name, parse] of Object.entries(FILES)) {
    const path = join(directory, name);
    if (existsSync(path)) records.push(...parse(JSON.parse(readFileSync(path, "utf8"))));
  }
  return records;
}

function* directories(root) {
  yield root;
  for (const entry of readdirSync(root))
    if (statSync(join(root, entry)).isDirectory()) yield* directories(join(root, entry));
}

const META_KEYS = ["runId", "attempt", "commit", "os", "at"];

/**
 * The operating system a job's artifact came from. Artifacts named after a macOS or Windows
 * runner, and the older reports-native-* ones from macOS, say so; everything else ran on Linux.
 */
export function jobOs(job) {
  if (job.includes("windows")) return "windows";
  if (job.includes("macos") || job.startsWith("reports-native")) return "macos";
  return "linux";
}

/** Ledger lines for every results file under `root`; the artifact directory names the job. */
export function collect(root, meta) {
  const base = { ...Object.fromEntries(META_KEYS.map((name) => [name, meta?.[name]])) };
  if (!/^[0-9a-f]{40}$/.test(String(base.commit)))
    throw new Error("collect needs a 40-character commit");
  const lines = [];
  for (const directory of directories(root)) {
    const records = readDirectory(directory);
    const job = directory === root ? "" : directory.slice(root.length + 1).split(sep)[0];
    const os = base.os ?? jobOs(job);
    for (const record of records) lines.push(JSON.stringify({ ...record, ...base, os, job }));
  }
  return lines;
}

export function readLedger(paths, since) {
  const records = [];
  for (const path of paths)
    for (const line of readFileSync(path, "utf8").split("\n").filter(Boolean)) {
      const record = JSON.parse(line);
      if (!since || (record.at && Date.parse(record.at) >= since)) records.push(record);
    }
  return records;
}

function option(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function main(args) {
  const [command, ...rest] = args;
  if (command === "summarize") {
    const text = renderSummary(
      readDirectory(resolve(option(rest, "--dir") ?? "test-results/reports")),
    );
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
    else process.stdout.write(text);
  } else if (command === "collect") {
    const lines = collect(resolve(option(rest, "--dir")), JSON.parse(option(rest, "--meta")));
    if (lines.length) appendFileSync(resolve(option(rest, "--out")), `${lines.join("\n")}\n`);
  } else if (command === "report") {
    const days = Number(option(rest, "--days") ?? 0);
    const ledgers = rest.filter(
      (arg, i) => !arg.startsWith("--") && !rest[i - 1]?.startsWith("--"),
    );
    const records = readLedger(
      ledgers.map((path) => resolve(path)),
      days ? Date.now() - days * 864e5 : 0,
    );
    const text = renderReport(buildReport(records));
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
    process.stdout.write(text);
  } else throw new Error("Use flake-ledger.mjs summarize|collect|report");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "flake-ledger failed");
    process.exitCode = 1;
  }
}
