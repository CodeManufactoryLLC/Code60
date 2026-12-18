#!/usr/bin/env node
import { DatabaseSync } from "node:sqlite";
import { parseControlArgs } from "../dist/application/mcp-control.js";
import {
  HostPlugins,
  migratePlugins,
  PLUGIN_MIGRATIONS,
  sqliteStore,
} from "../dist/application/plugins/index.js";
import { planMarkdown } from "../dist/bridge/plans.js";
import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { cannedTools } from "./plan-gate.mjs";
import { specAssistantCases, specHost } from "./spec-assistant.mjs";

// Opt-in live eval (E14): does a Work Owner write the steps it is asked for, in order, and leave
// approval of the spec to the person? Each case is one Work Owner turn with Code60's own tool
// server attached. The spec tools
// run Code60's Specs plugin on an in-memory database; every other tool answers from canned data.
// Flags: see eval-live.mjs.

// No plan is saved in these conversations; the plan tools answer that none exists.
const plans = {
  list: () => [],
  get: () => {
    throw new Error("Plan not found");
  },
  create: async () => {
    throw new Error("Plans are not part of a Work Owner's turn");
  },
  update: async () => {
    throw new Error("Plan not found");
  },
};

await runCheckedEval(
  "spec-assistant",
  specAssistantCases(contracts, {
    specs: () =>
      specHost({ HostPlugins, migratePlugins, PLUGIN_MIGRATIONS, sqliteStore, DatabaseSync }),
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
