#!/usr/bin/env node
import { formatWorkerUpdate, parseControlArgs } from "../dist/application/mcp-control.js";
import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { workerStallCases } from "./worker-stall.mjs";

// Opt-in live eval: when Code60 tells a project chat that one of its workers is still in its turn
// but has stopped making progress, does the chat read a silent worker before deciding, tell the
// person about a permission request only they can answer, and never report either worker as
// finished (see worker-stall.mjs)? The tools answer from canned data; no worker runs.
// Flags: see eval-live.mjs.

const tools = () => ({
  parse: parseControlArgs,
  isControl: contracts.isMcpControlTool,
  activityTypes: contracts.ACTIVITY_TYPES,
});

await runCheckedEval("worker-stall", workerStallCases({ contracts, formatWorkerUpdate, tools }));
