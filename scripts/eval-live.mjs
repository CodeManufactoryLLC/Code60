import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { defaultDeps, loadConfig } from "../dist/core/index.js";
import { estimateTurnUsage } from "../dist/core/usage-estimator.js";
import {
  modelChange,
  modelControl,
  summarizeChecks,
  sumUsage,
  usageLine,
  usageRecord,
} from "./eval-support.mjs";

// Shared live runner for the opt-in, billed prompt evals. Never used by the routine test suite.
// Common flags: [--dry-run] [--trials 3] [--only <case id>] [--provider <name>]
//               [--model <value>] [--list-models] [--concurrency 4]
// Pin --model for results you intend to compare: a provider default can change between runs.

const CALL_TIMEOUT_MS = 90_000;

export function liveOptions() {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean", default: false },
      trials: { type: "string", default: "3" },
      only: { type: "string", multiple: true, default: [] },
      provider: { type: "string" },
      model: { type: "string" },
      "list-models": { type: "boolean", default: false },
      concurrency: { type: "string", default: "4" },
    },
  });
  const count = (name, max) => {
    const value = Number(values[name]);
    if (!Number.isInteger(value) || value < 1 || value > max)
      throw new Error(`--${name} must be a whole number from 1 to ${max}`);
    return value;
  };
  return { ...values, trials: count("trials", 20), concurrency: count("concurrency", 8) };
}

/** The cases named by --only, or all of them. */
export function selectCases(all, only) {
  const unknown = only.filter((id) => !all.some((item) => item.id === id));
  if (unknown.length)
    throw new Error(
      `Unknown case: ${unknown.join(", ")}. Cases: ${all.map(({ id }) => id).join(", ")}`,
    );
  return only.length ? all.filter(({ id }) => only.includes(id)) : all;
}

/** Opens the provider for one eval run. `name` labels its results folder under test-results. */
export async function openLive(name, options) {
  const turns = new Map();
  // Code60's own usage observer; it reports token counts and cost, never prompt or reply text.
  const deps = defaultDeps(undefined, (observation) =>
    turns.set(observation.sessionId, observation),
  );
  const config = await loadConfig(deps.fs, process.env);
  // The config default (Code60 Agent unless config.json changes it), not the desktop setup file.
  const provider = options.provider ?? config.defaultAgent;
  const agent = Object.hasOwn(config.agents, provider) ? config.agents[provider] : null;
  if (!agent)
    throw new Error(
      `Unknown provider '${provider}'. Configured: ${Object.keys(config.agents).join(", ")}`,
    );
  const root = await mkdtemp(join(tmpdir(), `code60-${name}-`));
  const start = async (label, signal) => {
    const cwd = join(root, label);
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    return deps.agents.start({ name: provider, command: agent.command, cwd }, signal);
  };

  return {
    provider,
    /** Opens a session and sends no prompt, so the provider is not asked to generate anything. */
    async listModels() {
      const session = await start("list-models", AbortSignal.timeout(CALL_TIMEOUT_MS));
      try {
        const control = modelControl(session.sessionState);
        if (!control) console.log(`${provider} offers no model choice.`);
        else
          for (const { value, name: label } of control.options)
            console.log(`${value === control.currentValue ? "*" : " "} ${value}  (${label})`);
      } finally {
        await session.stop(1_000);
      }
    },
    /** One isolated helper turn with every permission denied, like Code60's own helper prompts. */
    async ask(text, label) {
      const timeout = AbortSignal.timeout(CALL_TIMEOUT_MS);
      const session = await start(label, timeout);
      let reply = "";
      let toolCalls = 0;
      let onAbort = () => {};
      const dispose = session.onUpdate((update) => {
        if (update.type === "message") reply += update.text;
        if (update.type === "toolCall" && update.status === "pending") toolCalls += 1;
      });
      try {
        session.onPermission(async () => "deny");
        if (options.model) await session.setMode(modelChange(session.sessionState, options.model));
        // What the session reports after any change; "default" means the provider chose.
        const model = session.sessionState?.model?.id ?? null;
        const aborted = new Promise((_, reject) => {
          onAbort = () => reject(new Error("The call timed out"));
          timeout.addEventListener("abort", onAbort, { once: true });
          if (timeout.aborted) onAbort();
        });
        const stopReason = await Promise.race([
          session.prompt(text),
          aborted,
          session.exited.then(() => {
            throw new Error("The agent exited before replying");
          }),
        ]);
        if (stopReason !== "end_turn") throw new Error(`The turn ended with ${stopReason}`);
        const observed = turns.get(session.sessionId);
        const usage = observed ? usageRecord(observed, estimateTurnUsage(observed)) : null;
        return { reply, toolCalls, model, usage };
      } finally {
        dispose();
        timeout.removeEventListener("abort", onAbort);
        turns.delete(session.sessionId);
        await session.stop(1_000);
      }
    },
    /** Writes private results and removes the temporary session folders. Returns the file path. */
    async finish(report) {
      await rm(root, { recursive: true, force: true });
      const output = join(
        fileURLToPath(new URL("../", import.meta.url)),
        "test-results",
        name,
        new Date().toISOString().replaceAll(":", "-"),
      );
      await mkdir(output, { recursive: true, mode: 0o700 });
      const file = join(output, "results.json");
      await writeFile(file, JSON.stringify(report, null, 2), { mode: 0o600 });
      return file;
    },
    async discard() {
      await rm(root, { recursive: true, force: true });
    },
  };
}

