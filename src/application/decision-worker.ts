import type { DecisionRequest } from "../bridge/index.js";
import type { DecisionEngine } from "./decision-model.js";

/** One request to the sidecar. The model stays loaded between requests. */
export interface DecisionWork {
  modelRoot: string;
  request: DecisionRequest;
}

let engine: Promise<DecisionEngine> | undefined;
let queue: Promise<unknown> = Promise.resolve();

async function run(work: DecisionWork) {
  engine ??= import("./decision-model.js").then(({ loadDecisionModel }) =>
    loadDecisionModel(work.modelRoot),
  );
  return (await engine).decide(work.request);
}

process.on("message", (work: DecisionWork) => {
  const id = work.request.requestId;
  queue = queue
    .then(() => run(work))
    .then(
      (result) => process.send?.({ id, result }),
      (error: unknown) => {
        // A failed load must not be reused by the next request.
        engine = undefined;
        // Only our fixed validation errors cross IPC; never forward model/runtime payloads.
        const text =
          error instanceof Error && /^Decision question /.test(error.message)
            ? error.message
            : "Could not run the decision model. Check that the bundled model files are readable.";
        process.send?.({ id, error: text });
      },
    );
});
