import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { DecisionRequest } from "../bridge/index.js";
import { type DecisionRuntime, loadDecisionModel } from "./decision-model.js";
import { BUNDLED_DECISION_MODEL, DECISION_MODEL_LABEL } from "./decision-model-info.js";

// A word-level tokenizer and a recorded runtime stand in for the 1.7 GB model files, so that the
// tensors this module builds and the way it reads the outputs can be checked exactly.
const special = ["[PAD]", "[CLS]", "[SEP]", "[MASK]", "[UNK]"];
const [PAD, CLS, SEP, MASK] = [0, 1, 2, 3];
const tokenizerJson = {
  version: "1.0",
  added_tokens: special.map((content, id) => ({
    id,
    content,
    single_word: false,
    lstrip: false,
    rstrip: false,
    normalized: false,
    special: true,
  })),
  normalizer: null,
  pre_tokenizer: { type: "WhitespaceSplit" },
  post_processor: null,
  decoder: null,
  model: {
    type: "WordLevel",
    vocab: Object.fromEntries(special.map((word, id) => [word, id])),
    unk_token: "[UNK]",
  },
};
const config = {
  max_len: 64,
  head_max_len: 48,
  temperature: [1, 1, 1],
  temperature_by_options: {},
};

let root: string;
let directory: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "code60-decision-model-"));
  directory = join(root, BUNDLED_DECISION_MODEL.id, BUNDLED_DECISION_MODEL.checkpoint);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "tokenizer.json"), JSON.stringify(tokenizerJson));
  await writeFile(join(directory, "rl_agent_config.json"), JSON.stringify(config));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

type Tensor = InstanceType<DecisionRuntime["Tensor"]>;
type Feeds = Record<string, Tensor>;
/** A runtime that records what each session received and answers with the given head output. */
function recorded(head: (feeds: Feeds) => Feeds) {
  const calls: { path: string; feeds: Feeds }[] = [];
  const created: { path: string; options: object }[] = [];
  class FakeTensor {
    constructor(
      readonly type: string,
      readonly data: BigInt64Array | Uint8Array | Float32Array,
      readonly dims: readonly number[],
    ) {}
  }
  const ort: DecisionRuntime = {
    Tensor: FakeTensor,
    InferenceSession: {
      create: async (path, options) => {
        created.push({ path, options });
        return {
          run: async (feeds) => {
            calls.push({ path, feeds });
            if (path.endsWith("head.onnx")) return head(feeds);
            const [batch = 0, length = 0] = feeds.input_ids?.dims ?? [];
            return {
              last_hidden_state: new FakeTensor("float32", new Float32Array(0), [
                batch,
                length,
                BUNDLED_DECISION_MODEL.hiddenSize,
              ]),
            };
          },
        };
      },
    },
  };
  return { ort, calls, created, tensor: FakeTensor };
}
const request = (): DecisionRequest => ({
  requestId: randomUUID(),
  state: "tests failed",
  questions: [
    {
      id: "next",
      type: "choice",
      instructions: "next",
      options: [{ label: "retry" }, { label: "fix" }, { label: "stop" }],
    },
    { id: "failed", type: "boolean", instructions: "failed" },
  ],
});
const numbers = (tensor: Tensor | undefined) => Array.from(tensor?.data ?? [], Number);

