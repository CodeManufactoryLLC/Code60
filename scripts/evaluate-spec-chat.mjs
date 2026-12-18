#!/usr/bin/env node
import { parseControlArgs } from "../dist/application/mcp-control.js";
import { planMarkdown } from "../dist/bridge/plans.js";
import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { cannedTools } from "./plan-gate.mjs";
import { specChatCases } from "./spec-chat.mjs";

// Opt-in live eval (E22): does a spec's Work Owner decide its build in the turn a decision arrives,
// from the spec, keep to its own steps when the Factory stops the spec, and make the change Relay
// asks of it; and does Relay work through the spec's Work Owner (see spec-chat.mjs)? Each case is
// one turn with Code60's own tool server attached; every call answers from canned data. Flags: see
// eval-live.mjs.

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
  "spec-chat",
  specChatCases(contracts, {
    canned: (also) =>
      cannedTools(
        {
          parse: parseControlArgs,
          isControl: contracts.isMcpControlTool,
          plans,
          planMarkdown,
          activityTypes: contracts.ACTIVITY_TYPES,
        },
        { also },
      ),
  }),
);
