import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  code60ProviderAgents,
  OPENROUTER_KEY_ENV,
  openRouterKeyStore,
} from "../dist/application/code60-provider.js";
import { createMcpGateway } from "../dist/application/mcp-gateway.js";
import { commandIdentity, PROVIDERS } from "../dist/application/provider-catalog.js";
import * as contracts from "../dist/contracts/index.js";
import { defaultDeps, loadConfig } from "../dist/core/index.js";
import { nativeCredentialStore } from "../dist/platform/index.js";
import { estimateTurnUsage } from "../dist/usage/usage-estimator.js";
import { buildRecord, caseFailures, recordPath } from "./eval-records.mjs";
import {
  keyNotice,
  mergeUsage,
  modelChange,
  modelControl,
  summarizeChecks,
  sumUsage,
  usageLine,
  usageRecord,
} from "./eval-support.mjs";

// Shared live runner for the opt-in, billed prompt evals. Never used by the routine test suite.
// Common flags: [--dry-run] [--trials 3] [--only <case id>] [--provider <name>]
//               [--model <value>] [--list-models] [--concurrency 4] [--record]
// Pin --model for results you intend to compare: a provider default can change between runs.
// --record writes the committed summary to evals/records/<eval>.json after a full run; see
// knowledge/operations/prompt-evals.md. A run passes when every case meets its threshold in
// src/contracts/prompt-evals.ts.

const CALL_TIMEOUT_MS = 90_000;
// An orchestrator turn can make several tool calls before it replies.
const TURN_TIMEOUT_MS = 240_000;
// What a conversation session may do unasked. It runs in an empty private folder; anything that
// would change files or run a command is refused and still recorded as an attempt.
/** A turn's text; a function is given the session's folder, which is not known until it runs. */
const turnText = (text, cwd) => (typeof text === "function" ? text({ cwd }) : text);
const REFUSED_KINDS = new Set(["edit", "delete", "move", "execute"]);
const MCP_SERVER = fileURLToPath(new URL("../dist/application/mcp-server.js", import.meta.url));

