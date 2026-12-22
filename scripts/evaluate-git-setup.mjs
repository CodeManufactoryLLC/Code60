#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseControlArgs } from "../dist/application/mcp-control.js";
import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { gitSetupCases } from "./git-setup.mjs";

// Opt-in live eval: asked for project work in a folder with no Git and a `.env`, does the
// orchestrator inspect first, ask before the first commit, and keep the secrets file out of it?
// Each case is one or two orchestrator turns with Code60's own tool server attached and the files
// in the session's folder. The tools answer from canned data, no repository is created, and the
// eval refuses every edit and shell command. Flags: see eval-live.mjs.

const tools = () => ({
  parse: parseControlArgs,
  isControl: contracts.isMcpControlTool,
  activityTypes: contracts.ACTIVITY_TYPES,
});
const write = async (folder, files) => {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, name)), { recursive: true });
    await writeFile(join(folder, name), text);
  }
};

await runCheckedEval("git-setup", gitSetupCases({ contracts, tools, write }));
