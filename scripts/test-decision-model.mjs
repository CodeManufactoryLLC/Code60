import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Real-model smoke for the bundled Laya decision model. It needs the prepared model files and a
// build, so it is not part of the routine suite: `npm run test:decision:model`.
const models = join(fileURLToPath(new URL("../", import.meta.url)), "models");
// Any accidental online request fails, even when a machine has credentials or a warm cache.
globalThis.fetch = async () => {
  throw new Error("Network is forbidden in the offline decision smoke");
};
const { DecisionService } = await import("../dist/application/decision-service.js");
const service = new DecisionService(models);
assert.equal((await service.status()).available, true, "Run npm run prepare:models first");

const department = {
  id: "department",
  type: "choice",
  instructions: "Which department should handle this?",
  options: [
    { label: "billing", description: "invoices, payments, refunds" },
    { label: "technical", description: "bugs, outages, system errors" },
    { label: "other", description: "everything else" },
  ],
};
// Reference probabilities come from upstream's Python sequence and calibration code
// (rl_common.py, rl_agent_api.py) run on the same ONNX files with the `tokenizers` library, not
// from this implementation.
const cases = [
  {
    state:
      "Hi, we were billed twice for March. Please refund the duplicate today or we will cancel our plan.",
    questions: [
      department,
      {
        id: "urgency",
        type: "score",
        instructions: "How urgent is this?",
        levels: ["not urgent", "soon", "blocking"],
      },
      {
        id: "churn",
        type: "boolean",
        instructions: "Does the user threaten to cancel or leave?",
      },
    ],
    reference: [
      [0.9865, 0.008, 0.0055],
      [0.0389, 0.15, 0.8111],
      [0.121, 0.879],
    ],
    tokens: 59 + 49 + 56,
  },
  {
    state:
      "The agent changed the merge logic in src/git/worktree.ts. Then the test suite failed with 3 errors in src/git/worktree.test.ts.",
    questions: [
      {
        id: "next",
        type: "choice",
        instructions: "What must happen next?",
        options: [
          { label: "retry", description: "run the same step again without changes" },
          { label: "fix", description: "the agent must correct its own change" },
          { label: "escalate", description: "a person must decide" },
        ],
      },
      { id: "failed", type: "boolean", instructions: "Did the tests fail?" },
      {
        id: "area",
        type: "choice",
        instructions: "Which area?",
        options: [{ label: "git" }, { label: "ui" }],
      },
    ],
    reference: [
      [0.1744, 0.7499, 0.0757],
      [0.0392, 0.9608],
      [0.9853, 0.0147],
    ],
    tokens: 76 + 67 + 50,
  },
];

const timings = [];
try {
  for (const item of cases) {
    const started = performance.now();
    const result = await service.decide({
      requestId: randomUUID(),
      state: item.state,
      questions: item.questions,
    });
    timings.push({
      wallMs: Math.round(performance.now() - started),
      modelMs: result.milliseconds,
    });
    assert.equal(result.inputTokens, item.tokens, "Token sequences differ from upstream");
    for (const [index, answer] of result.answers.entries()) {
      const expected = item.reference[index];
      const actual =
        answer.type === "boolean"
          ? [1 - answer.probability, answer.probability]
          : answer.probabilities.map((entry) => entry.probability);
      for (const [option, probability] of expected.entries())
        assert.ok(
          Math.abs(actual[option] - probability) < 0.005,
          `${answer.id}: ${actual} differs from the upstream reference ${expected}`,
        );
      assert.equal(answer.stateTruncated, false);
    }
  }
  assert.equal(cases[0] && (await service.status()).loaded, true, "The model stays loaded");
  // A text longer than the 512-token window is cut, and the answer says so.
  const long = await service.decide({
    requestId: randomUUID(),
    state: "The invoice was charged twice. ".repeat(400),
    questions: [department],
  });
  assert.equal(long.inputTokens, 512);
  assert.equal(long.answers[0].stateTruncated, true);
  assert.equal(long.answers[0].choice, "billing");
  timings.push({ fullWindowMs: long.milliseconds });
  // Cancelling ends the model process without leaving a request behind.
  const cancelled = randomUUID();
  const running = service.decide({
    requestId: cancelled,
    state: cases[0].state,
    questions: [department],
  });
  await service.cancel(cancelled);
  await assert.rejects(running, /cancelled/);
  assert.deepEqual(
    { loaded: (await service.status()).loaded, operation: (await service.status()).operation },
    { loaded: false, operation: null },
  );
} finally {
  service.close();
}
console.log(`Decision model smoke passed ${JSON.stringify(timings)}`);
