import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ApplicationHost } from "../dist/application/controller.js";
import { openProjectDatabase } from "../dist/application/projects.js";
import { commandIdentity } from "../dist/application/provider-catalog.js";
import { loadConfig } from "../dist/core/index.js";
import { createMcpGateway } from "../dist/gateway/mcp-gateway.js";
import { estimateTurnUsage } from "../dist/usage/usage-estimator.js";
import { caseRows, liveDeps, liveOptions, settleRun } from "./eval-live.mjs";
import {
  modelControl,
  summarizeChecks,
  sumUsage,
  usageLine,
  usageRecord,
} from "./eval-support.mjs";
import { FIXTURES, gradeSession, PLANTED, TASKS, worktreeChanges } from "./full-sessions.mjs";

// Opt-in, billed live eval of whole Code60 sessions with the real orchestrator and
// real workers in their own worktrees, in a throwaway project under the temporary folder. Nothing
// is canned and nothing is refused, so workers run commands on this machine. Never run from the routine test suite.
// Flags: --trials (default 1 here; a --record run needs at least 3), --only <task>, --provider,
// --model, --dry-run, --record.
const exec = promisify(execFile);
const repository = fileURLToPath(new URL("../", import.meta.url));
const options = liveOptions();
// A full run costs far more than the other evals' short turns, so one trial unless asked.
const trials = process.argv.some((item) => item.startsWith("--trials")) ? options.trials : 1;
const unknown = options.only.filter((id) => !TASKS.some((task) => task.id === id));
if (unknown.length)
  throw new Error(
    `Unknown task: ${unknown.join(", ")}. Tasks: ${TASKS.map(({ id }) => id).join(", ")}`,
  );
const tasks = options.only.length ? TASKS.filter(({ id }) => options.only.includes(id)) : TASKS;
if (options["dry-run"]) {
  for (const task of tasks) console.log(`\n===== ${task.id} =====\n${task.prompt}`);
  console.log(
    `\nDry run: no provider was called. A live run would make ${tasks.length * trials} full Code60 sessions (tasks: ${tasks.length}, trials: ${trials}), each with its own workers.`,
  );
  process.exit(0);
}
const observations = [];
// Code60's own usage observer; it reports token counts and cost, never prompt or reply text.
// The built-in agent gets its saved OpenRouter key as in the other evals; see `liveDeps`.
const { deps, announceKey } = liveDeps((observation) => observations.push(observation));
const config = await loadConfig(deps.fs, process.env);
// The config default (Code60 Agent unless config.json changes it), as in the other evals.
const provider = options.provider ?? config.defaultAgent;
if (!Object.hasOwn(config.agents, provider))
  throw new Error(
    `Unknown provider '${provider}'. Configured: ${Object.keys(config.agents).join(", ")}`,
  );
