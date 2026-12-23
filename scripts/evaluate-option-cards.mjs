#!/usr/bin/env node
import { parseControlArgs, parseRelayDispatch } from "../dist/application/mcp-control.js";
import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { optionCardCases } from "./option-cards.mjs";

// Opt-in live eval: does an agent ask decisions on one option card with code60_ask_options, and
// does it work with the answer or the skip Code60 sends back (see option-cards.mjs)? Each case is
// one project chat or Relay conversation with Code60's own tool list; tools answer from canned data.
// Flags: see eval-live.mjs.

await runCheckedEval(
  "option-cards",
  optionCardCases({
    contracts,
    tools: () => ({
      parse: parseControlArgs,
      isControl: contracts.isMcpControlTool,
      activityTypes: contracts.ACTIVITY_TYPES,
    }),
    parseRelayDispatch,
    parseControlArgs,
  }),
);
