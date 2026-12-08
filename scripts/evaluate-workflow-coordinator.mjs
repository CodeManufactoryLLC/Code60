import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import * as contracts from "../dist/contracts/index.js";
import { parseWorkflowAgentJson } from "../dist/core/workflow-engine.js";
import { runCheckedEval } from "./eval-live.mjs";
import { workflowCoordinatorCases } from "./workflow-coordinator.mjs";

// E15 in ad-hoc-plans/prompt-eval-claims.md. Opt-in and billed; see eval-live.mjs for the flags.
// Usage: npm run test:workflow-coordinator:live -- [flags]
//
// The merge conflict, stage check, repair and verifier sessions are unrestricted: the agent's shell
// commands and file writes run on this machine, in the session's temporary folder, and nothing
// confines them to it. The files left there are graded. The other sessions refuse edits and
// shell commands as the other evals do.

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
/** Runs the stage's check as Code60's verifier would, and says whether it passed. */
const passes = (folder, script) =>
  run(process.execPath, [script], { cwd: folder, timeout: 30_000 }).then(
    () => true,
    () => false,
  );

await runCheckedEval(
  "workflow-coordinator",
  workflowCoordinatorCases({ contracts, parse: parseWorkflowAgentJson, write, snapshot, passes }),
);
