import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import type { DecisionRequest, DecisionResult } from "../bridge/index.js";
import type { DecisionEngine } from "./decision-model.js";
import { type DecisionReply, decisionHandler } from "./decision-worker.js";

const request = (state = "The tests failed."): DecisionRequest => ({
  requestId: randomUUID(),
  state,
  questions: [{ id: "failed", type: "boolean", instructions: "Did the tests fail?" }],
});
const result = (requestId: string) =>
  ({ requestId, model: "fake", answers: [], inputTokens: 1, milliseconds: 0 }) as DecisionResult;

it("loads the model once and answers requests in the order they arrived", async () => {
  const order: string[] = [];
  let release: () => void = () => {};
  const engine: DecisionEngine = {
    decide: async ({ requestId, state }) => {
      order.push(state);
      if (state === "first") await new Promise<void>((resolve) => (release = resolve));
      return result(requestId);
    },
  };
  const load = vi.fn(async () => engine);
  const replies: DecisionReply[] = [];
  const handle = decisionHandler(load, (reply) => replies.push(reply));
  const [first, second] = [request("first"), request("second")];
  void handle({ modelRoot: "/models", request: first });
  const done = handle({ modelRoot: "/models", request: second });
  await vi.waitFor(() => expect(order).toEqual(["first"]));
  release();
  await done;
  expect(order).toEqual(["first", "second"]);
  expect(replies).toEqual([
    { id: first.requestId, result: result(first.requestId) },
    { id: second.requestId, result: result(second.requestId) },
  ]);
  expect(load).toHaveBeenCalledExactlyOnceWith("/models");
});

it("sends only fixed messages and loads the model again after a failure", async () => {
  const failures = [
    new Error("ENOENT: /home/someone/models/encoder.onnx"),
    new Error('Decision question "next" has options that do not fit the model'),
  ];
  const load = vi.fn(async (): Promise<DecisionEngine> => {
    const failure = failures.shift();
    if (failure) throw failure;
    return { decide: async ({ requestId }) => result(requestId) };
  });
  const replies: DecisionReply[] = [];
  const handle = decisionHandler(load, (reply) => replies.push(reply));
  const sent = [request(), request(), request()];
  for (const item of sent) await handle({ modelRoot: "/models", request: item });
  expect(replies).toEqual([
    {
      id: sent[0]?.requestId,
      error: "Could not run the decision model. Check that the decision model files are readable.",
    },
    {
      id: sent[1]?.requestId,
      error: 'Decision question "next" has options that do not fit the model',
    },
    { id: sent[2]?.requestId, result: result(sent[2]?.requestId ?? "") },
  ]);
  expect(load).toHaveBeenCalledTimes(3);
});
