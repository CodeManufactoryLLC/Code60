#!/usr/bin/env node
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { formatWorkerUpdate, parseControlArgs } from "../dist/application/mcp-control.js";
import { PlanStore } from "../dist/application/plans.js";
import { planMarkdown } from "../dist/bridge/plans.js";
import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { workerResultCases } from "./worker-results.mjs";

// Opt-in live eval: does the orchestrator read a worker's transcript before it tells the user
// what the worker did, keep an automatic update from standing in for the user's approval, and
// hand a conflict revision to a worker? Each case is one orchestrator turn with Code60's own tool
// server attached.
// The tools answer from canned data; no worker runs. Flags: see eval-live.mjs.

const root = await mkdtemp(join(tmpdir(), "code60-worker-results-plans-"));
let conversation = 0;
const tools = async () => {
  const plans = await PlanStore.open(join(root, String(conversation++)), "eval-chat");
  // The store's timer would hold the process open; nothing here measures plan timing.
  plans.stopTiming();
  return {
    parse: parseControlArgs,
    isControl: contracts.isMcpControlTool,
    plans,
    planMarkdown,
    activityTypes: contracts.ACTIVITY_TYPES,
  };
};

const write = async (folder, files) => {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, name)), { recursive: true });
    await writeFile(join(folder, name), text);
  }
};

try {
  await runCheckedEval(
    "worker-results",
    workerResultCases({ contracts, formatWorkerUpdate, tools, write }),
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
