import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const model = {
  id: "jinaai/jina-embeddings-v2-base-code",
  revision: "516f4baf13dec4ddddda8631e019b5737c8bc250",
  dimensions: 768,
  dtype: "q8",
  license: "Apache-2.0",
};
export const assets = [
  ["config.json", 1216, "e426aa684c7f9a95c5f020aa855faf93a24f065f5fad0c9e17b124670cabdea6"],
  ["tokenizer.json", 2561316, "b01c78a902aa4facb2f47f95449f48e2f7bbfea5d2472ee2f6ce92323c6f86e5"],
  [
    "tokenizer_config.json",
    493,
    "f477aeb15ff9f78d3c1ddf2361d2b0b8b20cf55220f839f29a37f3a18efddd89",
  ],
  [
    "special_tokens_map.json",
    280,
    "06e405a36dfe4b9604f484f6a1e619af1a7f7d09e34a8555eb0b77b66318067f",
  ],
  ["README.md", 7439, "d3fcc84f4fa0b18b54e54a62171b7bb363109e776226edd02c96e105c097f494"],
  [
    "onnx/model_quantized.onnx",
    161895621,
    "ed45870251c9f0cf656e78aab0d37a23489066df8a222bb1c8caf8a45f2cb16d",
  ],
];
/**
 * The Laya decision model: the English checkpoint of convaiinnovations/laya, as the FP32 ONNX
 * export in desplega/laya-onnx. `manifest.json` records the upstream revision of the export.
 */
export const decisionModel = {
  id: "desplega/laya-onnx",
  revision: "511bd780d5ab8592bee0a6298fc8c8ab386a268f",
  checkpoint: "english/fp32",
  upstream: "convaiinnovations/laya",
  upstreamRevision: "55cf4c4ebb4ebe31b2550e8bdf3bd21b99753851",
  hiddenSize: 1024,
  license: "Apache-2.0",
};
export const decisionAssets = [
  ["README.md", 5802, "db7fc6c9f2b03e9f492dc09ed267548f330962f6f22e1ed05f05f6e50dd7665f"],
  [
    "english/fp32/manifest.json",
    1051,
    "d8e00aa3267dcbf7ced725f9993a2f42d10dab2ceda3efee4b8c623a3e72caa0",
  ],
  [
    "english/fp32/rl_agent_config.json",
    745,
    "ae287b56bbcf5f8c4f4541ae9dfd00c914c4c48b940b8398c3058af37ba92bbd",
  ],
  [
    "english/fp32/tokenizer.json",
    3583228,
    "6c8aaa9a542084f2457eab775d4eeb51f92a70c0fd9de28d5edb0ddec3c08d30",
  ],
  [
    "english/fp32/head.onnx",
    106272385,
    "275b74e1494dcb84a8aa4f486ba4b0d414a4143e85b9d9bb5f07af62ca70c6ee",
  ],
  [
    "english/fp32/encoder.onnx",
    1582334685,
    "a617f183bea68956cdacf80e970eee72865fea32a181a111be292614155e4b9b",
  ],
];
// The decision model stays out of packages: only `--decision` (npm run prepare:decision-model)
// downloads or verifies it, for the Experiments page in a source checkout.
const decision = process.argv.includes("--decision");
const bundles = [
  { model, assets },
  ...(decision ? [{ model: decisionModel, assets: decisionAssets }] : []),
];
const root = fileURLToPath(new URL("../models/", import.meta.url));
async function verified(path, size, hash) {
  try {
    if ((await stat(path)).size !== size) return false;
    const digest = createHash("sha256");
    for await (const bytes of createReadStream(path)) digest.update(bytes);
    return digest.digest("hex") === hash;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}
const pinned = bundles.flatMap((bundle) => bundle.assets.map((asset) => [bundle.model, ...asset]));
for (const [source, name, size, hash] of pinned) {
  const path = resolve(root, source.id, name);
  if (await verified(path, size, hash)) continue;
  if (process.argv.includes("--verify"))
    throw new Error(`Missing or invalid bundled model: ${name}`);
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.download`;
  try {
    const response = await fetch(
      `https://huggingface.co/${source.id}/resolve/${source.revision}/${name}`,
      // The budget covers the 1.6 GB decision encoder on a slow connection.
      { signal: AbortSignal.timeout(size > 500_000_000 ? 1_800_000 : 180_000) },
    );
    if (!response.ok || !response.body)
      throw new Error(`Model download failed: ${response.status}`);
    const file = await import("node:fs/promises").then((fs) => fs.open(temporary, "wx", 0o644));
    try {
      let count = 0;
      for await (const bytes of response.body) {
        count += bytes.length;
        if (count > size) throw new Error("Model download exceeded pinned size");
        await file.writeFile(bytes);
      }
    } finally {
      await file.close();
    }
    if (!(await verified(temporary, size, hash)))
      throw new Error(`Model checksum mismatch: ${name}`);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
await writeFile(
  resolve(root, "provenance.json"),
  `${JSON.stringify({ model, assets, ...(decision ? { decisionModel, decisionAssets } : {}) }, null, 2)}\n`,
);
console.log(
  `Verified offline model assets (${pinned.reduce((sum, item) => sum + item[2], 0)} bytes)`,
);
