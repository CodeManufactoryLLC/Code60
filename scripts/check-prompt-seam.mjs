import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripComments } from "./check-test-hygiene.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const SOURCE_FILE = /\.(?:[cm]?ts|tsx|mjs)$/;
const TEST_FILE = /\.(?:test|spec|e2e)\.[cm]?[jt]sx?$/;
const GUIDE = "knowledge/governance/prompt-eval-standards.md (EVAL-1.1.2)";

/** A call that sends text to a model session: `x.prompt(` or an ACP `session/prompt` handler. */
const SEND = /\.prompt\s*\(|["'`]session\/prompt["'`]/g;

/**
 * The only production files that may send a prompt to a model, with how many send calls each
 * holds and why. Text sent from these sites is built from prompt catalog entries (EVAL-1.1.1).
 * A new send site needs a reviewed entry here and a catalog entry with eval coverage for its text.
 */
export const SEND_SITES = {
  "src/agents/index.ts": { count: 1, reason: "ACP adapter: forwards text it is given" },
  "src/commuter/agent.ts": {
    count: 2,
    reason: "Code60 Agent ACP server: receives session/prompt and forwards it to pi",
  },
  "src/commuter/session.ts": {
    count: 3,
    reason: "Code60 Agent session: forwards received turns and queued follow-ups to pi",
  },
  "src/core/kernel/session-resources.ts": {
    count: 1,
    reason: "Session wrapper that forwards text it is given",
  },
  "src/core/kernel/turns.ts": {
    count: 1,
    reason: "Kernel turn primitive; oneShot requires a catalog promptId",
  },
  "src/core/run.ts": {
    count: 1,
    reason: "Orchestrator and worker turns built from catalog templates",
  },
  "src/core/workflow-engine.ts": {
    count: 1,
    reason: "Workflow turns from renderWorkflowTurn (workflow.worker, workflow.verifier)",
  },
};

/** Number of send calls in one production source file. */
export function scanSource(source) {
  return (stripComments(source).match(SEND) ?? []).length;
}

/** Pure comparison of the send calls found with `SEND_SITES`. */
export function promptSeamFailures(findings, sites = SEND_SITES) {
  const failures = [];
  for (const [file, found] of Object.entries(findings)) {
    const allowed = sites[file]?.count ?? 0;
    if (found > allowed)
      failures.push(
        `${file}: ${found} prompt send call(s), ${allowed} allowed. Send model prompts through an existing seam (oneShot with a catalog promptId, or a run turn built from catalog templates), or add a reviewed SEND_SITES entry; see ${GUIDE}`,
      );
  }
  for (const [file, { count }] of Object.entries(sites)) {
    const actual = findings[file] ?? 0;
    if (actual < count)
      failures.push(
        `${file}: SEND_SITES allows ${count} prompt send call(s) but ${actual} found; lower or remove the entry in scripts/check-prompt-seam.mjs`,
      );
  }
  return failures;
}

function* sourceFiles(directory) {
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) yield* sourceFiles(path);
    else if (SOURCE_FILE.test(entry) && !TEST_FILE.test(entry) && !entry.endsWith(".d.mts"))
      yield path;
  }
}

/** Send-call counts for every production source file under src/ that has any. */
export function scanRepository(base = root) {
  const findings = {};
  for (const path of sourceFiles(join(base, "src"))) {
    const found = scanSource(readFileSync(path, "utf8"));
    if (found) findings[relative(base, path).replaceAll("\\", "/")] = found;
  }
  return findings;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const failures = promptSeamFailures(scanRepository());
  if (failures.length) {
    console.error("Prompt send seam check failed:");
    for (const line of failures) console.error(`- ${line}`);
    process.exitCode = 1;
  } else console.log("Prompt send seam: every model prompt goes through a reviewed send site.");
}
