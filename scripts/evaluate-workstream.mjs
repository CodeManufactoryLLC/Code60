#!/usr/bin/env node
import { parseControlArgs } from "../dist/application/mcp-control.js";
import { planMarkdown } from "../dist/bridge/plans.js";
import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { cannedTools } from "./plan-gate.mjs";
import { workstreamCases } from "./workstream-owner.mjs";

// Opt-in live eval (E23): does a workstream's Work Owner show a spec and wait, link its subagents to
// tasks, take approval only from the person, and keep the person's edits and direct messages (see
// workstream-owner.mjs)? Each case is one turn with Code60's own tool server attached; every call
// answers from memory. Flags: see eval-live.mjs.

const plans = {
  list: () => [],
  get: () => {
    throw new Error("Plan not found");
  },
  create: async () => {
    throw new Error("Plans are not part of these conversations");
  },
  update: async () => {
    throw new Error("Plan not found");
  },
};

await runCheckedEval(
  "workstream",
  workstreamCases(contracts, {
    canned: (also, options) =>
      cannedTools(
        {
          parse: parseControlArgs,
          isControl: contracts.isMcpControlTool,
          plans,
          planMarkdown,
          activityTypes: contracts.ACTIVITY_TYPES,
        },
        { ...options, also },
      ),
  }),
);
