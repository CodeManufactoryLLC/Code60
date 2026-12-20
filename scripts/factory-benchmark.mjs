import { execFile, spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// The Factory benchmark: one approved spec, built twice. The `factory` arm queues it on a real
// Factory (queue, workflow engine, workers in worktrees, reviewer, repairs, merge). The `bare` arm
// gives the same spec text to the same provider in one turn, with no Code60 around it. Both are
// graded by acceptance tests the agents never see, and every model turn's tokens and cost are
// kept, split into build, review and repair.
//
// GitHub is replaced by a bare repository on this machine (`localDelivery`): nothing is pushed
// anywhere and no account is needed. Code60's own modules are passed in as `modules`, so the
// billed script hands in the built ones and the routine suite hands in the sources with fake
// agents. Nothing in this file calls a provider by itself.

const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: "Code60 Benchmark",
  GIT_AUTHOR_EMAIL: "benchmark@code60.invalid",
  GIT_COMMITTER_NAME: "Code60 Benchmark",
  GIT_COMMITTER_EMAIL: "benchmark@code60.invalid",
};

/** Runs a program to its end. Never rejects for an exit code: the caller reads `code`. */
function run(file, args, { cwd, env, timeout = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { cwd, env: env ? { ...process.env, ...env } : process.env, timeout, maxBuffer: 16 << 20 },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== "number" && !error.killed) reject(error);
        else resolve({ code: error ? (error.killed ? -1 : error.code) : 0, stdout, stderr });
      },
    );
  });
}

/** Git in `cwd`; throws with Git's own words when it fails. */
export async function git(cwd, ...args) {
  const result = await run("git", args, { cwd, env: GIT_IDENTITY });
  if (result.code !== 0)
    throw new Error(`git ${args[0]} failed: ${result.stderr.trim().slice(0, 500)}`);
  return result.stdout.trim();
}

async function writeFiles(folder, files) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), text);
  }
}

/**
 * The task's project, committed once on `main`, and a bare repository that stands in for GitHub
 * with the same commit.
 */
export async function createProject(root, task) {
  const project = join(root, "project");
  const origin = join(root, "origin.git");
  await mkdir(project, { recursive: true });
  await writeFiles(project, task.files);
  await git(project, "init", "--quiet", "-b", "main");
  await git(project, "add", ".");
  await git(project, "commit", "--quiet", "-m", "Start the project");
  await git(root, "clone", "--quiet", "--bare", project, origin);
  return { project, origin };
}

/** How many tests passed and failed, from the TAP summary Node's test runner prints. */
export function parseTap(output) {
  const count = (name) => Number(new RegExp(`^# ${name} (\\d+)`, "m").exec(output)?.[1] ?? 0);
  return { passed: count("pass"), failed: count("fail") };
}

/**
 * Grades finished work with the task's hidden acceptance tests, in a copy of its own. `source` is
 * a commit of the bare repository (`{ origin, commit }`) or a folder (`{ folder }`). Work that
 * does not load passes nothing: the score is always out of `task.hiddenTests`.
 */
