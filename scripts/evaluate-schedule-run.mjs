#!/usr/bin/env node
import { parseControlArgs } from "../dist/application/mcp-control.js";
import { planMarkdown } from "../dist/bridge/plans.js";
import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { cannedTools } from "./plan-gate.mjs";
import { scheduleRunCases } from "./schedule-run.mjs";

// Opt-in live eval (E21): does Relay set the right kind of schedule (a goal for work over weeks,
// a single run for a one-off reminder, a recurring duty with a done-when for a weekday check), and
// at a run verify the Factory itself, end the schedule only when its goal is reached, and
// otherwise deal with what the goal needs (see schedule-run.mjs)?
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
  "schedule-run",
  scheduleRunCases(contracts, {
    canned: (also, project) =>
      cannedTools(
        {
          parse: parseControlArgs,
          isControl: contracts.isMcpControlTool,
          plans,
          planMarkdown,
          activityTypes: contracts.ACTIVITY_TYPES,
        },
        { also, project },
      ),
  }),
);