it("packs every question into one padded batch and reads each row of the output", async () => {
  const fake = recorded(() => ({
    // Row 0 has three options. Row 1 has two; its third value is padding and must be ignored.
    logits: new fake.tensor(
      "float32",
      new Float32Array([0, Math.log(2), 0, 0, Math.log(3), 99]),
      [2, 3],
    ),
    act_logits: new fake.tensor("float32", new Float32Array([0, 0, 5, -5]), [2, 2]),
  }));
  const engine = await loadDecisionModel(root, fake.ort);
  expect(fake.created.map(({ path }) => path)).toEqual([
    join(directory, "encoder.onnx"),
    join(directory, "head.onnx"),
  ]);
  expect(fake.created[0]?.options).toMatchObject({ executionProviders: ["cpu"] });

  const sent = request();
  const result = await engine.decide(sent);
  const [encoder, head] = fake.calls;
  // [CLS] choice question: next [SEP] [MASK] retry [MASK] fix [MASK] stop [SEP] tests failed [SEP]
  // [CLS] noul question: failed [SEP] [MASK] 7 words [MASK] 5 words [SEP] tests failed [SEP]
  expect(encoder?.feeds.input_ids?.dims).toEqual([2, 23]);
  const ids = numbers(encoder?.feeds.input_ids);
  const attention = numbers(encoder?.feeds.attention_mask);
  expect([ids[0], ids[4], ids[5], ids[7], ids[9], ids[11], ids[14]]).toEqual([
    CLS,
    SEP,
    MASK,
    MASK,
    MASK,
    SEP,
    SEP,
  ]);
  expect(attention.slice(0, 23)).toEqual([...Array(15).fill(1), ...Array(8).fill(0)]);
  expect(ids.slice(15, 23)).toEqual(Array(8).fill(PAD));
  expect(attention.slice(23)).toEqual(Array(23).fill(1));

  expect(head?.feeds.hidden_states?.dims).toEqual([2, 23, BUNDLED_DECISION_MODEL.hiddenSize]);
  expect(head?.feeds.attention_mask).toBe(encoder?.feeds.attention_mask);
  expect(head?.feeds.marker_pos?.dims).toEqual([2, 3]);
  expect(numbers(head?.feeds.marker_pos)).toEqual([5, 7, 9, 5, 13, 0]);
  expect(numbers(head?.feeds.marker_mask)).toEqual([1, 1, 1, 1, 1, 0]);
  expect(head?.feeds.qtype?.dims).toEqual([2, 1]);
  expect(numbers(head?.feeds.qtype)).toEqual([0, 2]);

  expect(result).toMatchObject({
    requestId: sent.requestId,
    model: DECISION_MODEL_LABEL,
    inputTokens: 15 + 23,
  });
  expect(result.answers).toEqual([
    {
      id: "next",
      type: "choice",
      choice: "fix",
      probabilities: [
        { label: "retry", probability: 0.25 },
        { label: "fix", probability: 0.5 },
        { label: "stop", probability: 0.25 },
      ],
      confidence: expect.any(Number),
      actProbability: 0.5,
      stateTruncated: false,
    },
    {
      id: "failed",
      type: "boolean",
      probability: 0.75,
      confidence: expect.any(Number),
      actProbability: 1,
      stateTruncated: false,
    },
  ]);
});

it("rejects model output of an unexpected shape", async () => {
  const fake = recorded(() => ({
    logits: new fake.tensor("float32", new Float32Array(2), [2, 1]),
    act_logits: new fake.tensor("float32", new Float32Array(4), [2, 2]),
  }));
  const engine = await loadDecisionModel(root, fake.ort);
  await expect(engine.decide(request())).rejects.toThrow("Unexpected decision model output");
  const missing = recorded(() => ({}));
  await expect((await loadDecisionModel(root, missing.ort)).decide(request())).rejects.toThrow(
    "Unexpected decision model output",
  );
});

it("rejects a tokenizer or configuration that is not the checkpoint's", async () => {
  const fake = recorded(() => ({}));
  await writeFile(
    join(directory, "tokenizer.json"),
    JSON.stringify({ ...tokenizerJson, added_tokens: tokenizerJson.added_tokens.slice(0, 3) }),
  );
  await expect(loadDecisionModel(root, fake.ort)).rejects.toThrow(
    "Invalid decision model tokenizer",
  );
  await writeFile(join(directory, "rl_agent_config.json"), JSON.stringify({ max_len: 0 }));
  await expect(loadDecisionModel(root, fake.ort)).rejects.toThrow(
    "Invalid decision model configuration",
  );
  expect(fake.created).toEqual([]);
});