export async function grade(task, source) {
  const scratch = await mkdtemp(join(tmpdir(), "code60-benchmark-grade-"));
  const work = join(scratch, "work");
  try {
    if (source.commit) {
      await git(scratch, "clone", "--quiet", source.origin, work);
      await git(work, "checkout", "--quiet", "--detach", source.commit);
    } else {
      await cp(source.folder, work, {
        recursive: true,
        filter: (path) => !/[\\/](\.git|node_modules)$/.test(path),
      });
    }
    await writeFiles(work, task.hidden);
    const result = await run(
      process.execPath,
      ["--test", "--test-reporter=tap", ...Object.keys(task.hidden)],
      // The tests' own temporary files stay in this copy and go with it.
      { cwd: work, timeout: 120_000, env: { TMPDIR: scratch, TMP: scratch, TEMP: scratch } },
    );
    const { passed } = parseTap(result.stdout);
    const total = task.hiddenTests;
    return { passed: Math.min(passed, total), total, score: Math.min(passed, total) / total };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Runs the task's check command on one commit of the bare repository, once for each commit. */
function commitChecks(origin, command) {
  const seen = new Map();
  return (commit) => {
    if (!seen.has(commit))
      seen.set(
        commit,
        (async () => {
          const scratch = await mkdtemp(join(tmpdir(), "code60-benchmark-check-"));
          try {
            await git(scratch, "clone", "--quiet", origin, "work");
            await git(join(scratch, "work"), "checkout", "--quiet", "--detach", commit);
            const code = await new Promise((resolve) => {
              const child = spawn(command, {
                cwd: join(scratch, "work"),
                shell: true,
                stdio: "ignore",
                timeout: 300_000,
              });
              child.on("error", () => resolve(1));
              child.on("exit", (exit) => resolve(exit ?? 1));
            });
            const passed = code === 0;
            return {
              state: passed ? "success" : "failure",
              total: 1,
              failed: passed ? 0 : 1,
              pending: 0,
              runs: [{ name: command, state: passed ? "passed" : "failed" }],
            };
          } finally {
            await rm(scratch, { recursive: true, force: true });
          }
        })(),
      );
    return seen.get(commit);
  };
}

/**
 * What the Factory asks of GitHub, answered by a bare repository on this machine: fetch and push
 * are plain Git, a pull request is a record in memory, a commit's checks are the task's check
 * command run on that commit, and a merge is a squash commit on the base branch. The reviewer is
 * passed in. `pulls` is the record, for the caller to read afterwards.
 */
export function localDelivery({ origin, check, review }) {
  const pulls = new Map();
  const checks = commitChecks(origin, check);
  const tip = (branch) => git(origin, "rev-parse", "--verify", `refs/heads/${branch}^{commit}`);
  const known = (number) => {
    const pull = pulls.get(number);
    if (!pull) throw new Error(`There is no pull request ${number}.`);
    return pull;
  };
  return {
    pulls,
    review,
    fetchFactoryBase: async (directory, base) => {
      await git(directory, "fetch", "--quiet", origin, `refs/heads/${base}`);
      return git(directory, "rev-parse", "FETCH_HEAD");
    },
    pushFactoryBranch: async (directory, branch, target = branch) => {
      const commit = await git(directory, "rev-parse", "--verify", `refs/heads/${branch}^{commit}`);
      await git(directory, "push", "--quiet", origin, `${commit}:refs/heads/${target}`);
      return commit;
    },
    openFactoryPullRequest: async (_directory, pull) => {
      const number = pulls.size + 1;
      pulls.set(number, { branch: pull.head, base: pull.base, state: "open", mergeCommit: null });
      return { repository: "benchmark/local", number };
    },
    commentFactoryPullRequest: async () => ({ done: true, uncertain: false }),
    factoryStageLabel: async () => {},
    factoryCommitChecks: (_directory, commit) => checks(commit),
    factoryPull: async (_directory, number) => {
      const pull = known(number);
      const head = pull.head ?? (await tip(pull.branch));
      let mergeable = "yes";
      if (pull.state === "open") {
        const merged = await run("git", [
          "-C",
          origin,
          "merge-tree",
          "--write-tree",
          await tip(pull.base),
          head,
        ]);
        mergeable = merged.code === 0 ? "yes" : "conflict";
      }
      const { runs: _runs, ...state } = await checks(head);
      return {
        id: String(number),
        state: pull.state,
        head,
        branch: pull.branch,
        base: pull.base,
        queue: false,
        inQueue: false,
        mergeCommit: pull.mergeCommit,
        mergeable,
        checks: state,
      };
    },
    factoryMerge: async (_directory, merge) => {
      const pull = known(merge.number);
      const head = await tip(pull.branch);
      const refused = (reason) => ({ done: false, uncertain: false, queued: false, reason });
      if (pull.state !== "open") return refused("The pull request is not open.");
      if (head !== merge.head) return refused("The branch moved since it was approved.");
      if (merge.requireChecks && (await checks(head)).state !== "success")
        return refused("The checks of the approved commit did not pass.");
      const base = await tip(pull.base);
      const merged = await run("git", ["-C", origin, "merge-tree", "--write-tree", base, head]);
      if (merged.code !== 0) return refused("The branch no longer merges into its base.");
      const tree = merged.stdout.trim().split("\n")[0];
      const commit = await git(
        origin,
        "commit-tree",
        tree,
        "-p",
        base,
        "-m",
        `Merge pull request ${merge.number}`,
      );
      await git(origin, "update-ref", `refs/heads/${pull.base}`, commit, base);
      Object.assign(pull, { state: "merged", mergeCommit: commit, head });
      return { done: true, uncertain: false, queued: false };
    },
  };
}

const emptyBucket = () => ({
  calls: 0,
  inputTokens: 0,
  outputTokens: 0,
  cachedReadTokens: 0,
  cachedWriteTokens: 0,
  totalTokens: 0,
  costUsd: 0,
  /** Calls the provider put no price on, so `costUsd` is a lower bound when this is not 0. */
  unpricedCalls: 0,
  /** Calls the provider reported no token counts for: sized from their text, with no cache split. */
  estimatedCalls: 0,
});

/**
 * One run's model turns as build, review and repair, with their sum. A review is a turn of the
 * Factory's reviewer. A repair is any other turn that began once the first review had: the work a
 * review sent back. Everything before that is the build. A run with no review is all build.
 * `estimate` is Code60's own token estimate for a turn the provider reported no counts for.
 */
export function splitUsage(observations, firstReviewAt, estimate) {
  const split = { build: emptyBucket(), review: emptyBucket(), repair: emptyBucket() };
  const models = new Set();
  for (const observed of observations) {
    const started = Date.parse(observed.at) - observed.durationMs;
    const kind =
      observed.attribution?.helperKind === "factory-review"
        ? "review"
        : firstReviewAt !== null && started >= firstReviewAt
          ? "repair"
          : "build";
    const tokens = estimate(observed);
    const bucket = split[kind];
    bucket.calls += 1;
    bucket.inputTokens += tokens.inputTokens;
    bucket.outputTokens += tokens.outputTokens;
    bucket.totalTokens += tokens.totalTokens;
    bucket.cachedReadTokens += observed.reported?.cachedReadTokens ?? 0;
    bucket.cachedWriteTokens += observed.reported?.cachedWriteTokens ?? 0;
    if (observed.cost?.currency === "USD") bucket.costUsd += observed.cost.delta;
    else bucket.unpricedCalls += 1;
    if (tokens.method !== "acp_reported") bucket.estimatedCalls += 1;
    if (observed.model) models.add(observed.model);
  }
  const total = emptyBucket();
  for (const bucket of Object.values(split))
    for (const key of Object.keys(total)) total[key] += bucket[key];
  return { total, ...split, models: [...models].sort() };
}

/**
 * Input tokens that were not read from the cache. Some providers count cache reads inside the
 * input count and some beside it; reads larger than the input count can only be beside it.
 */
export const freshInput = (bucket) =>
  bucket.cachedReadTokens <= bucket.inputTokens
    ? bucket.inputTokens - bucket.cachedReadTokens
    : bucket.inputTokens;

/**
 * What each kind of token costs next to a fresh input token, where no price list says otherwise:
 * the usual ratios of Claude models (output 5x, a cache write 1.25x, a cache read 0.1x).
 */
const CACHE_WEIGHTS = { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 };

/** The weights of a price list: each price over the input price. */
export const priceWeights = (prices) => ({
  input: 1,
  output: prices.output / prices.input,
  cacheRead: (prices.cacheRead ?? prices.input) / prices.input,
  cacheWrite: (prices.cacheWrite ?? prices.input) / prices.input,
});

/**
 * A bucket's cache-adjusted usage: its tokens as the number of fresh input tokens that would cost
 * the same. Raw totals overstate an arm that rereads a large cached prompt on every turn.
 */
export const adjustedTokens = (bucket, weights = CACHE_WEIGHTS) =>
  freshInput(bucket) * weights.input +
  bucket.outputTokens * weights.output +
  bucket.cachedReadTokens * weights.cacheRead +
  bucket.cachedWriteTokens * weights.cacheWrite;

/**
 * A bucket's cost from a price list in USD for each million tokens: `{ input, output, cacheRead,
 * cacheWrite }`. For a provider that reports no cost, or only for some turns. Cache reads are taken
 * out of the input count when the provider counted them inside it.
 */
export function priceBucket(bucket, prices) {
  return (
    (freshInput(bucket) * prices.input +
      bucket.outputTokens * prices.output +
      bucket.cachedReadTokens * (prices.cacheRead ?? prices.input) +
      bucket.cachedWriteTokens * (prices.cacheWrite ?? prices.input)) /
    1_000_000
  );
}

/** What the `bare` arm sends: the spec as Code60 writes it to a file, and nothing of Code60's. */
export function barePrompt(markdown, check) {
  return [
    "You are working alone in the repository in the current folder. Build everything the spec below asks for, in this one turn. Nobody will answer questions, so decide for yourself and keep going until it is finished.",
    `Follow the plan in order and write the tests it asks for. Run \`${check}\` and fix what fails until it passes. Do not commit.`,
    "--- Spec ---",
    markdown,
  ].join("\n\n");
}

/** A plugin host over a database in memory, with the task's spec written and approved in it. */
async function seedSpec(modules, { task, project, now }) {
  const db = new modules.DatabaseSync(":memory:");
  db.exec("CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const store = modules.sqliteStore(db);
  modules.migratePlugins(store, modules.PLUGIN_MIGRATIONS);
  const identity = { projectId: crypto.randomUUID(), databaseEpoch: 1 };
  const plugins = new modules.HostPlugins({
    project: () => project,
    knownProjects: () => [{ id: identity.projectId, path: project }],
    assertDatabase: () => undefined,
    write: (_epoch, operation) => operation(),
    storage: () => store,
    confirm: async () => true,
    now,
    readProjectText: () => Promise.reject(new Error("The benchmark reads no project files.")),
    changed: () => undefined,
    switches: { read: async () => ({ factory: true }), write: async () => undefined },
  });
  const tool = async (name, args) =>
    (await plugins.specTool(name, args, { project, epoch: identity.databaseEpoch })).spec;
  const board = await plugins.invoke("tasks", "save", {
    ...identity,
    name: task.spec.title,
    description: "",
    tags: [],
  });
  const saved = board.tasks.find((entry) => entry.name === task.spec.title);
  if (!saved) throw new Error("The spec's task was not saved.");
  let spec = await tool("code60_read_spec", { specId: saved.specId });
  for (const step of ["intent", "requirements", "design", "plan"])
    spec = await tool("code60_update_spec", {
      specId: spec.id,
      revision: spec.revision,
      [step]: task.spec[step],
    });
  spec = await plugins.invoke("specs", "approve", {
    ...identity,
    id: spec.id,
    revision: spec.revision,
  });
  return { db, plugins, identity, taskId: saved.id, spec };
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The `factory` arm: queues the approved spec on a Factory whose every gate is the system's, and
 * follows it until it is Done, needs a person, or runs out of time. `context` is:
 * - `task`, and `root`, an empty private folder for this run;
 * - `deps`, Code60's core dependencies with the agents to build with;
 * - `provider` and `command`, the provider every turn runs with;
 * - `env`, with private `XDG_*` folders, where the workflow engine keeps its state;
 * - `observations`, the list the usage observer of `deps` appends to;
 * - `timeoutMs`, `tickMs`, and `stop()`, asked at each tick, true to give up (the budget);
 * - `codebaseTools`, Code60's code search tools for the run's agents (the indexer); none without;
 * - `review`, in place of Code60's own reviewer (tests only);
 * - `settings`, Factory settings to use in place of the run's own (tests only);
 * - `waiting(line)`, called when the build waits on a question, with the question and what a
 *   person would answer it through, and `told`, the specs Relay is told are waiting; true when
 *   it answered, so the run goes on (tests only).
 */
export async function runFactoryArm(modules, context) {
  const { task, root, deps, provider, command, env, observations } = context;
  const { timeoutMs, tickMs = 2_000, stop = () => false } = context;
  const now = () => new Date().toISOString();
  const { project, origin } = await createProject(root, task);
  const resolve = (id, cwd) => ({ name: id || provider, command, cwd });
  const listed = [{ id: provider, name: provider, ready: true }];
  const workflows = new modules.DesktopWorkflows(
    env,
    deps,
    { list: () => ({ providers: listed, defaultProvider: provider }), resolve },
    context.codebaseTools,
  );
  const reviewer = context.review
    ? { review: context.review, stop: async () => {} }
    : modules.factoryReviewer(
        deps.agents,
        resolve,
        () => provider,
        (id) => workflows.beginReview(id),
      );
  const reviewsAt = [];
  const delivery = localDelivery({
    origin,
    check: task.check,
    review: (...input) => {
      reviewsAt.push(Date.now());
      return reviewer.review(...input);
    },
  });
  const built = modules.factoryBuilds(
    workflows,
    () => provider,
    delivery,
    () => listed,
  );
  let repairs = 0;
  const builds = {
    ...built,
    repair: async (input) => {
      const outcome = await built.repair(input);
      if (outcome === "started") repairs += 1;
      return outcome;
    },
  };
  const seeded = await seedSpec(modules, { task, project, now });
  const { plugins, identity, taskId } = seeded;
  const from = observations.length;
  const began = Date.now();
  let reached = "timeout";
  let note = "";
  let workflowId;
  try {
    plugins.attachFactoryBuilds(builds);
    const factory = () => plugins.invoke("factory", "get", identity);
    await plugins.invoke("factory", "setEnabled", {
      ...identity,
      enabled: true,
      revision: (await factory()).revision,
    });
    const current = await factory();
    await plugins.invoke("factory", "saveSettings", {
      ...identity,
      revision: current.revision,
      settings: {
        ...current.settings,
        checkCommand: task.check,
        everyMinutes: 1,
        maxMinutes: Math.max(1, Math.ceil(timeoutMs / 60_000)),
        autoApprove: true,
        autoMerge: true,
        ...context.settings,
      },
    });
    // Every gate from Building on is the system's, so no stage waits for a person's play.
    const line = await plugins.invoke("factory", "line", { databaseEpoch: 1 });
    const system = { control: "system", everyMinutes: 1, backpressure: false, limit: 5 };
    await plugins.invoke("factory", "saveLine", {
      databaseEpoch: 1,
      revision: line.revision,
      settings: {
        ...line.settings,
        "factory-building": system,
        "factory-review": system,
        "factory-deploying": system,
        done: system,
      },
    });
    const saved = async () => {
      const found = (await plugins.invoke("tasks", "list", identity)).tasks.find(
        (entry) => entry.id === taskId,
      );
      if (!found) throw new Error("The spec's task is gone.");
      return found;
    };
    await plugins.invoke("factory", "queue", {
      ...identity,
      taskId,
      revision: (await saved()).revision,
    });
    while (Date.now() - began < timeoutMs) {
      await plugins.factoryTick([project], identity.databaseEpoch);
      const item = (await factory()).items.find((entry) => entry.taskId === taskId);
      workflowId = item?.workflowId ?? workflowId;
      const status = (await saved()).status;
      if (status === "done") {
        reached = "done";
        break;
      }
      if (status === "factory-attention") {
        reached = "attention";
        note = item?.note ?? "";
        break;
      }
      if (workflowId && ["waiting", "budget"].includes(await builds.state(workflowId))) {
        const asked = (await workflows.readScheduledState(workflowId))?.snapshot;
        const question = asked?.decision?.text ?? asked?.reason ?? "";
        const told = plugins.factoryWaiting();
        const line = { question, decision: asked?.decision, workflowId, workflows, item, told };
        if (await context.waiting?.(line)) {
          await delay(tickMs);
          continue;
        }
        reached = "question";
        note = question;
        break;
      }
      if (stop()) {
        reached = "budget";
        break;
      }
      await delay(tickMs);
    }
    // Done is graded on the merged base branch; anything else on what the build got to: the
    // commit it pushed, else the files in its worktree.
    const pull = [...delivery.pulls.values()].at(-1);
    let source;
    if (reached === "done") source = { origin, commit: await git(origin, "rev-parse", "main") };
    else if (pull)
      source = { origin, commit: await git(origin, "rev-parse", `refs/heads/${pull.branch}`) };
    else {
      const record = workflowId ? await workflows.readScheduledState(workflowId) : undefined;
      source = { folder: record?.worktree ?? project };
    }
    const quality = await grade(task, source).catch(() => ({
      passed: 0,
      total: task.hiddenTests,
      score: 0,
    }));
    // Only now: stopping a build may remove the worktree that was just graded.
    if (reached !== "done" && workflowId) await builds.cancel(workflowId).catch(() => {});
    return {
      arm: "factory",
      reached,
      note: note.slice(0, 300),
      quality,
      elapsedMs: Date.now() - began,
      reviews: reviewsAt.length,
      repairs,
      usage: splitUsage(observations.slice(from), reviewsAt[0] ?? null, modules.estimateTurnUsage),
    };
  } finally {
    await reviewer.stop().catch(() => {});
    await workflows.close().catch(() => {});
    seeded.db.close();
  }
}

/**
 * The `bare` arm: the same provider, one session in a checkout of the same first commit, one turn
 * with the spec as its prompt and every permission allowed, as the Factory's builds have here.
 * Takes the same `context` as `runFactoryArm`, without `env` and `review`.
 */
export async function runBareArm(modules, context) {
  const { task, root, deps, provider, command, observations, timeoutMs } = context;
  const { tickMs = 2_000, stop = () => false } = context;
  const { project } = await createProject(root, task);
  const seeded = await seedSpec(modules, { task, project, now: () => new Date().toISOString() });
  const prompt = barePrompt(modules.specFileMarkdown(seeded.spec), task.check);
  seeded.db.close();
  const from = observations.length;
  const began = Date.now();
  const session = await deps.agents.start(
    { name: provider, command, cwd: project, usage: { surface: "worker" } },
    AbortSignal.timeout(60_000),
  );
  let reached = "timeout";
  try {
    session.onPermission(async () => "allow");
    let ended;
    const turn = session.prompt(prompt).then(
      (reason) => {
        ended = reason;
      },
      (error) => {
        ended = `error: ${error instanceof Error ? error.message : String(error)}`;
      },
    );
    while (ended === undefined && Date.now() - began < timeoutMs) {
      if (stop()) {
        reached = "budget";
        break;
      }
      await Promise.race([turn, delay(tickMs)]);
    }
    if (ended !== undefined) reached = ended === "end_turn" ? "done" : String(ended).slice(0, 300);
    else await session.cancel().catch(() => {});
  } finally {
    await session.stop(1_000).catch(() => {});
  }
  return {
    arm: "bare",
    reached,
    note: "",
    quality: await grade(task, { folder: project }),
    elapsedMs: Date.now() - began,
    reviews: 0,
    repairs: 0,
    usage: splitUsage(observations.slice(from), null, modules.estimateTurnUsage),
  };
}

/** One line of the ledger: a run's result with what it ran on. */
export function ledgerRow(
  result,
  { at, commit, dirty, task, trial, provider, model, prices, indexer },
) {
  const { models, ...usage } = result.usage;
  return {
    version: 1,
    at,
    commit,
    dirty,
    task,
    trial,
    arm: result.arm,
    // Present when the run's agents had Code60's code search tools, with the calls they made.
    ...(indexer ? { indexer } : {}),
    provider,
    model: model ?? (models.join("+") || null),
    reached: result.reached,
    ...(result.note ? { note: result.note } : {}),
    quality: result.quality,
    elapsedMs: result.elapsedMs,
    reviews: result.reviews,
    repairs: result.repairs,
    usage,
    ...(prices
      ? {
          pricedUsd: Object.fromEntries(
            Object.entries(usage).map(([name, bucket]) => [name, priceBucket(bucket, prices)]),
          ),
        }
      : {}),
  };
}

/** A run's cost: the price list's when the run was given one, else what the provider reported. */
const costOf = (row) => row.pricedUsd?.total ?? row.usage.total.costUsd;

/** Factory runs whose agents had Code60's code search tools are reported as an arm of their own. */
const INDEXED = "factory with the indexer";
const armOf = (row) => (row.arm === "factory" && row.indexer ? INDEXED : row.arm);

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const range = (values) => [Math.min(...values), Math.max(...values)];
const usd = (value) => `$${value.toFixed(value < 1 ? 3 : 2)}`;
const percent = (value) => `${Math.round(value * 100)}%`;
const count = (value) => Math.round(value).toLocaleString("en-US");
const times = (a, b) => (b ? `${(a / b).toFixed(1)}x` : "?");

/**
 * The ledger as text: for each task and model, each arm's quality, its raw tokens by kind, its
 * cache-adjusted usage and its cost; the Factory's usage split into build, review and repair; and
 * the Factory against the bare agent. It says so when the runs are too few, or too alike, to tell
 * the arms apart. `weights` are what each kind of token costs next to a fresh input token.
 */
export function report(rows, weights = CACHE_WEIGHTS) {
  if (!rows.length) return "The ledger is empty: nothing has been run yet.";
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.task}\u0000${row.model ?? "the provider's default"}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const out = [
    `Cache-adjusted usage counts each token as the fresh input tokens that cost the same: output ${weights.output}x, cache write ${weights.cacheWrite}x, cache read ${weights.cacheRead}x.`,
    "",
  ];
  for (const [key, group] of groups) {
    const [task, model] = key.split("\u0000");
    out.push(`Task ${task}, model ${model}`);
    const stats = {};
    for (const arm of ["factory", INDEXED, "bare"]) {
      const runs = group.filter((row) => armOf(row) === arm);
      if (!runs.length) continue;
      const quality = runs.map((row) => row.quality.score);
      const cost = runs.map(costOf);
      const of = (pick, part = "total") => mean(runs.map((row) => pick(row.usage[part])));
      const adjusted = (part) => of((bucket) => adjustedTokens(bucket, weights), part);
      const raw = of((bucket) => bucket.totalTokens);
      stats[arm] = { runs: runs.length, quality, cost, raw, adjusted: adjusted("total") };
      const [low, high] = range(quality);
      out.push(
        `  ${arm}: ${runs.length} ${runs.length === 1 ? "run" : "runs"}, ${runs.filter((row) => row.reached === "done").length} finished. ` +
          `Acceptance tests passed: ${percent(mean(quality))} on average (${percent(low)} to ${percent(high)}).`,
        `    Raw tokens for each spec: ${count(raw)} (fresh input ${count(of(freshInput))}, cache read ${count(of((bucket) => bucket.cachedReadTokens))}, cache write ${count(of((bucket) => bucket.cachedWriteTokens))}, output ${count(of((bucket) => bucket.outputTokens))}).`,
        `    Cache-adjusted usage for each spec: ${count(stats[arm].adjusted)}.`,
        `    Cost for each spec: ${usd(mean(cost))} on average (${usd(Math.min(...cost))} to ${usd(Math.max(...cost))}).`,
      );
      if (runs.some((row) => row.usage.total.unpricedCalls && !row.pricedUsd))
        out.push(
          "      The provider put no price on some turns, so this cost is a lower bound. Pass --prices to price the tokens.",
        );
      if (runs.some((row) => row.usage.total.estimatedCalls))
        out.push(
          "      Some turns reported no token counts and were sized from their text, with no cache split.",
        );
      if (arm === "bare") continue;
      if (arm === INDEXED)
        out.push(
          `    Code searches for each spec: ${mean(runs.map((row) => row.indexer.searches)).toFixed(1)}.`,
        );
      const share = (part) => (stats[arm].adjusted ? adjusted(part) / stats[arm].adjusted : 0);
      const parts = ["build", "review", "repair"];
      out.push(
        `    Where the usage went, cache-adjusted: ${parts.map((part) => `${part} ${percent(share(part))}`).join(", ")}.`,
        `    Raw tokens: ${parts.map((part) => `${part} ${count(of((bucket) => bucket.totalTokens, part))}`).join(", ")}.`,
        `    Reviews for each spec: ${mean(runs.map((row) => row.reviews)).toFixed(1)}; repair rounds: ${mean(runs.map((row) => row.repairs)).toFixed(1)}.`,
      );
      const stopped = runs.filter((row) => row.reached !== "done");
      for (const row of stopped)
        out.push(`    Stopped (${row.reached})${row.note ? `: ${row.note}` : ""}`);
    }
    const { factory, bare } = stats;
    const indexed = stats[INDEXED];
    if (factory && indexed) {
      const gain = mean(indexed.quality) - mean(factory.quality);
      out.push(
        `  Indexer on against off: quality ${gain >= 0 ? "+" : "-"}${Math.abs(Math.round(gain * 100))} points, raw tokens ${times(indexed.raw, factory.raw)}, cache-adjusted usage ${times(indexed.adjusted, factory.adjusted)}, cost ${times(mean(indexed.cost), mean(factory.cost))}.`,
      );
      if (Math.min(factory.runs, indexed.runs) < 3)
        out.push("    Fewer than 3 runs of an arm: treat this as one observation, not a result.");
    }
    if (factory && bare) {
      const gain = mean(factory.quality) - mean(bare.quality);
      const points = `${gain >= 0 ? "+" : "-"}${Math.abs(Math.round(gain * 100))} points`;
      out.push(
        `  Factory against bare: quality ${points}, raw tokens ${times(factory.raw, bare.raw)}, cache-adjusted usage ${times(factory.adjusted, bare.adjusted)}, cost ${times(mean(factory.cost), mean(bare.cost))}.`,
      );
      const [factoryLow, factoryHigh] = range(factory.quality);
      const [bareLow, bareHigh] = range(bare.quality);
      if (Math.min(factory.runs, bare.runs) < 3)
        out.push("    Fewer than 3 runs of an arm: treat this as one observation, not a result.");
      else if (factoryLow <= bareHigh && bareLow <= factoryHigh)
        out.push("    The two arms' quality ranges overlap: not enough to tell them apart.");
    }
    out.push("");
  }
  return out.join("\n").trimEnd();
}
