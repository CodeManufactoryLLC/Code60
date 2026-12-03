import * as contracts from "../dist/contracts/index.js";
import { parseMemoryStatements } from "../dist/core/episodic-memory.js";
import { episodicCases } from "./episodic-extraction.mjs";
import { runCheckedEval } from "./eval-live.mjs";

// E4 in ad-hoc-plans/prompt-eval-claims.md. Opt-in and billed; see eval-live.mjs for the flags.
// Usage: npm run test:episodic:live -- [flags]
await runCheckedEval("episodic-extraction", episodicCases(contracts, parseMemoryStatements));
