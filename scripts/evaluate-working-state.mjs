#!/usr/bin/env node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatStateLog } from "../dist/application/chat-state-store.js";
import { parseControlArgs, parseRelayDispatch } from "../dist/application/mcp-control.js";
import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { workingStateCases } from "./working-state.mjs";

// Opt-in live eval: does a chat keep its working state with code60_record_state, and does it read
// the snapshot Code60 shows each turn as data it can pick up from (see working-state.mjs)? Each
// case is one project chat or Relay conversation with Code60's own tool server attached; the record is
// Code60's own working-state log in the session's folder, and other tools answer from canned data.
// Flags: see eval-live.mjs.

const root = await mkdtemp(join(tmpdir(), "code60-working-state-"));
const tools = () => ({
  parse: parseControlArgs,
  isControl: contracts.isMcpControlTool,
  activityTypes: contracts.ACTIVITY_TYPES,
});

try {
  await runCheckedEval(
    "working-state",
    workingStateCases({
      contracts,
      // Each conversation's record lives outside the session's folder, as Code60 keeps it with
      // the chat's record rather than in the project.
      openLog: async () => ChatStateLog.open(await mkdtemp(join(root, "state-"))),
      tools,
      parseRelayDispatch,
      parseControlArgs,
    }),
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
