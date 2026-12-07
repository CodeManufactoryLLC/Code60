import * as contracts from "../dist/contracts/index.js";
import { chatTitleFromReply } from "../dist/core/chat-title.js";
import { runCheckedEval } from "./eval-live.mjs";
import { utilityCases } from "./utility-outputs.mjs";

// E3 in ad-hoc-plans/prompt-eval-claims.md. Opt-in and billed; see eval-live.mjs for the flags.
// Usage: npm run test:utility:live -- [flags]
await runCheckedEval("utility-outputs", utilityCases(contracts, chatTitleFromReply));
