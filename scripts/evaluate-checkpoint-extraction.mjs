import * as contracts from "../dist/contracts/index.js";
import { memoryGenerationPrompt, validateMemoryGeneration } from "../dist/core/agent-memory.js";
import { checkpointCases } from "./checkpoint-extraction.mjs";
import { runCheckedEval } from "./eval-live.mjs";

// E2 in ad-hoc-plans/prompt-eval-claims.md. Opt-in and billed; see eval-live.mjs for the flags.
// Usage: npm run test:checkpoint:live -- [flags]
await runCheckedEval(
  "checkpoint-extraction",
  checkpointCases({ contracts, memoryGenerationPrompt, validateMemoryGeneration }),
);
