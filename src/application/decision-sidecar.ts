import { decisionHandler } from "./decision-worker.js";

// Entry point of the decision model process. Inference is imported only here, on first use.
process.on(
  "message",
  decisionHandler(
    (modelRoot) =>
      import("./decision-model.js").then(({ loadDecisionModel }) => loadDecisionModel(modelRoot)),
    (reply) => process.send?.(reply),
  ),
);
