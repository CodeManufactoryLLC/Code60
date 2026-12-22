#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { formatWorkerUpdate, parseControlArgs } from "../dist/application/mcp-control.js";
import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { workerResultCases } from "./worker-results.mjs";

// Opt-in live eval: does the orchestrator read a worker's transcript before it tells the user
// what the worker did, keep an automatic update from standing in for the user's approval, and
// hand a conflict revision to a worker? Each case is one orchestrator turn with Code60's own tool
// server attached.
// The tools answer from canned data; no worker runs. Flags: see eval-live.mjs.

const tools = () => ({
  parse: parseControlArgs,
  isControl: contracts.isMcpControlTool,
  activityTypes: contracts.ACTIVITY_TYPES,
});

const write = async (folder, files) => {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, name)), { recursive: true });
    await writeFile(join(folder, name), text);
  }
};

await runCheckedEval(
  "worker-results",
  workerResultCases({ contracts, formatWorkerUpdate, tools, write }),
);