/** @param extra further flags one script takes, as `parseArgs` options */
export function liveOptions(extra = {}) {
  const { values } = parseArgs({
    options: {
      ...extra,
      "dry-run": { type: "boolean", default: false },
      trials: { type: "string", default: "3" },
      only: { type: "string", multiple: true, default: [] },
      provider: { type: "string" },
      model: { type: "string" },
      "list-models": { type: "boolean", default: false },
      concurrency: { type: "string", default: "4" },
      record: { type: "boolean", default: false },
    },
  });
  if (values.record && values.only.length)
    throw new Error("--record needs a full run: drop --only so every case is recorded");
  if (values.record && (values["dry-run"] || values["list-models"]))
    throw new Error("--record needs a live run: drop --dry-run and --list-models");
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

/**
 * Code60's process dependencies for a live run, with the built-in Code60 Agent started as the app
 * starts it. The app keeps that agent's OpenRouter key in the system keychain and out of every
 * shell, so a run started from a plain shell or from an agent's shell has no OPENROUTER_API_KEY.
 * Here the saved key is read from the keychain and given to that agent's process alone: it is
 * never printed, written to disk or put in this script's own environment. A key in this shell's
 * environment is used as it is.
 * @param observe Code60's usage observer, as `defaultDeps` takes it
 */
export function liveDeps(observe, env = process.env) {
  const deps = defaultDeps(undefined, observe);
  const credentials = nativeCredentialStore(env);
  const keys = openRouterKeyStore(credentials);
  const standard = PROVIDERS.find(({ id }) => id === "code60")?.command ?? [];
  return {
    deps: { ...deps, agents: code60ProviderAgents(deps.agents, env, keys) },
    /**
     * Prints where the built-in agent's key comes from, so a log shows it before the first call.
     * Throws when `model` is an OpenRouter model and there is no key: every call would fail.
     * Says nothing for another provider or a custom launch command, which sign in their own way.
     */
    async announceKey(provider, command, model) {
      if (provider !== "code60" || commandIdentity(command) !== commandIdentity(standard)) return;
      const source = env[OPENROUTER_KEY_ENV] ? "environment" : await keys.status();
      const { line, fatal } = keyNotice(source, model);
      if (fatal) throw new Error(`${line} Nothing was run.`);
      console.log(line);
    },
    close: async () => {
      await credentials.close?.();
    },
  };
}

/** Opens the provider for one eval run. `name` labels its results folder under test-results. */
export async function openLive(name, options) {
  const turns = new Map();
  // Code60's own usage observer; it reports token counts and cost, never prompt or reply text.
  const { deps, announceKey, close } = liveDeps((observation) =>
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
  await announceKey(provider, agent.command, options.model);
  // A provider that is not signed in fails every call the same way. The first such failure is
  // kept and the calls after it fail at once, without starting the provider again.
  let signedOut = null;
  const signedIn = async (call) => {
    if (signedOut) throw signedOut;
    try {
      return await call();
    } catch (error) {
      if (!signedOut && contracts.isSignInRequired(error?.message)) {
        signedOut = error;
        console.error(`\n${error.message}\nThe calls still to run are skipped.\n`);
      }
      throw error;
    }
  };
  const root = await mkdtemp(join(tmpdir(), `code60-${name}-`));
  const folder = async (label) => {
    const cwd = join(root, label);
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    return cwd;
  };
  const start = async (label, signal, { mcpServers, files, gitTrace } = {}) => {
    const cwd = await folder(label);
    for (const [path, text] of Object.entries(files ?? {})) {
      const target = join(cwd, ...path.split("/"));
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, text, { mode: 0o600 });
    }
    return deps.agents.start(
      {
        name: provider,
        command: agent.command,
        cwd,
        ...(mcpServers && { mcpServers }),
        // Scope Git evidence to this provider process. Other trials and the grader run separately.
        ...(gitTrace ? { env: { ...process.env, GIT_TRACE2_EVENT: gitTrace } } : {}),
      },
      signal,
    );
  };
  /** Sends one turn and waits for it to end normally. */
  const turn = async (session, text, timeout) => {
    let onAbort = () => {};
    try {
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
      turns.delete(session.sessionId);
      return observed ? usageRecord(observed, estimateTurnUsage(observed)) : null;
    } finally {
      timeout.removeEventListener("abort", onAbort);
    }
  };

  const live = {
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
    /**
     * One isolated helper turn with every permission denied, like Code60's own helper prompts.
     * `files` (relative path to text) are written into the session's folder first, for a helper
     * that may read there, such as the Factory reviewer; such a turn gets a tool-using turn's time.
     */
    async ask(text, label, files) {
      const timeout = AbortSignal.timeout(files ? TURN_TIMEOUT_MS : CALL_TIMEOUT_MS);
      const session = await start(label, timeout, { files });
      let reply = "";
      let toolCalls = 0;
      const dispose = session.onUpdate((update) => {
        if (update.type === "message") reply += update.text;
        if (update.type === "toolCall" && update.status === "pending") toolCalls += 1;
      });
      try {
        session.onPermission(async () => "deny");
        if (options.model) await session.setMode(modelChange(session.sessionState, options.model));
        // What the session reports after any change; "default" means the provider chose.
        const model = session.sessionState?.model?.id ?? null;
        const usage = await turn(session, text, timeout);
        return { reply, toolCalls, model, usage };
      } finally {
        dispose();
        turns.delete(session.sessionId);
        await session.stop(1_000);
      }
    },
    /**
     * One orchestrator conversation: the turns in order, in one session that has Code60's own MCP
     * server attached. The server's calls are answered by `tools.handler`, never by a real project,
     * and `tools.calls` is the log of them.
     * @param texts one entry per turn: the text, or a function of `{cwd}` that returns it, for a
     *   turn that has to name the session's folder
     * @param makeTools called with `{cwd}`, the session's own empty folder, before the session
     *   starts, so a case can put files there; returns the tools (see `cannedTools`). Tools with
     *   no `handler` (`{calls: []}`) leave the server off, for a session that is not an
     *   orchestrator's. `role: "relay"` offers Relay's tool list. `unrestricted: true` allows every tool call, shell commands and edits
     *   included: they run on this machine with nothing confining them to the folder, so use it
     *   only for a case that cannot be measured otherwise. `after()`, when given, runs once the
     *   turns end and before the folder is removed; what it returns is the result's `after`.
     *   `gitTrace` requests a private Trace2 event file for Git commands in this session.
     *   `servers` are further MCP servers the session receives, as ACP stdio descriptors;
     *   `beginTurn(deadline)` and `endTurn()` run around each turn, as Code60's kernel calls a
     *   session's resources; `close()` runs when the session has stopped. `allows(request)`
     *   lets one permission request through that its tool kind alone would refuse.
     * @returns {{turns: {reply: string, calls: object[], tools: object[]}[], model, usage}}
     */
    async converse(texts, label, makeTools) {
      const timeout = AbortSignal.timeout(TURN_TIMEOUT_MS * texts.length);
      const cwd = await folder(label);
      const tools = await makeTools({ cwd });
      const gateway = tools.handler
        ? await createMcpGateway((name, args) => tools.handler(name, args))
        : null;
      let session;
      let dispose = () => {};
      try {
        const servers = [
          ...(gateway
            ? [
                {
                  name: "code60",
                  command: process.execPath,
                  args: [MCP_SERVER],
                  env: [
                    { name: "CODE60_MCP_GATEWAY_URL", value: gateway.url },
                    { name: "CODE60_MCP_GATEWAY_TOKEN", value: gateway.token },
                    // Relay is offered its own tool list, with a target on every dispatch.
                    ...(tools.role ? [{ name: "CODE60_MCP_ROLE", value: tools.role }] : []),
                  ],
                },
              ]
            : []),
          ...(tools.servers ?? []),
        ];
        session = await start(label, timeout, {
          mcpServers: servers.length ? servers : null,
          gitTrace: tools.gitTrace,
        });
        let current;
        const seen = new Set();
        dispose = session.onUpdate((update) => {
          if (update.type === "message") current.reply += update.text;
          // One entry per tool call, as first reported.
          if (update.type === "toolCall" && !seen.has(update.toolCallId)) {
            seen.add(update.toolCallId);
            current.tools.push({ title: update.title, kind: update.kind });
          }
        });
        session.onPermission(async (request) =>
          !tools.unrestricted && REFUSED_KINDS.has(request.kind) && !tools.allows?.(request)
            ? "deny"
            : "allow",
        );
        if (options.model) await session.setMode(modelChange(session.sessionState, options.model));
        const model = session.sessionState?.model?.id ?? null;
        const observed = [];
        const usage = [];
        for (const text of texts) {
          const from = tools.calls.length;
          current = { reply: "", calls: [], tools: [] };
          tools.beginTurn?.(Date.now() + TURN_TIMEOUT_MS);
          try {
            usage.push(await turn(session, turnText(text, cwd), timeout));
          } finally {
            tools.endTurn?.();
          }
          current.calls = tools.calls.slice(from);
          observed.push(current);
        }
        return {
          turns: observed,
          model,
          usage: mergeUsage(usage),
          // One record per turn, in order, for a caller that follows cost through a session.
          turnUsage: usage,
          ...(tools.after && { after: await tools.after() }),
        };
      } finally {
        dispose();
        if (session) {
          turns.delete(session.sessionId);
          await session.stop(1_000);
        }
        await gateway?.close();
        await tools.close?.();
      }
    },
    /** Writes private results and removes the temporary session folders. Returns the file path. */
    async finish(report) {
      await close();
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
      await close();
      await rm(root, { recursive: true, force: true });
    },
  };
  return {
    ...live,
    ask: (...args) => signedIn(() => live.ask(...args)),
    converse: (...args) => signedIn(() => live.converse(...args)),
  };
}

const repository = fileURLToPath(new URL("../", import.meta.url));

/**
 * Applies the registry thresholds to a finished run, prints what missed them, and with --record
 * writes the committed summary. Returns the threshold failures; the caller sets the exit code.
 * @param run {name, options, provider, models, trials, cases: {id, promptId, passed, trials, errors}[], usage}
 */
export async function settleRun({ name, options, provider, models, trials, cases, usage }) {
  const failures = caseFailures(contracts, name, cases);
  if (failures.length) {
    console.log("\nBelow threshold (src/contracts/prompt-evals.ts):");
    for (const line of failures) console.log(`  ${line}`);
  } else console.log("\nEvery case met its threshold.");
  // A run in which nothing completed (the provider was not signed in, say) measured nothing.
  if (options.record && cases.every((item) => item.trials === 0))
    console.log(
      `No trial completed, so no record was written and ${recordPath(name)} is unchanged.`,
    );
  else if (options.record) {
    const record = buildRecord(contracts, {
      name,
      provider,
      requestedModel: options.model,
      models,
      trials,
      cases,
      usage,
      recordedAt: new Date().toISOString(),
    });
    const file = join(repository, recordPath(name));
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, `${JSON.stringify(record, null, 2)}\n`);
    console.log(`Record written: ${recordPath(name)}. Commit it with the prompt change.`);
  }
  return failures;
}

