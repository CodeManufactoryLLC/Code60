import * as contracts from "../dist/contracts/index.js";
import { memoryGenerationPrompt, validateMemoryGeneration } from "../dist/core/agent-memory.js";
import { checkpointCases } from "./checkpoint-extraction.mjs";
import { runCheckedEval } from "./eval-live.mjs";
import { pendingFlag } from "./eval-support.mjs";

// Eval E2. Opt-in and billed; see eval-live.mjs for the flags.
// Usage: npm run test:checkpoint:live -- [flags]

// --pending runs the cases held out of the suite instead of the suite, and is never recorded.
const { pending, argv } = pendingFlag(process.argv);
process.argv = argv;

await runCheckedEval(
  "checkpoint-extraction",
  checkpointCases({ contracts, memoryGenerationPrompt, validateMemoryGeneration, pending }),
);
