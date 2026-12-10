#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CodeModeService } from "../dist/application/code-mode-service.js";
import { parseControlArgs } from "../dist/application/mcp-control.js";
import { PlanStore } from "../dist/application/plans.js";
import { planMarkdown } from "../dist/bridge/plans.js";
import * as contracts from "../dist/contracts/index.js";
import { createMcpBroker } from "../dist/gateway/mcp-broker.js";
import { scriptServerFor } from "./code-mode.mjs";
import {
  compareArms,
  comparisonCases,
  comparisonLines,
  measurementPath,
  measurementRecord,
  providerError,
  SETS,
} from "./code-mode-measure.mjs";
import { liveOptions, openLive, runPool, selectCases } from "./eval-live.mjs";
import { sumUsage, usageLine } from "./eval-support.mjs";

// Opt-in live measurement (phase 6 of ad-hoc-plans/code-mode-plan.md): does one provider do the
// same connector tasks as well, and for as few tokens, with Code Mode as with direct connectors?
// Each task runs in two arms that differ only in how the connectors reach the model. The tasks
// come in two sets: `smoke`, the four requests of the Code Mode eval, and `scenarios`, tasks of
// other shapes and a session of several turns (code-mode-scenarios.mjs). Pass `--provider <id>`
// to measure another harness, `--set <name>` to run one set, `--extra-tools <n>` to change how
// many filler tools both arms also offer, and `--record` to write the comparison (counts and
// token averages only) to evals/measurements. Other flags: see eval-live.mjs. A run is billed.

const options = liveOptions({
  "extra-tools": { type: "string", default: "40" },
  set: { type: "string", multiple: true, default: [] },
});
const unknown = options.set.filter((name) => !SETS.includes(name));
if (unknown.length)
  throw new Error(`Unknown --set ${unknown.join(", ")}. Sets: ${SETS.join(", ")}`);
const sets = options.set.length ? options.set : SETS;
const extraTools = Number(options["extra-tools"]);
if (!Number.isInteger(extraTools) || extraTools < 0 || extraTools > 400)
  throw new Error("--extra-tools must be a whole number from 0 to 400");

const root = await mkdtemp(join(tmpdir(), "code60-code-mode-measure-"));
const broker = await createMcpBroker();
let conversation = 0;
const tools = async () => {
  const plans = await PlanStore.open(join(root, String(conversation++)), "eval-chat");
  // The store's timer would hold the process open; nothing here measures plan timing.
  plans.stopTiming();
  return {
    parse: parseControlArgs,
    isControl: contracts.isMcpControlTool,
    plans,
    planMarkdown,
    activityTypes: contracts.ACTIVITY_TYPES,
  };
};
// The same wiring for both arms; a service that applies to no session hands the connectors over
// as they are, which is what a session received before Code Mode.
const arm = (applies) =>
  scriptServerFor({
    service: new CodeModeService({ applies: () => applies }),
    expose: broker.expose,
    session: () => ({
      runId: randomUUID(),
      provider: "eval",
      cwd: root,
      controls: { idle: () => true, canRestore: () => false, reconnect: async () => {} },
    }),
  });

async function measure() {
  const cases = selectCases(
    comparisonCases(
      { contracts, tools, arms: { "code-mode": arm(true), direct: arm(false) } },
      { extraTools, sets },
    ),
    options.only,
  );
  if (options["dry-run"]) {
    for (const item of cases) console.log(item.id);
    console.log(
      `\nDry run: no provider was called. A live run would make ${cases.length * options.trials} sessions and ${cases.reduce((total, item) => total + item.turns.length, 0) * options.trials} turns (cases: ${cases.length}, trials: ${options.trials}, sets: ${sets.join(", ")}, filler tools: ${extraTools}).`,
    );
    return;
  }
  const live = await openLive("code-mode-measure", options);
  if (options["list-models"]) {
    try {
      await live.listModels();
    } finally {
      await live.discard();
    }
    return;
  }
  // Trial by trial with the arms side by side, so neither arm runs wholly before the other and
  // finds the provider's prompt cache in a different state.
  const tasks = [...new Set(cases.map((item) => item.task))];
  const jobs = Array.from({ length: options.trials }, (_, trial) =>
    tasks.flatMap((task) =>
      cases.filter((item) => item.task === task).map((item) => ({ item, trial })),
    ),
  ).flat();
  const results = [];
  try {
    await runPool(jobs, options.concurrency, async ({ item, trial }, index) => {
      const result = { id: item.id, arm: item.arm, task: item.task, trial };
      try {
        const run = await live.converse(item.turns, `call-${index}`, item.tools);
        const failure = providerError(run.turns);
        if (failure) throw new Error(failure);
        Object.assign(result, {
          checks: item.grade(run.turns),
          toolCalls: run.turns.reduce((total, turn) => total + turn.tools.length, 0),
          ...run,
        });
      } catch (error) {
        result.error = error instanceof Error ? error.message : String(error);
      }
      results.push(result);
      console.log(
        JSON.stringify({
          id: result.id,
          trial,
          ...(result.error
            ? { error: result.error }
            : { failed: result.checks.filter((check) => !check.pass).map((check) => check.name) }),
        }),
      );
    });
  } finally {
    const comparison = compareArms(results);
    const models = [...new Set(results.map(({ model }) => model).filter(Boolean))];
    const usage = sumUsage(results.map((result) => result.usage ?? null));
    const record = measurementRecord({
      provider: live.provider,
      requestedModel: options.model ?? null,
      models,
      trials: options.trials,
      extraTools,
      sets,
      comparison,
      recordedAt: new Date().toISOString(),
    });
    const file = await live.finish({ ...record, usage, results });
    console.log(
      `\nProvider: ${live.provider}; model: ${models.join(", ") || "not reported"}; sets: ${sets.join(", ")}; filler tools: ${extraTools}.\n`,
    );
    for (const line of comparisonLines(comparison)) console.log(line);
    console.log(`\n${usageLine(usage)}`);
    console.log(`Private transcripts: ${file}`);
    if (options.record) {
      const path = measurementPath(live.provider, extraTools);
      const target = join(fileURLToPath(new URL("../", import.meta.url)), path);
      await mkdir(join(target, ".."), { recursive: true });
      await writeFile(target, `${JSON.stringify(record, null, 2)}\n`);
      console.log(`Measurement written: ${path}.`);
    }
  }
}

try {
  await measure();
} finally {
  await broker.close();
  await rm(root, { recursive: true, force: true });
}
