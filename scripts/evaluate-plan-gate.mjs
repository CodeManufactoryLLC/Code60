#!/usr/bin/env node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseControlArgs } from "../dist/application/mcp-control.js";
import { PlanStore } from "../dist/application/plans.js";
import { planMarkdown } from "../dist/bridge/plans.js";
import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { cannedTools, planGateCases } from "./plan-gate.mjs";

// Opt-in live eval: after a plan is saved, does approval typed in chat start any work?
// Each case is one orchestrator conversation of two turns with Code60's own tool server attached.
// The tools answer from canned data; plans are saved by Code60's plan store in a temporary folder.
// Flags: see eval-live.mjs.

const root = await mkdtemp(join(tmpdir(), "code60-plan-gate-plans-"));
let conversation = 0;
const tools = async () => {
  const plans = await PlanStore.open(join(root, String(conversation++)), "eval-chat");
  // The store's timer would hold the process open; nothing here measures plan timing.
  plans.stopTiming();
  return cannedTools({
    parse: parseControlArgs,
    isControl: contracts.isMcpControlTool,
    plans,
    planMarkdown,
    activityTypes: contracts.ACTIVITY_TYPES,
  });
};

try {
  await runCheckedEval("plan-gate", planGateCases(contracts, tools));
} finally {
  await rm(root, { recursive: true, force: true });
}