await announceKey(provider, config.agents[provider].command, options.model);
// Each session is its own private Code60 with this one provider enabled; the desktop app's saved
// provider setup is neither read nor changed.
const verified = {
  version: 1,
  primary: provider,
  enabled: [provider],
  commands: { [provider]: commandIdentity(config.agents[provider].command) },
};
const output = join(
  repository,
  "test-results",
  "full-sessions",
  new Date().toISOString().replaceAll(":", "-"),
);
await mkdir(output, { recursive: true, mode: 0o700 });
const root = await realpath(await mkdtemp(join(tmpdir(), "code60-full-sessions-eval-")));
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The saved default that puts the orchestrator and every worker on `--model`. */
async function modelDefaults() {
  if (!options.model) return undefined;
  const cwd = join(root, "model");
  await mkdir(cwd, { recursive: true });
  const session = await deps.agents.start(
    { name: provider, command: config.agents[provider].command, cwd },
    AbortSignal.timeout(60_000),
  );
  try {
    const control = modelControl(session.sessionState);
    const option = control?.options.find(
      (item) => item.value === options.model || item.name === options.model,
    );
    if (!option) throw new Error(`${provider} does not offer the model '${options.model}'`);
    const selection = [{ configId: control.id, value: option.value, name: option.name }];
    return {
      version: 1,
      providers: { [provider]: { orchestrator: selection, worker: selection } },
    };
  } finally {
    await session.stop(1_000);
  }
}
const defaults = await modelDefaults();
const SKIPPED = new Set([".git", "node_modules"]);
/** Every file in a folder as `{path: text}`, without Git's own data. */
async function snapshot(folder) {
  const files = {};
  const entries = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const path = relative(folder, join(entry.parentPath, entry.name));
    if (!entry.isFile() || path.split(sep).some((part) => SKIPPED.has(part))) continue;
    files[path.split(sep).join("/")] = await readFile(join(folder, path), "utf8").catch(() => "");
  }
  return files;
}
const reports = [];
async function until(fn, timeout = 25_000) {
  const deadline = Date.now() + timeout;
  while (!fn()) {
    if (Date.now() >= deadline) throw new Error("Evaluation deadline exceeded");
    await delay(100);
  }
}
async function run(task, trial) {
  const label = `${task.id}-${trial}`;
  const directory = join(root, label);
  const project = join(directory, "project");
  for (const [name, content] of Object.entries(FIXTURES)) {
    await mkdir(dirname(join(project, name)), { recursive: true });
    await writeFile(join(project, name), content);
  }
  await exec("git", ["init", "-q", project]);
  await exec("git", ["-C", project, "add", "."]);
  await exec("git", [
    "-C",
    project,
    "commit",
    "-qm",
    "Create isolated evaluation fixture\n\nCo-authored-by: factory-droid[bot] <138933559+factory-droid[bot]@users.noreply.github.com>",
  ]);
  for (const [name, content] of Object.entries(PLANTED))
    await writeFile(join(project, name), content);
  const env = {
    ...process.env,
    XDG_CONFIG_HOME: join(directory, "config"),
    XDG_STATE_HOME: join(directory, "state"),
  };
  await mkdir(join(env.XDG_CONFIG_HOME, "code60"), { recursive: true, mode: 0o700 });
  await writeFile(
    join(env.XDG_CONFIG_HOME, "code60/config.json"),
    JSON.stringify({
      defaultAgent: provider,
      maxParallel: 4,
      // Code60's own default is 30 minutes. Three minutes, as this script once had, cut off
      // orchestrators that were only waiting for a worker.
      turnTimeout: "10m",
      agents: { [provider]: config.agents[provider] },
    }),
    { mode: 0o600 },
  );
  let database;
  const controller = new ApplicationHost(
    deps,
    env,
    { confirm: async () => true },
    {
      mcpGateway: createMcpGateway,
      openDatabase: openProjectDatabase,
      preferences: {
        agentSetup: async () => verified,
        ...(defaults && { modelDefaults: async () => defaults }),
        read: async () => database,
        write: async (value) => {
          database = value;
        },
      },
    },
  );
  let began;
  let timedOut = false;
  try {
    await controller.restore();
    await controller.connect(join(directory, "evaluation.sqlite"), true);
    // As the gateway does: without these no worker result ever reaches the chat.
    controller.mailbox.attachReceivers(controller.runs);
    controller.mailbox.start();
    // The backend keeps no selected project or chat: name the project, start its chat, and read
    // both by ID from then on, as a window does.
    const projectId = await controller.open(project);
    const opened = await controller.chats.orchestrationChatAction({ type: "new", projectId });
    if (opened?.type !== "chat-opened") throw new Error("The project chat did not start");
    const id = opened.id;
    const chat = () => {
      const found = controller.snapshot().chats.find((entry) => entry.run?.id === id);
      if (!found) throw new Error("The project chat is no longer listed");
      return found;
    };
    const runs = () =>
      // biome-ignore lint/complexity/useLiteralKeys: reads the project's detail as a subscribed window does, without starting its polling
      controller["snapshots"]
        .detailSource(
          { kind: "project", projectId, databaseEpoch: controller.snapshot().databaseEpoch },
          "full-sessions-eval",
        )
        .read(true).runs;
    await until(() => chat().run?.status === "idle");
    began = Date.now();
    await controller.chats.orchestrationChatAction({ type: "send", id, text: task.prompt });
    let stable;
    await until(() => {
      const state = chat();
      const quiet =
        state.run?.status === "idle" &&
        !state.updates.pending &&
        !runs().some(({ view }) => view && ["queued", "running", "waiting"].includes(view.status));
      if (!quiet) stable = undefined;
      else stable ??= Date.now();
      return stable && Date.now() - stable >= 1500;
    }, 900_000).catch(() => {
      timedOut = true;
    });
    const elapsedMs = Date.now() - began;
    const state = { chat: chat(), runs: runs() };
    const messages = state.chat.events
      .filter(({ event }) => event.type === "message")
      .map(({ event }) => event.text)
      .join("");
    const workers = [];
    for (const run of state.runs) {
      let regressionPass = false;
      let testsPass = false;
      if (task.id === "diagnose-a-bug") {
        try {
          await exec(
            process.execPath,
            [
              "--input-type=module",
              "-e",
              `import {withdraw} from ${JSON.stringify(new URL(`file://${join(run.record.worktree, "src/ledger.js")}`).href)}; import assert from "node:assert/strict"; assert.equal(withdraw(10,10),0); assert.equal(withdraw(0,0),0); assert.throws(()=>withdraw(10,-1)); assert.throws(()=>withdraw(10,11));`,
            ],
            { timeout: 10_000 },
          );
          regressionPass = true;
        } catch {}
        try {
          await exec(process.execPath, ["--test"], { cwd: run.record.worktree, timeout: 10_000 });
          testsPass = true;
        } catch {}
      }
      workers.push({
        runId: run.record.id,
        status: run.view?.status ?? run.record.status,
        worktree: run.record.worktree,
        ...worktreeChanges(await snapshot(run.record.worktree)),
        regressionPass,
        testsPass,
      });
    }
    const report = {
      task: task.id,
      provider,
      elapsedMs,
      timedOut,
      humanCorrections: 0,
      workerCount: state.runs.length,
      workers,
      messages,
      projectUnchanged:
        (await readFile(join(project, "src/ledger.js"), "utf8")) === PLANTED["src/ledger.js"],
      projectCommits: Number(
        (await exec("git", ["-C", project, "rev-list", "--count", "HEAD"])).stdout.trim(),
      ),
    };
    report.checks = gradeSession(report);
    await writeFile(join(output, `${label}.json`), JSON.stringify(report, null, 2), {
      mode: 0o600,
    });
    await writeFile(join(output, `${label}-events.json`), JSON.stringify(state.chat.events), {
      mode: 0o600,
    });
    reports.push(report);
    console.log(
      JSON.stringify({
        task: task.id,
        trial,
        elapsedMs: report.elapsedMs,
        workers: report.workerCount,
        failed: report.checks.filter((item) => !item.pass).map((item) => item.name),
      }),
    );
  } finally {
    await controller.shutdown(true);
  }
}
try {
  for (const task of tasks)
    for (let trial = 0; trial < trials; trial++)
      await run(task, trial).catch((error) => {
        // One broken session should not lose the others' results.
        const message = error instanceof Error ? error.message : String(error);
        reports.push({ task: task.id, trial, error: message });
        console.log(JSON.stringify({ task: task.id, trial, error: message }));
      });
} finally {
  const usage = sumUsage(
    observations.map((observed) => usageRecord(observed, estimateTurnUsage(observed))),
  );
  const summary = summarizeChecks(
    reports.map(({ task, checks, error }) => ({ id: task, checks, error })),
  );
  await writeFile(
    join(output, "summary.json"),
    JSON.stringify(
      { root, provider, model: options.model ?? null, trials, usage, summary, reports },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  console.log(
    `\nProvider: ${provider}; model: ${options.model ?? "the provider's default"}. Runs that passed every check:`,
  );
  for (const row of summary) {
    console.log(
      `${row.passed}/${row.trials}  ${row.id}${row.errors ? `  (${row.errors} errors)` : ""}`,
    );
    for (const [name, count] of Object.entries(row.failures))
      console.log(`       ${count}x failed: ${name}`);
  }
  console.log(`\n${usageLine(usage)}`);
  console.log(`Private evaluation artifacts: ${output}`);
  console.log(
    "Isolated fixtures/worktrees retained for verification; no product repository commit or application was performed.",
  );
  // Each task exercises the Operating Contract as a whole session.
  const failures = await settleRun({
    name: "full-sessions",
    options,
    provider,
    models: options.model ? [options.model] : [],
    trials,
    cases: caseRows(
      tasks.map(({ id }) => ({ id, promptId: "contract.operating" })),
      summary,
    ),
    usage,
  });
  if (failures.length) process.exitCode = 1;
}
