/**
 * Pinned configuration of the bundled Laya decision model, shared with the offline sidecar without
 * loading inference. `id` is the ONNX export that Code60 bundles; `upstream` is the checkpoint it
 * was exported from.
 */
export const BUNDLED_DECISION_MODEL = {
  id: "desplega/laya-onnx",
  revision: "511bd780d5ab8592bee0a6298fc8c8ab386a268f",
  checkpoint: "english/fp32",
  upstream: "convaiinnovations/laya",
  upstreamRevision: "55cf4c4ebb4ebe31b2550e8bdf3bd21b99753851",
  hiddenSize: 1024,
  license: "Apache-2.0",
} as const;

export const DECISION_MODEL_LABEL = "Laya English (FP32, CPU)";
/** The files the sidecar reads, in the checkpoint directory. */
export const DECISION_MODEL_FILES = [
  "encoder.onnx",
  "head.onnx",
  "tokenizer.json",
  "rl_agent_config.json",
] as const;
