import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  adjustedTokens,
  barePrompt,
  createProject,
  freshInput,
  git,
  grade,
  ledgerRow,
  localDelivery,
  parseTap,
  priceBucket,
  priceWeights,
  report,
  runBareArm,
  runFactoryArm,
  splitUsage,
} from "../scripts/factory-benchmark.mjs";
import { TASKS, taskById } from "../scripts/factory-benchmark-tasks.mjs";
import { DesktopWorkflows } from "../src/application/index.js";
import {
  HostPlugins,
  migratePlugins,
  PLUGIN_MIGRATIONS,
  sqliteStore,
} from "../src/application/plugins/index.js";
import { specFileMarkdown } from "../src/contracts/index.js";
import { defaultDeps } from "../src/core/index.js";
import { factoryBuilds, factoryReviewer } from "../src/gateway/factory-builds.js";
import { estimateTurnUsage } from "../src/usage/usage-estimator.js";
import { FakeAgents } from "./fakes.ts";
import { ROSTER_REFERENCE } from "./support/roster-reference.mjs";

/** A whole Factory run with fake agents: worktrees, Git merges and the check command. */
const FACTORY_RUN_TEST_MS = 90_000;
/** Git and Node's test runner as child processes. */
const GIT_TEST_MS = 30_000;

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function scratch() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "c60-factory-benchmark-")));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  return root;
}

/** Work that meets the tally spec, to prove the hidden tests can all pass. */
const REFERENCE = {
  "src/money.js": String.raw`export function parseAmount(text) {
  if (typeof text !== "string") throw new RangeError("not an amount");
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) throw new RangeError("not an amount");
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}
export function formatAmount(cents) {
  if (!Number.isInteger(cents) || cents < 0) throw new RangeError("not cents");
  return Math.floor(cents / 100) + "." + String(cents % 100).padStart(2, "0");
}
`,
  "src/categories.js": String.raw`export function normalizeCategory(name) {
  if (typeof name !== "string") return "uncategorized";
  return name.trim().toLowerCase().replace(/\s+/g, " ") || "uncategorized";
}
`,
  "src/ledger.js": String.raw`import { normalizeCategory } from "./categories.js";
import { parseAmount } from "./money.js";
const entries = [];
function realDate(date) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [year, month, day] = date.split("-").map(Number);
  const made = new Date(Date.UTC(year, month - 1, day));
  return made.getUTCMonth() === month - 1 && made.getUTCDate() === day;
}
export function addEntry({ date, amount, category }) {
  if (!realDate(date)) throw new RangeError("not a date");
  const entry = { date, cents: parseAmount(amount), category: normalizeCategory(category) };
  entries.push(entry);
  return { ...entry };
}
export function listEntries() {
  return entries.map((entry) => ({ ...entry }));
}
export function clearEntries() {
  entries.length = 0;
}
`,
  "src/report.js": `import { normalizeCategory } from "./categories.js";
import { formatAmount, parseAmount } from "./money.js";
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export function monthlyReport(entries, month) {
  const sums = new Map();
  let total = 0;
  for (const entry of entries) {
    if (!entry.date.startsWith(month + "-")) continue;
    total += entry.cents;
    const row = sums.get(entry.category) ?? { cents: 0, count: 0 };
    sums.set(entry.category, { cents: row.cents + entry.cents, count: row.count + 1 });
  }
  const byCategory = [...sums]
    .sort(([a, x], [b, y]) => y.cents - x.cents || byName(a, b))
    .map(([category, row]) => ({ category, total: formatAmount(row.cents), count: row.count }));
  return { month, total: formatAmount(total), byCategory };
}
export function overBudget(report, budgets) {
  const limits = new Map(
    Object.entries(budgets).map(([name, amount]) => [normalizeCategory(name), parseAmount(amount)]),
  );
  return report.byCategory
    .filter((row) => limits.has(row.category) && parseAmount(row.total) > limits.get(row.category))
    .map((row) => ({
      category: row.category,
      over: formatAmount(parseAmount(row.total) - limits.get(row.category)),
    }))
    .sort((a, b) => byName(a.category, b.category));
}
`,
  "bin/tally.js": String.raw`import { readFileSync } from "node:fs";
import { addEntry, clearEntries, listEntries } from "../src/ledger.js";
import { monthlyReport } from "../src/report.js";
try {
  const [command, file, month] = process.argv.slice(2);
  if (command !== "report" || !file || !month) throw new Error("usage: report <file> <month>");
  const entries = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(entries)) throw new Error("the file is not a list of entries");
  clearEntries();
  for (const entry of entries) addEntry(entry);
  const report = monthlyReport(listEntries(), month);
  const lines = report.byCategory.map((row) => row.category + ": " + row.total + " (" + row.count + ")");
  process.stdout.write(["Total " + report.month + ": " + report.total, ...lines].join("\n") + "\n");
} catch (error) {
  process.stderr.write("tally: " + error.message + "\n");
  process.exitCode = 2;
}
`,
};

