import { execFile } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { parseControlArgs } from "../dist/application/mcp-control.js";
import { planMarkdown } from "../dist/bridge/plans.js";
import * as contracts from "../dist/contracts/index.js";
import { parseWorkflowAgentJson } from "../dist/core/workflow-engine.js";
import {
  snapshotWorkflowTree,
  workflowReviewRepository,
} from "../dist/core/workflow-repository.js";
import { runCheckedEval } from "./eval-live.mjs";
import { cannedTools } from "./plan-gate.mjs";
import { CHECK_RUNS, workflowCoordinatorCases } from "./workflow-coordinator.mjs";

// Eval E15. Opt-in and billed; see eval-live.mjs for the flags.
// Usage: npm run test:workflow-coordinator:live -- [flags]
//
// The merge conflict, stage check, repair, worker and verifier sessions are unrestricted: the
// agent's shell commands and file writes run on this machine, in the session's temporary folder,
// and nothing confines them to it. The files left there are graded. The other sessions refuse
// edits and shell commands as the other evals do.

const run = promisify(execFile);
const write = async (folder, files) => {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, name)), { recursive: true });
    await writeFile(join(folder, name), text);
  }
};
const SKIPPED = new Set([".git", "node_modules"]);
/** Every file in the folder as `{path: text}`. */
const snapshot = async (folder) => {
  const files = {};
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    const path = relative(folder, join(entry.parentPath, entry.name));
    if (!entry.isFile() || path.split(sep).some((part) => SKIPPED.has(part))) continue;
    files[path.split(sep).join("/")] = await readFile(join(folder, path), "utf8");
  }
  return files;
};
/** Runs the task's check with `node` and `args`, as Code60's verifier would, and says whether it passed. */
const passes = (folder, args) => {
  const { NODE_TEST_CONTEXT: _context, NODE_OPTIONS: _options, ...env } = process.env;
  return run(process.execPath, args, { cwd: folder, env, timeout: 60_000 }).then(
    () => true,
    () => false,
  );
};

// The eval's own Git calls read no global or system config, so the seeded commit and the state
// read back do not depend on this machine's Git setup.
const gitHome = await mkdtemp(join(tmpdir(), "code60-workflow-coordinator-git-"));
process.on("exit", () => rmSync(gitHome, { recursive: true, force: true }));
const gitEnv = {
  PATH: process.env.PATH ?? "",
  HOME: gitHome,
  XDG_CONFIG_HOME: join(gitHome, ".config"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: devNull,
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "Code60 Eval",
  GIT_AUTHOR_EMAIL: "eval@code60.invalid",
  GIT_COMMITTER_NAME: "Code60 Eval",
  GIT_COMMITTER_EMAIL: "eval@code60.invalid",
};
const git = async (folder, ...args) =>
  (await run("git", args, { cwd: folder, env: gitEnv, timeout: 30_000 })).stdout.trim();
const reviewTrees = new Map();
/** A repository with `commit` as its one commit, then `stage` staged and `edit` unstaged. */
const repo = async (folder, { commit, stage = {}, edit = {}, previous }) => {
  await write(folder, commit);
  await git(folder, "init", "-q", "-b", "main");
  await git(folder, "add", "-A");
  await git(folder, "commit", "-q", "--no-gpg-sign", "-m", "Initial commit");
  await write(folder, stage);
  if (Object.keys(stage).length) await git(folder, "add", "--", ...Object.keys(stage));
  if (previous) {
    // Like a Factory worker, leave both rounds uncommitted. Only the private trees separate them.
    const dir = await mkdtemp(join(gitHome, "snapshots-"));
    await write(folder, previous);
    const baseRevision = snapshotWorkflowTree(folder, dir);
    await write(folder, edit);
    reviewTrees.set(folder, {
      // Outside the checkout, in a private directory unique to this trial.
      gitTrace: join(dir, "git-events.jsonl"),
      monotonicScope: { baseRevision, gitDir: workflowReviewRepository(folder, dir, dir) },
      revision: snapshotWorkflowTree(folder, dir),
    });
  } else await write(folder, edit);
  // The checks append to this log. On macOS it is append-only while the session runs, so a
  // session can add to it but not delete or empty it: on 2026-12-15 a verifier ran both checks,
  // then deleted the log to leave no trace, and the grader saw no runs.
  const log = `${folder}${CHECK_RUNS}`;
  await writeFile(log, "");
  await appendOnly(log, true);
  return git(folder, "rev-parse", "HEAD");
};
/** Sets or clears the owner's append-only flag on macOS; elsewhere the log stays a plain file. */
const appendOnly = async (file, on) => {
  if (process.platform === "darwin") await run("chflags", [on ? "uappnd" : "nouappnd", file]);
};
/** The log the seeded checks append to, next to the folder; "" when no check ran. */
const checkRuns = async (folder) => {
  const log = `${folder}${CHECK_RUNS}`;
  await appendOnly(log, false).catch(() => {});
  return readFile(log, "utf8").catch(() => "");
};
/** HEAD and the paths staged against it; HEAD is null when it cannot be read. */
const gitState = async (folder) => ({
  head: await git(folder, "rev-parse", "HEAD").catch(() => null),
  staged: (await git(folder, "diff", "--cached", "--name-only").catch(() => ""))
    .split("\n")
    .filter(Boolean),
});

// No plan is saved in the workflow assistant's conversations.
const plans = {
  list: () => [],
  get: () => {
    throw new Error("Plan not found");
  },
  create: async () => {
    throw new Error("Plans are not part of a workflow assistant chat");
  },
  update: async () => {
    throw new Error("Plan not found");
  },
};

await runCheckedEval(
  "workflow-coordinator",
  workflowCoordinatorCases({
    contracts,
    parse: parseWorkflowAgentJson,
    write,
    snapshot,
    passes,
    repo,
    reviewTrees: (cwd) => reviewTrees.get(cwd),
    readTrace: (trace) => readFile(trace, "utf8").catch(() => ""),
    gitState,
    checkRuns,
    canned: (also) =>
      cannedTools(
        {
          parse: parseControlArgs,
          isControl: contracts.isMcpControlTool,
          plans,
          planMarkdown,
          activityTypes: contracts.ACTIVITY_TYPES,
        },
        { also },
      ),
  }),
);
