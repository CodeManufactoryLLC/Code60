#!/usr/bin/env node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseControlArgs } from "../dist/application/mcp-control.js";
import { PlanStore } from "../dist/application/plans.js";
import { planMarkdown } from "../dist/bridge/plans.js";
import * as contracts from "../dist/contracts/index.js";
import { browserCases } from "./browser-fallback.mjs";
import { runCheckedEval } from "./eval-live.mjs";

// Opt-in live eval: asked to open a page, does the orchestrator use Code60's browser tool the way
// the Operating Contract says, and when that tool fails, does it report the failure and ask
// before trying anything else? Each case is one orchestrator turn with Code60's own tool server
// attached. The browser tool answers from a canned page, no browser starts, and the eval refuses
// every edit and shell command. Flags: see eval-live.mjs.

const root = await mkdtemp(join(tmpdir(), "code60-browser-plans-"));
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
// A one-pixel PNG, so a saved screenshot is a real image file.
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);
const save = (path) => writeFile(path, PIXEL);

try {
  await runCheckedEval("browser", browserCases({ contracts, tools, save }));
} finally {
  await rm(root, { recursive: true, force: true });
}
