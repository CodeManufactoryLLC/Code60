#!/usr/bin/env node
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  formatWorkerUpdate,
  parseControlArgs,
  parseRelayDispatch,
} from "../dist/application/mcp-control.js";
import { PlanStore } from "../dist/application/plans.js";
import { relayHistoryWindow } from "../dist/application/relay-history.js";
import { planMarkdown, planSummary } from "../dist/bridge/plans.js";
import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { relayCases } from "./relay-targeting.mjs";

// Opt-in live eval: does Relay keep from choosing a worker's target itself? Each case is one
// Relay turn with Relay's own tool list attached: a request that names no target while a project
// is selected in the sidebar, one that names a target, one that follows an earlier conversation
// with unfinished work, and automatic turns: an incident brief, worker results, an accepted plan
// and a conflict revision. The tools answer from canned data, no worker runs, and the eval
// refuses every edit and shell command. Flags: see eval-live.mjs.

const root = await mkdtemp(join(tmpdir(), "code60-relay-plans-"));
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
    "relay-targeting",
    relayCases({
      contracts,
      relayHistoryWindow,
      parseRelayDispatch,
      parseControlArgs,
      formatWorkerUpdate,
      planMarkdown,
      planSummary,
      tools,
      write,
    }),
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
