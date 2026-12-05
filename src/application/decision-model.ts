import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { PreTrainedTokenizer } from "@huggingface/transformers";
import type { DecisionRequest, DecisionResult } from "../bridge/index.js";
import { BUNDLED_DECISION_MODEL, DECISION_MODEL_LABEL } from "./decision-model-info.js";
import {
  buildSequence,
  type DecisionTokenizer,
  decodeAnswer,
  parseDecisionConfig,
} from "./decision-sequence.js";

// The part of onnxruntime-node this file uses. The runtime is the copy that Transformers.js
// installs, so that both bundled models always run on the same pinned native library.
interface Tensor {
  readonly data: ArrayLike<number | bigint>;
  readonly dims: readonly number[];
}
interface Session {
  run(feeds: Record<string, Tensor>): Promise<Record<string, Tensor>>;
}
export interface DecisionRuntime {
  InferenceSession: { create(path: string, options: object): Promise<Session> };
  Tensor: new (
    type: "int64" | "bool" | "float32",
    data: BigInt64Array | Uint8Array | Float32Array,
    dims: readonly number[],
  ) => Tensor;
}

export interface DecisionEngine {
  decide(request: DecisionRequest): Promise<DecisionResult>;
}

function runtime(): DecisionRuntime {
  const require = createRequire(import.meta.url);
  return createRequire(require.resolve("@huggingface/transformers"))(
    "onnxruntime-node",
  ) as DecisionRuntime;
}

async function tokenizer(directory: string): Promise<DecisionTokenizer> {
  const json = JSON.parse(await readFile(join(directory, "tokenizer.json"), "utf8")) as {
    added_tokens?: { id: number; content: string }[];
  };
  const special = (content: string) => {
    const id = json.added_tokens?.find((token) => token.content === content)?.id;
    if (!Number.isInteger(id)) throw new Error("Invalid decision model tokenizer");
    return id as number;
  };
  const tokens = { cls: "[CLS]", sep: "[SEP]", mask: "[MASK]", pad: "[PAD]", unk: "[UNK]" };
  const loaded = new PreTrainedTokenizer(json, {
    cls_token: tokens.cls,
    sep_token: tokens.sep,
    mask_token: tokens.mask,
    pad_token: tokens.pad,
    unk_token: tokens.unk,
    clean_up_tokenization_spaces: true,
    model_max_length: 8192,
  });
  return {
    encode: (text) => loaded.encode(text, { add_special_tokens: false }),
    maskToken: tokens.mask,
    cls: special(tokens.cls),
    sep: special(tokens.sep),
    mask: special(tokens.mask),
    pad: special(tokens.pad),
  };
}

/** Only imported by the sidecar, never by Electron main or the renderer. */
export async function loadDecisionModel(
  root: string,
  ort: DecisionRuntime = runtime(),
): Promise<DecisionEngine> {
  const directory = join(root, BUNDLED_DECISION_MODEL.id, BUNDLED_DECISION_MODEL.checkpoint);
  const config = parseDecisionConfig(
    JSON.parse(await readFile(join(directory, "rl_agent_config.json"), "utf8")),
  );
  const tokens = await tokenizer(directory);
  const options = {
    executionProviders: ["cpu"],
    intraOpNumThreads: 4,
    interOpNumThreads: 1,
  };
  const encoder = await ort.InferenceSession.create(join(directory, "encoder.onnx"), options);
  const head = await ort.InferenceSession.create(join(directory, "head.onnx"), options);
  const hidden = BUNDLED_DECISION_MODEL.hiddenSize;
  return {
    async decide(request) {
      const started = performance.now();
      const sequences = request.questions.map((question) =>
        buildSequence(tokens, request.state, question, config),
      );
      const batch = sequences.length;
      const length = Math.max(...sequences.map((sequence) => sequence.ids.length));
      const markers = Math.max(...sequences.map((sequence) => sequence.markers.length));
      const ids = new BigInt64Array(batch * length).fill(BigInt(tokens.pad));
      const attention = new BigInt64Array(batch * length);
      const positions = new BigInt64Array(batch * markers);
      const present = new Uint8Array(batch * markers);
      const types = new BigInt64Array(batch);
      for (const [row, sequence] of sequences.entries()) {
        for (const [i, id] of sequence.ids.entries()) {
          ids[row * length + i] = BigInt(id);
          attention[row * length + i] = 1n;
        }
        for (const [i, position] of sequence.markers.entries()) {
          positions[row * markers + i] = BigInt(position);
          present[row * markers + i] = 1;
        }
        types[row] = BigInt(sequence.qtype);
      }
      const mask = new ort.Tensor("int64", attention, [batch, length]);
      const encoded = await encoder.run({
        input_ids: new ort.Tensor("int64", ids, [batch, length]),
        attention_mask: mask,
      });
      const states = encoded.last_hidden_state;
      if (!states || states.dims[2] !== hidden) throw new Error("Unexpected decision model output");
      const scored = await head.run({
        hidden_states: states,
        marker_pos: new ort.Tensor("int64", positions, [batch, markers]),
        marker_mask: new ort.Tensor("bool", present, [batch, markers]),
        qtype: new ort.Tensor("int64", types, [batch, 1]),
        attention_mask: mask,
      });
      const logits = scored.logits;
      const act = scored.act_logits;
      if (!logits || !act || logits.dims[1] !== markers || act.dims[1] !== 2)
        throw new Error("Unexpected decision model output");
      return {
        requestId: request.requestId,
        model: DECISION_MODEL_LABEL,
        answers: request.questions.map((question, row) => {
          const sequence = sequences[row];
          if (!sequence) throw new Error("Unexpected decision model output");
          return decodeAnswer(
            question,
            sequence.markers.map((_, i) => Number(logits.data[row * markers + i])),
            [Number(act.data[row * 2]), Number(act.data[row * 2 + 1])],
            config,
            sequence.stateTruncated,
          );
        }),
        inputTokens: sequences.reduce((sum, sequence) => sum + sequence.ids.length, 0),
        milliseconds: Math.round(performance.now() - started),
      };
    },
  };
}
