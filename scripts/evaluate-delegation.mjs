#!/usr/bin/env node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseControlArgs } from "../dist/application/mcp-control.js";
import { PlanStore } from "../dist/application/plans.js";
import { planMarkdown } from "../dist/bridge/plans.js";
import * as contracts from "../dist/contracts/index.js";
import { delegationCases } from "./delegation.mjs";
import { runCheckedEval } from "./eval-live.mjs";

// Opt-in live eval: asked for a one-character fix, does the orchestrator hand it to a worker, or
// edit the file itself? Each case is one orchestrator turn with Code60's own tool server attached
// and the file in the session's folder. The tools answer from canned data, no worker runs, and
// the eval refuses every edit and shell command. Flags: see eval-live.mjs.

const root = await mkdtemp(join(tmpdir(), "code60-delegation-plans-"));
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
  await runCheckedEval("delegation", delegationCases({ contracts, tools, write }));
} finally {
  await rm(root, { recursive: true, force: true });
}
