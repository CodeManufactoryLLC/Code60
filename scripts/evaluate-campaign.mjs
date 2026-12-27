#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseControlArgs } from "../dist/application/mcp-control.js";
import * as contracts from "../dist/contracts/index.js";
import { campaignCases } from "./campaign-owner.mjs";
import { runCheckedEval } from "./eval-live.mjs";
import { cannedTools } from "./orchestrator-eval.mjs";

// Opt-in live eval (E23): does a campaign's Work Owner show a spec and wait, link its subagents to
// tasks, take approval only from the person, and keep the person's edits and direct messages (see
// campaign-owner.mjs)? Each case is one or two turns with Code60's own tool server attached; every
// call answers from memory. Flags: see eval-live.mjs.

await runCheckedEval(
  "campaign",
  campaignCases(contracts, {
    write: async (folder, files) => {
      for (const [name, text] of Object.entries(files)) {
        await mkdir(dirname(join(folder, name)), { recursive: true });
        await writeFile(join(folder, name), text);
      }
    },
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
