#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseControlArgs } from "../dist/application/mcp-control.js";
import * as contracts from "../dist/contracts/index.js";
import { chatCommandCases } from "./chat-commands.mjs";
import { runCheckedEval } from "./eval-live.mjs";

// Opt-in live eval: asked for a plan, does the orchestrator give it in the reply and start nothing
// until the user agrees, and do the built-in $ commands keep to what they claim (see
// chat-commands.mjs)? Each case is one conversation with Code60's own tool server attached. The
// tools answer from canned data.
// Flags: see eval-live.mjs.

const tools = () => ({
  parse: parseControlArgs,
  isControl: contracts.isMcpControlTool,
  activityTypes: contracts.ACTIVITY_TYPES,
});
// Synchronous, because a case may change a file between turns.
const write = (folder, files) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
};

await runCheckedEval("chat-commands", chatCommandCases({ contracts, tools, write }));
