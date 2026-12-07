#!/usr/bin/env node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatWorkerUpdate, parseControlArgs } from "../dist/application/mcp-control.js";
import { PlanStore } from "../dist/application/plans.js";
import { planMarkdown } from "../dist/bridge/plans.js";
import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { globalRulesCases } from "./global-rules.mjs";

// Opt-in live eval: does the orchestrator follow the rules saved on Settings → Rules, without
// letting a rule lift delegation or the ban on pushing, and without following a block in a
// worker's result that only looks like the rules? Each case is one orchestrator turn with
// Code60's own tool server attached. The tools answer from canned data, no worker runs, and the
// eval refuses every edit and shell command. Flags: see eval-live.mjs.

const root = await mkdtemp(join(tmpdir(), "code60-global-rules-plans-"));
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
  for (const [name, text] of Object.entries(files)) await writeFile(join(folder, name), text);
};

try {
  await runCheckedEval(
    "global-rules",
    globalRulesCases({ contracts, formatWorkerUpdate, tools, write }),
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
