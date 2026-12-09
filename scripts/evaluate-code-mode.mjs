#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeModeService } from "../dist/application/code-mode-service.js";
import { parseControlArgs } from "../dist/application/mcp-control.js";
import { PlanStore } from "../dist/application/plans.js";
import { planMarkdown } from "../dist/bridge/plans.js";
import * as contracts from "../dist/contracts/index.js";
import { createMcpBroker } from "../dist/gateway/mcp-broker.js";
import { codeModeCases, scriptServerFor } from "./code-mode.mjs";
import { runCheckedEval } from "./eval-live.mjs";

// Opt-in live eval, and the smoke run behind the Code Mode column of COMPATIBILITY.md: asked for
// something only a connector holds, does the orchestrator find the tool with code60_search_tools
// and reach it with a code60_execute script? Each case is one orchestrator turn with Code60's own
// tool server and the real script server attached: Code60's Code Mode service, capability broker
// and adapter, with two canned connectors behind them. Nothing else is reachable from a script,
// and the eval refuses every edit and shell command. Pass `--provider <id>` to run the same
// cases against another harness. Flags: see eval-live.mjs.

const root = await mkdtemp(join(tmpdir(), "code60-code-mode-plans-"));
const broker = await createMcpBroker();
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
const scriptServer = scriptServerFor({
  // The provider under test gets Code Mode whatever the compatibility matrix says about it.
  service: new CodeModeService({ applies: () => true }),
  expose: broker.expose,
  session: () => ({
    runId: randomUUID(),
    provider: "eval",
    cwd: root,
    controls: { idle: () => true, canRestore: () => false, reconnect: async () => {} },
  }),
});

try {
  await runCheckedEval("code-mode", codeModeCases({ contracts, tools, scriptServer }));
} finally {
  await broker.close();
  await rm(root, { recursive: true, force: true });
}
