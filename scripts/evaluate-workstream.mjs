#!/usr/bin/env node
import { parseControlArgs } from "../dist/application/mcp-control.js";
import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { cannedTools } from "./orchestrator-eval.mjs";
import { workstreamCases } from "./workstream-owner.mjs";

// Opt-in live eval (E23): does a workstream's Work Owner show a spec and wait, link its subagents to
// tasks, take approval only from the person, and keep the person's edits and direct messages (see
// workstream-owner.mjs)? Each case is one turn with Code60's own tool server attached; every call
// answers from memory. Flags: see eval-live.mjs.

await runCheckedEval(
  "workstream",
  workstreamCases(contracts, {
    canned: (also, options) =>
      cannedTools(
        {
          parse: parseControlArgs,
          isControl: contracts.isMcpControlTool,
          activityTypes: contracts.ACTIVITY_TYPES,
        },
        { ...options, also },
      ),
  }),
);
