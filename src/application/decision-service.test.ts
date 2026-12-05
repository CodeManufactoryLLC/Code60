import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DecisionRequest, DecisionResult } from "../bridge/index.js";
import {
  BUNDLED_DECISION_MODEL,
  DECISION_MODEL_FILES,
  DECISION_MODEL_LABEL,
} from "./decision-model-info.js";
import { type DecisionExecutor, DecisionService } from "./decision-service.js";

let models: string;
beforeEach(async () => {
  models = await mkdtemp(join(tmpdir(), "code60-decision-service-"));
});
afterEach(async () => {
  await rm(models, { recursive: true, force: true });
});
async function install(files: readonly string[] = DECISION_MODEL_FILES) {
  const directory = join(models, BUNDLED_DECISION_MODEL.id, BUNDLED_DECISION_MODEL.checkpoint);
  await mkdir(directory, { recursive: true });
  for (const name of files) await writeFile(join(directory, name), "synthetic fixture");
}
const request = (): DecisionRequest => ({
  requestId: randomUUID(),
  state: "The tests failed.",
  questions: [{ id: "failed", type: "boolean", instructions: "Did the tests fail?" }],
});
const answer = (requestId: string): DecisionResult => ({
  requestId,
  model: DECISION_MODEL_LABEL,
  answers: [
    {
      id: "failed",
      type: "boolean",
      probability: 0.9,
      confidence: 0.5,
      actProbability: 1,
      stateTruncated: false,
    },
  ],
  inputTokens: 12,
  milliseconds: 1,
});
/** An executor whose requests wait until the test releases or stops them. */
function executor() {
  let loaded = false;
  let reject: ((error: Error) => void) | undefined;
  let release: (() => void) | undefined;
  const fake: DecisionExecutor = {
    loaded: () => loaded,
    stop: vi.fn(() => {
      loaded = false;
      reject?.(new Error("Decision cancelled."));
    }),
    run: vi.fn(
      (work) =>
        new Promise<DecisionResult>((resolve, fail) => {
          loaded = true;
          reject = fail;
          release = () => resolve(answer(work.request.requestId));
        }),
    ),
  };
  return { fake, release: () => release?.() };
}

describe("decision service", () => {
  it("reports missing model files and does not start the model process", async () => {
    await install(DECISION_MODEL_FILES.slice(1));
    const { fake } = executor();
    const service = new DecisionService(models, fake);
    expect(await service.status()).toMatchObject({
      model: DECISION_MODEL_LABEL,
      available: false,
      loaded: false,
      operation: null,
    });
    await expect(service.decide(request())).rejects.toThrow("model files are missing");
    expect(fake.run).not.toHaveBeenCalled();
    expect((await service.status()).operation).toBeNull();
  });

  it("runs one decision at a time against the bundled model root", async () => {
    await install();
    const { fake, release } = executor();
    const service = new DecisionService(models, fake);
    const first = request();
    const running = service.decide(first);
    expect((await service.status()).operation).toEqual({ requestId: first.requestId });
    await expect(service.decide(request())).rejects.toThrow("Wait for the current decision");
    await vi.waitFor(() => expect(fake.run).toHaveBeenCalledOnce());
    expect(fake.run).toHaveBeenCalledWith({ modelRoot: models, request: first });
    release();
    expect((await running).answers[0]).toMatchObject({ id: "failed", probability: 0.9 });
    expect(await service.status()).toMatchObject({
      available: true,
      loaded: true,
      operation: null,
    });
  });

  it("cancels only the named request and accepts the next one", async () => {
    await install();
    const { fake, release } = executor();
    const service = new DecisionService(models, fake);
    const first = request();
    const running = service.decide(first);
    const rejected = expect(running).rejects.toThrow("cancelled");
    await vi.waitFor(() => expect(fake.run).toHaveBeenCalledOnce());
    await service.cancel(randomUUID());
    expect(fake.stop).not.toHaveBeenCalled();
    await service.cancel(first.requestId);
    await rejected;
    expect(await service.status()).toMatchObject({ loaded: false, operation: null });
    const next = service.decide(request());
    await vi.waitFor(() => expect(fake.run).toHaveBeenCalledTimes(2));
    release();
    await expect(next).resolves.toMatchObject({ inputTokens: 12 });
  });

  it("stops the model process at shutdown", async () => {
    await install();
    const { fake } = executor();
    const service = new DecisionService(models, fake);
    const rejected = expect(service.decide(request())).rejects.toThrow("cancelled");
    await vi.waitFor(() => expect(fake.run).toHaveBeenCalledOnce());
    service.close();
    await rejected;
    expect(fake.stop).toHaveBeenCalled();
  });
});

it("matches the independently pinned preparation manifest without loading a model", () => {
  const preparation = readFileSync(
    new URL("../../scripts/prepare-models.mjs", import.meta.url),
    "utf8",
  );
  for (const [key, value] of Object.entries(BUNDLED_DECISION_MODEL))
    expect(preparation).toContain(`${key}: ${typeof value === "string" ? `"${value}"` : value}`);
  for (const name of DECISION_MODEL_FILES)
    expect(preparation).toContain(`"${BUNDLED_DECISION_MODEL.checkpoint}/${name}"`);
});