/** Runs `run(job, index)` over the jobs, a few at a time. `run` must not throw. */
export async function runPool(jobs, concurrency, run) {
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const index = next++;
      await run(jobs[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
}

/**
 * A whole eval whose cases are `{id, promptId, prompt, grade(reply, call) -> checks}`: one helper
 * call per case and trial, each reply graded by code. Exits 1 when any trial fails a check.
 * @param name labels the results folder under test-results
 */
export async function runCheckedEval(name, allCases) {
  const options = liveOptions();
  const cases = selectCases(allCases, options.only);
  const calls = cases.length * options.trials;
  if (options["dry-run"]) {
    for (const item of cases) console.log(`\n===== ${item.id} =====\n${item.prompt}`);
    console.log(
      `\nDry run: no provider was called. A live run would make ${calls} helper calls (cases: ${cases.length}, trials: ${options.trials}).`,
    );
    return;
  }
  const live = await openLive(name, options);
  if (options["list-models"]) {
    try {
      await live.listModels();
    } finally {
      await live.discard();
    }
    return;
  }
  const jobs = cases.flatMap((item) =>
    Array.from({ length: options.trials }, (_, trial) => ({ item, trial })),
  );
  const results = [];
  try {
    await runPool(jobs, options.concurrency, async ({ item, trial }, index) => {
      const result = { id: item.id, promptId: item.promptId, trial };
      try {
        const { reply, ...call } = await live.ask(item.prompt, `call-${index}`);
        Object.assign(result, { checks: item.grade(reply, call), ...call, reply });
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
            : { failed: result.checks.filter((item) => !item.pass).map((item) => item.name) }),
        }),
      );
    });
  } finally {
    const summary = summarizeChecks(results);
    const models = [...new Set(results.map(({ model }) => model).filter(Boolean))];
    const usage = sumUsage(results.map((result) => result.usage ?? null));
    const file = await live.finish({
      provider: live.provider,
      requestedModel: options.model ?? null,
      models,
      trials: options.trials,
      usage,
      summary,
      results,
    });
    console.log(
      `\nProvider: ${live.provider}; model: ${models.join(", ") || "not reported"}. Trials that passed every check:`,
    );
    for (const row of summary) {
      console.log(
        `${row.passed}/${row.trials}${row.errors ? ` (${row.errors} failed to run)` : ""}  ${row.id}`,
      );
      for (const [check, count] of Object.entries(row.failures))
        console.log(`       ${count}x failed: ${check}`);
    }
    console.log(`\n${usageLine(usage)}`);
    console.log(`Private transcripts: ${file}`);
    if (
      summary.some((row) => row.passed < row.trials || row.trials === 0) ||
      summary.length < cases.length
    )
      process.exitCode = 1;
  }
}
