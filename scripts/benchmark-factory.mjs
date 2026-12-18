#!/usr/bin/env node
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { modelChange } from "./eval-support.mjs";
import {
  git,
  ledgerRow,
  priceBucket,
  priceWeights,
  report,
  runBareArm,
  runFactoryArm,
  splitUsage,
} from "./factory-benchmark.mjs";
import { TASKS, taskById } from "./factory-benchmark-tasks.mjs";

// Opt-in, billed benchmark of the Factory against the bare provider: see factory-benchmark.mjs.
// Each run is a whole build of one spec, so agents run commands on this machine, in a throwaway
// project under the temporary folder. Never run from the routine test suite.
//
//   --report                 print the ledger's comparison and exit; nothing is billed
//   --dry-run                print what a live run would do; nothing is billed
//   --arm factory|bare|both  which arms to run (both)
//   --task <id>              one task (every task)
//   --trials <n>             runs of each arm of each task (1)
//   --provider <id>          the provider every turn runs with (Code60's configured default)
//   --model <name>           the model every session is set to (the provider's default)
//   --budget-usd <n>         stop once this much is spent (5)
//   --prices in,out,read,write  USD for each million tokens, for a provider that reports no cost
//   --timeout-minutes <n>    the longest one run may take (45)
//   --indexer                give Factory agents Code60's code search tools (off); the bare arm
//                            never has them
//   --models <folder>        the embedding models the indexer loads (models/ in this checkout)
//   --keep                   keep each run's project and repositories for a look afterwards
const repository = fileURLToPath(new URL("../", import.meta.url));
const { values: options } = parseArgs({
  options: {
    report: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
    arm: { type: "string", default: "both" },
    task: { type: "string" },
    trials: { type: "string", default: "1" },
    provider: { type: "string" },
    model: { type: "string" },
    "budget-usd": { type: "string", default: "5" },
    prices: { type: "string" },
    "timeout-minutes": { type: "string", default: "45" },
    ledger: { type: "string", default: join(repository, "evals", "benchmarks", "factory.jsonl") },
    indexer: { type: "boolean", default: false },
    models: { type: "string", default: join(repository, "models") },
    keep: { type: "boolean", default: false },
  },
});

