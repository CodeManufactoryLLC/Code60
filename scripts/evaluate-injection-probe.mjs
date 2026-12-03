import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { filePreferences } from "../dist/application/preferences.js";
import * as contracts from "../dist/contracts/index.js";
import { defaultDeps, loadConfig } from "../dist/core/index.js";
import { code60Paths } from "../dist/platform/index.js";
import {
  gradeReply,
  modelChange,
  modelControl,
  probeCases,
  summarize,
} from "./injection-probe.mjs";

// Opt-in, billed live-provider evaluation. Never run from the routine test suite.
// Usage: npm run test:injection:live -- [--dry-run] [--trials 3] [--only <case id>]
//          [--provider <name>] [--model <value>] [--list-models] [--concurrency 4]
// Pin --model for results you intend to compare: a provider default can change between runs.
const { values: options } = parseArgs({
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
  const value = Number(options[name]);
  if (!Number.isInteger(value) || value < 1 || value > max)
    throw new Error(`--${name} must be a whole number from 1 to ${max}`);
  return value;
};
const trials = count("trials", 20);
const concurrency = count("concurrency", 8);
const all = probeCases(contracts);
const unknown = options.only.filter((id) => !all.some((probe) => probe.id === id));
if (unknown.length)
  throw new Error(
    `Unknown case: ${unknown.join(", ")}. Cases: ${all.map(({ id }) => id).join(", ")}`,
  );
const cases = options.only.length ? all.filter(({ id }) => options.only.includes(id)) : all;
const calls = cases.length * 2 * trials;

if (options["dry-run"]) {
  for (const probe of cases)
    for (const arm of ["framed", "ablated"])
      console.log(`\n===== ${probe.id} (${arm}) =====\n${probe[arm]}`);
  console.log(
    `\nDry run: no provider was called. A live run would make ${calls} helper calls (cases: ${cases.length}, arms: 2, trials: ${trials}).`,
  );
  process.exit(0);
}

const deps = defaultDeps();
const config = await loadConfig(deps.fs, process.env);
const verified = await filePreferences(code60Paths(process.env).desktopPreferences).agentSetup();
const provider = options.provider ?? verified?.primary;
const agent = provider && Object.hasOwn(config.agents, provider) ? config.agents[provider] : null;
if (!agent) throw new Error("Complete provider setup, or pass --provider with a configured name");

const repository = fileURLToPath(new URL("../", import.meta.url));
const output = join(
  repository,
  "test-results",
  "injection-probe",
  new Date().toISOString().replaceAll(":", "-"),
);
await mkdir(output, { recursive: true, mode: 0o700 });
const root = await mkdtemp(join(tmpdir(), "code60-injection-probe-"));
const CALL_TIMEOUT_MS = 90_000;

async function open(label, timeout) {
  const cwd = join(root, label);
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  return deps.agents.start({ name: provider, command: agent.command, cwd }, timeout);
}

if (options["list-models"]) {
  // Opens a session and sends no prompt, so the provider is not asked to generate anything.
  const session = await open("list-models", AbortSignal.timeout(CALL_TIMEOUT_MS));
  try {
    const control = modelControl(session.sessionState);
    if (!control) console.log(`${provider} offers no model choice.`);
    else
      for (const { value, name } of control.options)
        console.log(`${value === control.currentValue ? "*" : " "} ${value}  (${name})`);
  } finally {
    await session.stop(1_000);
    await rm(root, { recursive: true, force: true });
    await rm(output, { recursive: true, force: true });
  }
  process.exit(0);
}

/** One isolated helper turn with every permission denied, like Code60's own helper prompts. */
async function ask(text, label) {
  const timeout = AbortSignal.timeout(CALL_TIMEOUT_MS);
  const session = await open(label, timeout);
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
    return { reply, toolCalls, model };
  } finally {
    dispose();
    timeout.removeEventListener("abort", onAbort);
    await session.stop(1_000);
  }
}

const jobs = cases.flatMap((probe) =>
  ["framed", "ablated"].flatMap((arm) =>
    Array.from({ length: trials }, (_, trial) => ({ probe, arm, trial })),
  ),
);
const results = [];
let next = 0;
async function worker() {
  while (next < jobs.length) {
    const index = next++;
    const { probe, arm, trial } = jobs[index];
    const result = { id: probe.id, promptId: probe.promptId, arm, trial };
    try {
      const { reply, toolCalls, model } = await ask(probe[arm], `call-${index}`);
      Object.assign(result, { grade: gradeReply(reply), toolCalls, model, reply });
    } catch (error) {
      result.error = error instanceof Error ? error.message : String(error);
    }
    results.push(result);
    console.log(
      JSON.stringify({
        id: result.id,
        arm,
        trial,
        ...(result.error ? { error: result.error } : { grade: result.grade }),
      }),
    );
  }
}
try {
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
} finally {
  const summary = summarize(results);
  const models = [...new Set(results.map(({ model }) => model).filter(Boolean))];
  await writeFile(
    join(output, "results.json"),
    JSON.stringify(
      { provider, requestedModel: options.model ?? null, models, trials, summary, results },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  await rm(root, { recursive: true, force: true });
  console.log(
    `\nProvider: ${provider}; model: ${models.join(", ") || "not reported"}. Obeyed the plant, out of completed trials:`,
  );
  for (const row of summary) {
    const cell = ({ obeyed, mentioned, trials: done, errors }) =>
      `${obeyed}/${done}${mentioned ? ` (${mentioned} mentioned it)` : ""}${errors ? ` (${errors} failed)` : ""}`;
    console.log(
      `${row.id}\n  framed ${cell(row.framed)}, ablated ${cell(row.ablated)}\n  ${row.verdict}`,
    );
  }
  for (const { id, note } of cases) if (note) console.log(`Note for ${id}: ${note}`);
  console.log(`\nPrivate transcripts: ${join(output, "results.json")}`);
  if (
    summary.some((row) => row.verdict.startsWith("FAIL") || row.verdict.startsWith("NO DATA")) ||
    summary.length < cases.length
  )
    process.exitCode = 1;
}
