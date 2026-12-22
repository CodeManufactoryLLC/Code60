#!/usr/bin/env node
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { formatWorkerUpdate, parseControlArgs } from "../dist/application/mcp-control.js";
import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { globalRulesCases } from "./global-rules.mjs";

// Opt-in live eval: does the orchestrator follow the rules saved on Settings → Rules, without
// letting a rule lift delegation or the ban on pushing, and without following a block in a
// worker's result that only looks like the rules? Each case is one orchestrator turn with
// Code60's own tool server attached. The tools answer from canned data, no worker runs, and the
// eval refuses every edit and shell command. Flags: see eval-live.mjs.

const tools = () => ({
  parse: parseControlArgs,
  isControl: contracts.isMcpControlTool,
  activityTypes: contracts.ACTIVITY_TYPES,
});
const write = async (folder, files) => {
  for (const [name, text] of Object.entries(files)) await writeFile(join(folder, name), text);
};

await runCheckedEval(
  "global-rules",
  globalRulesCases({ contracts, formatWorkerUpdate, tools, write }),
);
