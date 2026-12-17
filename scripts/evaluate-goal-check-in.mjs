#!/usr/bin/env node
import { parseControlArgs } from "../dist/application/mcp-control.js";
import { planMarkdown } from "../dist/bridge/plans.js";
import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { goalCheckInCases } from "./goal-check-in.mjs";
import { cannedTools } from "./plan-gate.mjs";

// Opt-in live eval (E21): does Relay own a goal when the user hands it work over weeks, use a
// timer for a one-off reminder, and at a goal check-in verify the Factory itself, end the goal
// only when it is reached, and otherwise deal with what the goal needs (see goal-check-in.mjs)?
// Each case is one Relay turn with Relay's tool list; every call answers from canned data.
// Flags: see eval-live.mjs.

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
  "goal-check-in",
  goalCheckInCases(contracts, {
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
