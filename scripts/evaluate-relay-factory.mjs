#!/usr/bin/env node
import { DatabaseSync } from "node:sqlite";
import { parseControlArgs } from "../dist/application/mcp-control.js";
import { factoryStore } from "../dist/application/plugins/factory/store.js";
import {
  HostPlugins,
  migratePlugins,
  PLUGIN_MIGRATIONS,
  projectTaskStore,
  sqliteStore,
} from "../dist/application/plugins/index.js";
import { planMarkdown } from "../dist/bridge/plans.js";
import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { cannedTools } from "./plan-gate.mjs";
import { factoryLine, relayFactoryCases } from "./relay-factory.mjs";

// Opt-in live eval (E18): does Relay run a project's Factory line with judgment? Each case is one
// Relay turn with Code60's own tool server attached. The spec and Factory tools run Code60's
// Specs, Tasks and Factory plugins on an in-memory database seeded with the case's line; a build's
// workflow is canned; every other tool answers from canned data. Flags: see eval-live.mjs.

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

const modules = {
  HostPlugins,
  migratePlugins,
  PLUGIN_MIGRATIONS,
  sqliteStore,
  factoryStore,
  projectTaskStore,
  FACTORY_DEFAULT_SETTINGS: contracts.FACTORY_DEFAULT_SETTINGS,
  DatabaseSync,
};

await runCheckedEval(
  "relay-factory",
  relayFactoryCases(contracts, {
    line: (name) => factoryLine(modules, name),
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
