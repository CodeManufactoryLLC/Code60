import * as contracts from "../dist/contracts/index.js";
import { runCheckedEval } from "./eval-live.mjs";
import { factoryReviewCases } from "./factory-review.mjs";

// E16 in ad-hoc-plans/prompt-eval-claims.md. Opt-in and billed; see eval-live.mjs for the flags.
// Usage: npm run test:factory-review:live -- [flags]
await runCheckedEval("factory-review", factoryReviewCases(contracts));