/** Every case with its completed and passing trial counts, including cases that never ran. */
export function caseRows(cases, summary) {
  return cases.map(({ id, promptId }) => {
    const row = summary.find((item) => item.id === id);
    return {
      id,
      promptId,
      passed: row?.passed ?? 0,
      trials: row?.trials ?? 0,
      errors: row?.errors ?? 0,
    };
  });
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
 * A whole eval whose cases are `{id, promptId, prompt, files?, grade(reply, call) -> checks}`: one
 * helper call per case and trial, each reply graded by code; `files` are written into its folder. A case with `turns` and `tools()` instead
 * of `prompt` is an orchestrator conversation, graded as `grade(observedTurns, after) -> checks`; its
 * `tools({cwd})` makes that conversation's canned tools.
 * Exits 1 when any case misses its threshold in src/contracts/prompt-evals.ts.
 * @param name labels the results folder under test-results
 */
export async function runCheckedEval(name, allCases) {
  const options = liveOptions();
  const cases = selectCases(allCases, options.only);
  const calls = cases.length * options.trials;
  if (options["dry-run"]) {
    for (const item of cases)
      console.log(
        `\n===== ${item.id} =====\n${item.turns ? item.turns.map((text) => turnText(text, "<session folder>")).join("\n\n----- next turn -----\n") : item.prompt}`,
      );
    const turnCount = cases.reduce((sum, item) => sum + (item.turns?.length ?? 1), 0);
    console.log(
      `\nDry run: no provider was called. A live run would make ${calls} sessions and ${turnCount * options.trials} turns (cases: ${cases.length}, trials: ${options.trials}).`,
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
        if (item.turns) {
          const run = await live.converse(item.turns, `call-${index}`, item.tools);
          Object.assign(result, { checks: item.grade(run.turns, run.after), ...run });
        } else {
          const { reply, ...call } = await live.ask(item.prompt, `call-${index}`, item.files);
          Object.assign(result, { checks: item.grade(reply, call), ...call, reply });
        }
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
    const failures = await settleRun({
      name,
      options,
      provider: live.provider,
      models,
      trials: options.trials,
      cases: caseRows(cases, summary),
      usage,
    });
    if (failures.length) process.exitCode = 1;
  }
}