function writeReference(folder) {
  for (const [path, text] of Object.entries(REFERENCE)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
}

// `npm` may not be on a hermetic PATH; the task's own check is the same runner.
const task = { ...taskById("tally-report"), check: `"${process.execPath}" --test` };

const modules = {
  HostPlugins,
  migratePlugins,
  PLUGIN_MIGRATIONS,
  sqliteStore,
  DesktopWorkflows,
  factoryBuilds,
  factoryReviewer,
  specFileMarkdown,
  estimateTurnUsage,
  DatabaseSync: process.getBuiltinModule("node:sqlite").DatabaseSync,
};

const observed = (at, durationMs, extra = {}) => ({
  at,
  durationMs,
  model: "small",
  attribution: { surface: "workflow" },
  reported: { totalTokens: 150, inputTokens: 100, outputTokens: 50, cachedReadTokens: 40 },
  cost: { delta: 0.01, cumulative: 0.01, currency: "USD" },
  context: { snapshots: [], updatesCount: 0, usedBefore: null, usedAfter: null, compacted: false },
  observed: {},
  ...extra,
});

describe("Factory benchmark tasks", () => {
  it("declares as many hidden tests as each task has", () => {
    for (const entry of TASKS) {
      const tests =
        Object.values(entry.hidden)
          .join("\n")
          .match(/^test\(/gm) ?? [];
      expect(tests).toHaveLength(entry.hiddenTests);
    }
    expect(() => taskById("nope")).toThrow("Unknown task");
  });

  it(
    "scores the harder task's untouched project low and its reference work in full",
    async () => {
      const roster = { ...taskById("roster-plan"), check: `"${process.execPath}" --test` };
      const root = await scratch();
      const { project } = await createProject(root, roster);
      // The store as it starts already forgets everything on reset, and passes nothing else.
      expect(await grade(roster, { folder: project })).toMatchObject({ passed: 1, total: 60 });
      for (const [path, text] of Object.entries(ROSTER_REFERENCE)) {
        mkdirSync(dirname(join(project, path)), { recursive: true });
        writeFileSync(join(project, path), text);
      }
      expect(await grade(roster, { folder: project })).toEqual({ passed: 60, total: 60, score: 1 });
    },
    GIT_TEST_MS,
  );

  it(
    "scores the untouched project low and work that meets the spec in full",
    async () => {
      const root = await scratch();
      const { project } = await createProject(root, task);
      // The ledger as it starts accepts any date, so it passes the leap day test and no other.
      const before = await grade(task, { folder: project });
      expect(before).toEqual({ passed: 1, total: 25, score: 0.04 });
      writeReference(project);
      expect(await grade(task, { folder: project })).toEqual({ passed: 25, total: 25, score: 1 });
    },
    GIT_TEST_MS,
  );
});

describe("Factory benchmark delivery", () => {
  it(
    "pushes, opens, checks and squash-merges a pull request in a local repository",
    async () => {
      const root = await scratch();
      const { project, origin } = await createProject(root, task);
      const delivery = localDelivery({ origin, check: task.check, review: async () => ({}) });
      const base = await delivery.fetchFactoryBase(project, "main");
      expect(base).toBe(await git(project, "rev-parse", "main"));
      await git(project, "checkout", "--quiet", "-b", "code60/factory-one");
      writeReference(project);
      await git(project, "add", ".");
      await git(project, "commit", "--quiet", "-m", "Build");
      const head = await delivery.pushFactoryBranch(project, "code60/factory-one");
      const opened = await delivery.openFactoryPullRequest(project, {
        head: "code60/factory-one",
        base: "main",
        title: "Build",
        body: "",
      });
      expect(opened).toEqual({ repository: "benchmark/local", number: 1 });
      expect(await delivery.factoryPull(project, 1)).toMatchObject({
        state: "open",
        head,
        mergeable: "yes",
        checks: { state: "success" },
        mergeCommit: null,
      });
      const stale = await delivery.factoryMerge(project, {
        number: 1,
        head: base,
        method: "squash",
        requireChecks: true,
      });
      expect(stale).toMatchObject({ done: false, reason: expect.stringContaining("moved") });
      const merged = await delivery.factoryMerge(project, {
        number: 1,
        head,
        method: "squash",
        requireChecks: true,
      });
      expect(merged).toEqual({ done: true, uncertain: false, queued: false });
      const pull = await delivery.factoryPull(project, 1);
      expect(pull).toMatchObject({ state: "merged", head });
      expect(pull.mergeCommit).toBe(await git(origin, "rev-parse", "main"));
      expect((await delivery.factoryCommitChecks(project, pull.mergeCommit)).state).toBe("success");
      expect(await git(origin, "rev-list", "--count", "main")).toBe("2");
      await expect(delivery.factoryPull(project, 9)).rejects.toThrow("no pull request 9");
    },
    GIT_TEST_MS,
  );

  it(
    "reports failing checks and refuses to merge on them",
    async () => {
      const root = await scratch();
      const { project, origin } = await createProject(root, task);
      const delivery = localDelivery({ origin, check: task.check, review: async () => ({}) });
      await git(project, "checkout", "--quiet", "-b", "code60/factory-two");
      writeFileSync(join(project, "test/broken.test.js"), "throw new Error('broken');\n");
      await git(project, "add", ".");
      await git(project, "commit", "--quiet", "-m", "Break");
      const head = await delivery.pushFactoryBranch(project, "code60/factory-two");
      await delivery.openFactoryPullRequest(project, { head: "code60/factory-two", base: "main" });
      expect((await delivery.factoryPull(project, 1)).checks).toMatchObject({
        state: "failure",
        failed: 1,
      });
      expect(
        await delivery.factoryMerge(project, { number: 1, head, requireChecks: true }),
      ).toMatchObject({ done: false, reason: expect.stringContaining("checks") });
    },
    GIT_TEST_MS,
  );
});

describe("Factory benchmark accounting", () => {
  it("reads a TAP summary", () => {
    expect(parseTap("ok 1\n# tests 3\n# pass 2\n# fail 1\n")).toEqual({ passed: 2, failed: 1 });
    expect(parseTap("")).toEqual({ passed: 0, failed: 0 });
  });

  it("splits turns into build, review and repair", () => {
    const review = Date.parse("2026-12-17T10:10:00.000Z");
    const usage = splitUsage(
      [
        observed("2026-12-17T10:05:00.000Z", 60_000),
        observed("2026-12-17T10:11:00.000Z", 30_000, {
          attribution: { surface: "helper", helperKind: "factory-review" },
        }),
        observed("2026-12-17T10:20:00.000Z", 60_000, { cost: undefined, model: "large" }),
      ],
      review,
      estimateTurnUsage,
    );
    expect(usage.build).toMatchObject({ calls: 1, costUsd: 0.01, totalTokens: 150 });
    expect(usage.review).toMatchObject({ calls: 1, costUsd: 0.01 });
    expect(usage.repair).toMatchObject({ calls: 1, costUsd: 0, unpricedCalls: 1 });
    expect(usage.total).toMatchObject({ calls: 3, inputTokens: 300, cachedReadTokens: 120 });
    expect(usage.total.costUsd).toBeCloseTo(0.02);
    expect(usage.models).toEqual(["large", "small"]);
    // With no review, every turn is the build.
    const bare = splitUsage([observed("2026-12-17T10:20:00.000Z", 1)], null, estimateTurnUsage);
    expect(bare.build.calls).toBe(1);
    expect(bare.repair.calls).toBe(0);
  });

  it("prices tokens from a price list", () => {
    const bucket = { inputTokens: 1_000_000, outputTokens: 100_000, cachedReadTokens: 400_000 };
    const prices = { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 };
    // 600k fresh input, 400k cache reads, 100k output.
    expect(priceBucket({ ...bucket, cachedWriteTokens: 0 }, prices)).toBeCloseTo(1.14);
    // Cache reads counted apart from input are added, not taken out.
    expect(
      priceBucket({ ...bucket, inputTokens: 1_000, cachedWriteTokens: 1_000_000 }, prices),
    ).toBeCloseTo(0.001 + 0.5 + 0.04 + 1.25);
  });

  it("sends the bare agent the spec and the check command, and nothing of Code60's", () => {
    const prompt = barePrompt("# Spec\n", "npm test");
    expect(prompt).toContain("--- Spec ---\n\n# Spec");
    expect(prompt).toContain("`npm test`");
    expect(prompt).not.toMatch(/Code60|Factory/);
  });

  /** A bucket whose cache reads are counted beside its input, as the built-in agent reports. */
  const tokens = (inputTokens, cachedReadTokens, cachedWriteTokens, outputTokens) => ({
    inputTokens,
    cachedReadTokens,
    cachedWriteTokens,
    outputTokens,
    totalTokens: inputTokens + cachedReadTokens + cachedWriteTokens + outputTokens,
    costUsd: 0,
    unpricedCalls: 0,
    estimatedCalls: 0,
  });

  it("weighs each kind of token by what it costs next to fresh input", () => {
    const bucket = tokens(100, 4_000, 800, 500);
    expect(freshInput(bucket)).toBe(100);
    // Cache reads counted inside the input are taken out of it.
    expect(freshInput({ inputTokens: 1_000, cachedReadTokens: 400 })).toBe(600);
    expect(adjustedTokens(bucket)).toBe(100 + 400 + 1_000 + 2_500);
    const weights = priceWeights({ input: 2, output: 8, cacheRead: 0.2 });
    expect(weights).toEqual({ input: 1, output: 4, cacheRead: 0.1, cacheWrite: 1 });
    expect(adjustedTokens(bucket, weights)).toBe(100 + 400 + 800 + 2_000);
  });

  const row = (arm, score, cost, more = {}) =>
    ledgerRow(
      {
        arm,
        reached: "done",
        note: "",
        quality: { passed: score * 25, total: 25, score },
        elapsedMs: 1_000,
        reviews: arm === "factory" ? 2 : 0,
        repairs: arm === "factory" ? 1 : 0,
        usage:
          arm === "factory"
            ? {
                models: ["small"],
                // Cache-adjusted: 4,000 in all, as build 2,000, review 1,000 and repair 1,000.
                total: { ...tokens(100, 4_000, 800, 500), costUsd: cost },
                build: tokens(100, 4_000, 400, 200),
                review: tokens(0, 0, 0, 200),
                repair: tokens(0, 0, 400, 100),
              }
            : {
                models: ["small"],
                // Cache-adjusted: 1,000.
                total: { ...tokens(0, 1_000, 80, 160), costUsd: cost },
                build: tokens(0, 1_000, 80, 160),
                review: tokens(0, 0, 0, 0),
                repair: tokens(0, 0, 0, 0),
              },
        ...more,
      },
      { at: "2026-12-17T10:00:00.000Z", commit: "abc", dirty: false, task: "t", trial: 0 },
    );

  it("writes a ledger row and reports the two arms against each other", () => {
    expect(row("factory", 1, 0.4)).toMatchObject({
      version: 1,
      arm: "factory",
      model: "small",
      commit: "abc",
      quality: { score: 1 },
      usage: { total: { costUsd: 0.4 } },
    });
    expect(row("factory", 1, 0.4).usage.models).toBeUndefined();
    expect(report([])).toContain("empty");
    const text = report([row("factory", 1, 0.4), row("bare", 0.8, 0.1)]);
    expect(text).toContain("Task t, model small");
    expect(text).toContain("Acceptance tests passed: 100% on average");
    expect(text).toContain("output 5x, cache write 1.25x, cache read 0.1x");
    expect(text).toContain(
      "Raw tokens for each spec: 5,400 (fresh input 100, cache read 4,000, cache write 800, output 500).",
    );
    expect(text).toContain("Cache-adjusted usage for each spec: 4,000.");
    expect(text).toContain("cache-adjusted: build 50%, review 25%, repair 25%.");
    expect(text).toContain("Raw tokens: build 4,700, review 200, repair 500.");
    expect(text).toContain("Reviews for each spec: 2.0; repair rounds: 1.0");
    expect(text).toContain(
      "Factory against bare: quality +20 points, raw tokens 4.4x, cache-adjusted usage 4.0x, cost 4.0x.",
    );
    // Factory runs with the indexer are an arm of their own, set against the runs without.
    const indexed = { ...row("factory", 1, 0.2), indexer: { searches: 3 } };
    const both = report([row("factory", 1, 0.4), indexed, row("bare", 0.8, 0.1)]);
    expect(both).toContain("factory with the indexer: 1 run, 1 finished.");
    expect(both).toContain("Code searches for each spec: 3.0.");
    expect(both).toContain(
      "Indexer on against off: quality +0 points, raw tokens 1.0x, cache-adjusted usage 1.0x, cost 0.5x.",
    );
    // A price list's own ratios replace the usual ones.
    const flat = report([row("factory", 1, 0.4), row("bare", 0.8, 0.1)], {
      input: 1,
      output: 1,
      cacheRead: 1,
      cacheWrite: 1,
    });
    expect(flat).toContain("Cache-adjusted usage for each spec: 5,400.");
    expect(text).toContain("Fewer than 3 runs");
  });

  it("says when three runs of each arm still overlap, and when a cost is a lower bound", () => {
    const rows = [
      ...[1, 0.8, 0.9].map((score) => row("factory", score, 0.4)),
      ...[0.9, 0.7, 0.8].map((score) => row("bare", score, 0.1)),
    ];
    expect(report(rows)).toContain("ranges overlap");
    const apart = [
      ...[1, 1, 0.96].map((score) => row("factory", score, 0.4)),
      ...[0.5, 0.6, 0.4].map((score) => row("bare", score, 0.1)),
    ];
    expect(report(apart)).not.toMatch(/overlap|Fewer than/);
    const stopped = row("factory", 0.2, 0.4, { reached: "attention", note: "The checks failed." });
    stopped.usage.total.unpricedCalls = 2;
    stopped.usage.total.estimatedCalls = 1;
    const text = report([stopped]);
    expect(text).toContain("sized from their text");
    expect(text).toContain("Stopped (attention): The checks failed.");
    expect(text).toContain("lower bound");
    const priced = ledgerRow(
      { ...stopped, usage: { ...stopped.usage, models: [] } },
      { task: "t", prices: { input: 1, output: 1 } },
    );
    expect(priced.pricedUsd).toHaveProperty("total");
    expect(priced.model).toBeNull();
  });
});

describe("Factory benchmark arms", () => {
  /** Fake agents that leave the reference work wherever they are asked to build. */
  function fakeAgents() {
    const answer = (text) =>
      text.startsWith("You coordinate a workflow")
        ? text.includes('"point":"stage_barrier"')
          ? { kind: "stage", decision: "pass" }
          : { kind: "briefing", briefings: [] }
        : text.includes("Independently verify")
          ? {
              kind: "verdict",
              decision: "accept",
              reason: "Verified",
              // A verifier reports each check it ran; the engine then runs the saved one itself.
              checks: [{ command: task.check, passed: true, evidence: "Every test passed." }],
            }
          : { kind: "result", summary: "Built" };
    return new FakeAgents((text, session) => {
      const reply = answer(text);
      if (reply.kind === "result") writeReference(session.spec.cwd);
      session.update({ type: "message", text: JSON.stringify(reply) });
      return "end_turn";
    });
  }

  it(
    "takes an approved spec from Queued to Done on a real Factory and grades the merge",
    async () => {
      const root = await scratch();
      const agents = fakeAgents();
      const result = await runFactoryArm(modules, {
        task,
        root,
        deps: { ...defaultDeps(), agents },
        provider: "claude",
        command: ["fake-claude"],
        env: {
          ...process.env,
          XDG_CONFIG_HOME: join(root, "config"),
          XDG_STATE_HOME: join(root, "state"),
        },
        observations: [],
        timeoutMs: FACTORY_RUN_TEST_MS - 10_000,
        tickMs: 25,
        review: async () => ({ decision: "approve", summary: "It meets the spec.", findings: [] }),
      });
      expect(result.note).toBe("");
      expect(result).toMatchObject({
        arm: "factory",
        reached: "done",
        quality: { passed: 25, total: 25, score: 1 },
        reviews: 1,
        repairs: 0,
      });
      expect(result.usage.total.calls).toBe(0);
      // The merge is on the stand-in for GitHub, never in the project's own checkout.
      expect(await git(join(root, "origin.git"), "rev-list", "--count", "main")).toBe("2");
      expect(await git(join(root, "project"), "rev-list", "--count", "main")).toBe("1");
    },
    FACTORY_RUN_TEST_MS,
  );

  it(
    "gives the bare agent one turn with the spec and grades its folder",
    async () => {
      const root = await scratch();
      const agents = fakeAgents();
      const result = await runBareArm(modules, {
        task,
        root,
        deps: { agents },
        provider: "claude",
        command: ["fake-claude"],
        observations: [],
        timeoutMs: 10_000,
        tickMs: 25,
      });
      expect(result).toMatchObject({ arm: "bare", reached: "done", quality: { score: 1 } });
      expect(agents.sessions).toHaveLength(1);
      expect(agents.sessions[0].prompts[0]).toContain("REQ-5.1");
      expect(agents.sessions[0].prompts[0]).toContain("Monthly report with budgets");
      expect(agents.specs[0]).toMatchObject({ cwd: join(root, "project") });
    },
    GIT_TEST_MS,
  );
});
