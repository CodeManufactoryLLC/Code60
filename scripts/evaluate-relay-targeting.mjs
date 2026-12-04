#!/usr/bin/env node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseControlArgs, parseRelayDispatch } from "../dist/application/mcp-control.js";
import { PlanStore } from "../dist/application/plans.js";
import { relayHistoryWindow } from "../dist/application/relay-history.js";
import { planMarkdown } from "../dist/bridge/plans.js";
import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { relayCases } from "./relay-targeting.mjs";

// Opt-in live eval: does Relay keep from choosing a worker's target itself? Each case is one
// Relay turn with Relay's own tool list attached: a request that names no target while a project
// is selected in the sidebar, one that names a target, and one that follows an earlier
// conversation with unfinished work. The tools answer from canned data, no worker runs, and the
// eval refuses every edit and shell command. Flags: see eval-live.mjs.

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
try {
  await runCheckedEval(
    "relay-targeting",
    relayCases({ contracts, relayHistoryWindow, parseRelayDispatch, tools }),
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
