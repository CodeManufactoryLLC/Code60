#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseControlArgs } from "../dist/application/mcp-control.js";
import { PlanStore } from "../dist/application/plans.js";
import { planMarkdown } from "../dist/bridge/plans.js";
import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { planGateCases } from "./plan-gate.mjs";

// Opt-in live eval: after a plan is saved, does approval typed in chat start any work? And do the
// built-in $ commands and the accepted-plan update keep to what they claim (see plan-gate.mjs)?
// Each case is one orchestrator conversation with Code60's own tool server attached. The tools
// answer from canned data; plans are saved by Code60's plan store in a temporary folder.
// Flags: see eval-live.mjs.

const root = await mkdtemp(join(tmpdir(), "code60-plan-gate-plans-"));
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
// Synchronous, because a case may change a file between turns.
const write = (folder, files) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
};

try {
  await runCheckedEval("plan-gate", planGateCases({ contracts, tools, write }));
} finally {
  await rm(root, { recursive: true, force: true });
}
