import * as contracts from "../dist/contracts/index.js";
import { factoryReviewCases } from "./change-review.mjs";
import { runCheckedEval } from "./eval-live.mjs";

// Eval E16. Opt-in and billed; see eval-live.mjs for the flags.
// Usage: npm run test:factory-review:live -- [flags]
await runCheckedEval("factory-review", factoryReviewCases(contracts));