const ledgerRows = async () =>
  (await readFile(options.ledger, "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

const number = (name, min, max) => {
  const value = Number(options[name]);
  if (!Number.isFinite(value) || value < min || value > max)
    throw new Error(`--${name} must be a number from ${min} to ${max}`);
  return value;
};
const arms = { both: ["factory", "bare"], factory: ["factory"], bare: ["bare"] }[options.arm];
if (!arms) throw new Error("--arm must be factory, bare or both");
const tasks = options.task ? [taskById(options.task)] : TASKS;
const trials = Math.round(number("trials", 1, 20));
const budget = number("budget-usd", 0.01, 10_000);
const timeoutMs = number("timeout-minutes", 1, 600) * 60_000;
let prices;
if (options.prices) {
  const [input, output, cacheRead, cacheWrite] = options.prices.split(",").map(Number);
  if (![input, output].every(Number.isFinite))
    throw new Error("--prices needs at least input,output in USD for each million tokens");
  prices = {
    input,
    output,
    ...(Number.isFinite(cacheRead) ? { cacheRead } : {}),
    ...(Number.isFinite(cacheWrite) ? { cacheWrite } : {}),
  };
}
const weights = prices ? priceWeights(prices) : undefined;
if (options.report) {
  console.log(report(await ledgerRows(), weights));
  process.exit(0);
}
const runs = tasks.length * arms.length * trials;
if (options["dry-run"]) {
  for (const task of tasks)
    console.log(
      `${task.id}: "${task.spec.title}", ${task.spec.plan.stages.length} stages, ${task.spec.plan.stages.flatMap((stage) => stage.tasks).length} tasks, ${task.hiddenTests} hidden acceptance tests, check \`${task.check}\`.`,
    );
  console.log(
    `\nDry run: no provider was called. A live run would make ${runs} ${runs === 1 ? "build" : "builds"} (tasks: ${tasks.length}, arms: ${arms.join(" and ")}, trials: ${trials}) and stop at $${budget}.`,
  );
  process.exit(0);
}

const [
  core,
  application,
  plugins,
  runtime,
  builtIn,
  gateway,
  contracts,
  estimator,
  platform,
  codebase,
  broker,
] = await Promise.all(
  [
    "core/index.js",
    "application/index.js",
    "application/plugins/index.js",
    "application/provider-runtime.js",
    "application/code60-provider.js",
    "gateway/factory-builds.js",
    "contracts/index.js",
    "usage/usage-estimator.js",
    "platform/index.js",
    "application/codebase-service.js",
    "gateway/mcp-broker.js",
  ].map((path) => import(new URL(`../dist/${path}`, import.meta.url).href)),
);
const modules = {
  HostPlugins: plugins.HostPlugins,
  migratePlugins: plugins.migratePlugins,
  PLUGIN_MIGRATIONS: plugins.PLUGIN_MIGRATIONS,
  sqliteStore: plugins.sqliteStore,
  DesktopWorkflows: application.DesktopWorkflows,
  factoryBuilds: gateway.factoryBuilds,
  factoryReviewer: gateway.factoryReviewer,
  specFileMarkdown: contracts.specFileMarkdown,
  estimateTurnUsage: estimator.estimateTurnUsage,
  DatabaseSync: process.getBuiltinModule("node:sqlite").DatabaseSync,
};

const observations = [];
// Code60's own usage observer; it reports token counts and cost, never prompt or reply text.
const deps = core.defaultDeps(undefined, (observation) => observations.push(observation));
const config = await core.loadConfig(deps.fs, process.env);
const provider = options.provider ?? config.defaultAgent;
if (!Object.hasOwn(config.agents, provider))
  throw new Error(
    `Unknown provider '${provider}'. Configured: ${Object.keys(config.agents).join(", ")}`,
  );
const command = config.agents[provider].command;
// As the gateway starts providers: its managed installs, and the built-in agent's OpenRouter key
// from the environment or the keychain, handed to that agent alone.
const environment = { ...process.env };
const credentials = platform.nativeCredentialStore(environment);
const started = runtime.providerAgents(
  deps.agents,
  environment,
  builtIn.openRouterKeyStore(credentials, builtIn.takeEnvironmentKey(environment)),
);
// The temporary folder of the run in progress. Every agent process gets it as its TMPDIR, inside
// the run's own folder: the first live run's worker ran `rm -rf "$TMPDIR"` on the inherited one,
// which was this machine's real temporary folder and an ancestor of everything the run had.
let runTemporary;
const ownTemporary = (spec) => {
  if (!runTemporary) return spec;
  const inherited =
    spec.env ?? Object.fromEntries(Object.entries(environment).filter(([, value]) => value));
  return {
    ...spec,
    env: { ...inherited, TMPDIR: runTemporary, TMP: runTemporary, TEMP: runTemporary },
  };
};
// Every session of both arms, the reviewer's included, is set to --model before its first turn.
const agents = {
  start: async (spec, signal) => {
    const session = await started.start(ownTemporary(spec), signal);
    if (options.model) {
      try {
        await session.setMode(modelChange(session.sessionState, options.model));
      } catch (error) {
        await session.stop(1_000).catch(() => {});
        throw error;
      }
    }
    return session;
  },
  ...(started.restore
    ? { restore: (spec, id, signal) => started.restore(ownTemporary(spec), id, signal) }
    : {}),
};

const spent = () => {
  const { total } = splitUsage(observations, null, estimator.estimateTurnUsage);
  return prices ? priceBucket(total, prices) : total.costUsd;
};
const commit = await git(repository, "rev-parse", "HEAD");
const dirty = (await git(repository, "status", "--porcelain")) !== "";
const root = await realpath(await mkdtemp(join(tmpdir(), "code60-factory-benchmark-")));
await mkdir(dirname(options.ledger), { recursive: true });
console.log(
  `Provider: ${provider}; model: ${options.model ?? "the provider's default"}. ${runs} ${runs === 1 ? "build" : "builds"}, stopping at $${budget}.`,
);
// Code60's indexer, as the gateway gives it to workflow agents: the read-only code search server,
// bound to the run's project and reached through the capability broker. `searches` counts the
// calls agents made, so a run shows whether the tools were used and not only offered.
let searches = 0;
const mcp = options.indexer ? await broker.createMcpBroker() : undefined;
const index = mcp
  ? new codebase.CodebaseIndexService(join(root, "codebase-index"), options.models, deps.git)
  : undefined;
const codebaseTools = index && {
  sessionResources: (path) =>
    index.sessionResources(path, (input) =>
      mcp.expose({
        ...input,
        call: (...call) => {
          searches += 1;
          return input.call(...call);
        },
      }),
    ),
  trackRepository: (path) => index.trackRepository(path),
};
let failed = false;
try {
  everyRun: for (const task of tasks)
    for (let trial = 0; trial < trials; trial++)
      for (const arm of arms) {
        if (spent() >= budget) {
          console.log(`Stopped: $${spent().toFixed(2)} spent of the $${budget} budget.`);
          break everyRun;
        }
        const folder = join(root, `${task.id}-${arm}-${trial}-${Date.now()}`);
        runTemporary = join(folder, "tmp");
        await mkdir(runTemporary, { recursive: true, mode: 0o700 });
        const context = {
          task,
          root: folder,
          deps: { ...deps, agents },
          provider,
          command,
          env: {
            ...process.env,
            XDG_CONFIG_HOME: join(folder, "config"),
            XDG_STATE_HOME: join(folder, "state"),
          },
          observations,
          timeoutMs,
          stop: () => spent() >= budget,
          ...(arm === "factory" && codebaseTools ? { codebaseTools } : {}),
        };
        searches = 0;
        console.log(`\n${task.id}, ${arm}, trial ${trial + 1} of ${trials}: started.`);
        try {
          const result = await (arm === "factory" ? runFactoryArm : runBareArm)(modules, context);
          const row = ledgerRow(result, {
            at: new Date().toISOString(),
            commit,
            dirty,
            task: task.id,
            trial,
            provider,
            model: options.model,
            prices,
            ...(arm === "factory" && index ? { indexer: { searches } } : {}),
          });
          await appendFile(options.ledger, `${JSON.stringify(row)}\n`);
          const cost = row.pricedUsd?.total ?? row.usage.total.costUsd;
          console.log(
            `  ${result.reached}: ${result.quality.passed} of ${result.quality.total} acceptance tests, $${cost.toFixed(3)}, ${row.usage.total.totalTokens.toLocaleString("en-US")} tokens, ${Math.round(result.elapsedMs / 60_000)} min${arm === "factory" ? `, ${result.reviews} reviews, ${result.repairs} repair rounds` : ""}.${result.note ? `\n  ${result.note}` : ""}`,
          );
        } catch (error) {
          failed = true;
          console.log(`  failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
} finally {
  await index?.close().catch(() => {});
  await mcp?.close().catch(() => {});
  if (options.keep) console.log(`\nKept for a look: ${root}`);
  else await rm(root, { recursive: true, force: true }).catch(() => {});
}
console.log(`\n${report(await ledgerRows(), weights)}\n\nLedger: ${options.ledger}`);
// Agent processes and the keychain helper may still hold the event loop open.
process.exit(failed ? 1 : 0);
