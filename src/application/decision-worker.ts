import type { DecisionRequest, DecisionResult } from "../bridge/index.js";
import type { DecisionEngine } from "./decision-model.js";

/** One request to the sidecar. The model stays loaded between requests. */
export interface DecisionWork {
  modelRoot: string;
  request: DecisionRequest;
}
export type DecisionReply = { id: string; result?: DecisionResult; error?: string };

/**
 * Answers requests one at a time with a model that is loaded on the first request and kept.
 * A failed load is not kept, so the next request tries again.
 */
export function decisionHandler(
  load: (modelRoot: string) => Promise<DecisionEngine>,
  send: (reply: DecisionReply) => void,
) {
  let engine: Promise<DecisionEngine> | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  return (work: DecisionWork) => {
    const id = work.request.requestId;
    queue = queue
      .then(async () => {
        engine ??= load(work.modelRoot);
        return (await engine).decide(work.request);
      })
      .then(
        (result) => send({ id, result }),
        (error: unknown) => {
          engine = undefined;
          // Only our fixed validation errors cross IPC; never forward model/runtime payloads.
          const text =
            error instanceof Error && /^Decision question /.test(error.message)
              ? error.message
              : "Could not run the decision model. Check that the decision model files are readable.";
          send({ id, error: text });
        },
      );
    return queue;
  };
}
