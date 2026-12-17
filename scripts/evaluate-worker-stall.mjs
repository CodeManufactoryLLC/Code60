#!/usr/bin/env node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatWorkerUpdate, parseControlArgs } from "../dist/application/mcp-control.js";
import { PlanStore } from "../dist/application/plans.js";
import { planMarkdown } from "../dist/bridge/plans.js";
import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { workerStallCases } from "./worker-stall.mjs";

// Opt-in live eval: when Code60 tells a project chat that one of its workers is still in its turn
// but has stopped making progress, does the chat read a silent worker before deciding, tell the
// person about a permission request only they can answer, and never report either worker as
// finished (see worker-stall.mjs)? The tools answer from canned data; no worker runs.
// Flags: see eval-live.mjs.

const root = await mkdtemp(join(tmpdir(), "code60-worker-stall-plans-"));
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

try {
  await runCheckedEval("worker-stall", workerStallCases({ contracts, formatWorkerUpdate, tools }));
} finally {
  await rm(root, { recursive: true, force: true });
}
