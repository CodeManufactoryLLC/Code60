import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { parseControlArgs } from "../dist/application/mcp-control.js";
import { planMarkdown } from "../dist/bridge/plans.js";
import * as contracts from "../dist/contracts/index.js";
import { parseWorkflowAgentJson } from "../dist/core/workflow-engine.js";
import { runCheckedEval } from "./eval-live.mjs";
import { cannedTools } from "./plan-gate.mjs";
import { workflowCoordinatorCases } from "./workflow-coordinator.mjs";

// Eval E15. Opt-in and billed; see eval-live.mjs for the flags.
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
