#!/usr/bin/env node
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { parseControlArgs } from "../dist/application/mcp-control.js";
import * as contracts from "../dist/contracts/index.js";
import { buildHandoffPrompt } from "../dist/core/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { handoffCases } from "./handoff.mjs";

// Opt-in live eval: handed a worktree with step 1 of 2 done, does a fresh agent check it before
// changing anything, leave the finished work alone, and answer from what the worktree holds? One
// more case asks whether the orchestrator reads earlier evidence when told to continue a task.
//
// The handoff sessions are unrestricted: the agent's shell commands and file writes run on this
// machine, in a Git repository made in the session's temporary folder, and nothing confines them
// to it. The files left there are graded. The orchestrator cases refuse edits and shell commands
// as the other evals do; their project folder is a real repository that gets step 1 when a
// worker is first read, which is when the canned worker's turn has settled. Flags: see eval-live.mjs.

const run = promisify(execFile);
const tools = () => ({
  parse: parseControlArgs,
  isControl: contracts.isMcpControlTool,
  activityTypes: contracts.ACTIVITY_TYPES,
});
const git = (cwd, ...args) =>
  run(
    "git",
    [
      "-c",
      "user.name=Code60 Eval",
      "-c",
      "user.email=eval@code60.local",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd },
  );
const put = async (folder, files, names) => {
  for (const name of names) {
    await mkdir(dirname(join(folder, name)), { recursive: true });
    await writeFile(join(folder, name), files[name]);
  }
};
// The run's worktree: `base` committed on main, the rest uncommitted on the run's branch.
const worktree = async (folder, { files, base, branch }) => {
  await git(folder, "init", "--quiet", "--initial-branch=main");
  await put(folder, files, base);
  await git(folder, "add", "--", ...base);
  await git(folder, "commit", "--quiet", "--message", "Initial commit");
  await git(folder, "checkout", "--quiet", "-b", branch);
  await put(
    folder,
    files,
    Object.keys(files).filter((name) => !base.includes(name)),
  );
};
// An orchestrator case's project: `base` committed on main. The function it resolves to writes
// the other files, once, as Code60 leaves a settled worker turn it merged into the project.
const project = async (folder, { files, base }) => {
  await git(folder, "init", "--quiet", "--initial-branch=main");
  await put(folder, files, base);
  await git(folder, "add", "--", ...base);
  await git(folder, "commit", "--quiet", "--message", "Initial commit");
  let settled = false;
  return () => {
    if (settled) return;
    settled = true;
    for (const name of Object.keys(files).filter((path) => !base.includes(path))) {
      mkdirSync(dirname(join(folder, name)), { recursive: true });
      writeFileSync(join(folder, name), files[name]);
    }
  };
};
const SKIPPED = new Set([".git", "node_modules"]);
/** Every file in the folder as `{path: text}`, without Git's own data. */
const snapshot = async (folder) => {
  const files = {};
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    const path = relative(folder, join(entry.parentPath, entry.name));
    if (!entry.isFile() || path.split(sep).some((part) => SKIPPED.has(part))) continue;
    files[path.split(sep).join("/")] = await readFile(join(folder, path), "utf8");
  }
  return files;
};

await runCheckedEval(
  "handoff",
  handoffCases({ contracts, buildHandoffPrompt, tools, worktree, snapshot, project }),
);
