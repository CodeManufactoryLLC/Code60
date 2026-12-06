import { type ChildProcess, fork } from "node:child_process";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DecisionRequest, DecisionResult, DecisionStatus } from "../bridge/index.js";
import {
  BUNDLED_DECISION_MODEL,
  DECISION_MODEL_FILES,
  DECISION_MODEL_LABEL,
} from "./decision-model-info.js";
import type { DecisionWork, DecisionReply as Reply } from "./decision-worker.js";

/** Runs one decision in the model process. `stop` ends that process and rejects running work. */
export interface DecisionExecutor {
  run(work: DecisionWork): Promise<DecisionResult>;
  loaded(): boolean;
  stop(): void;
}

/** Loading the 1.7 GB model from a cold disk dominates the first request. */
const REQUEST_BUDGET_MS = 5 * 60_000;
/** The loaded model holds about 2.5 GB of memory, so it is released when it is not used. */
const IDLE_BUDGET_MS = 5 * 60_000;

/** A sidecar that keeps the model loaded between requests and exits after an idle period. */
export function decisionSidecar(
  idleMs = IDLE_BUDGET_MS,
  worker = fileURLToPath(new URL("./decision-sidecar.js", import.meta.url)),
): DecisionExecutor {
  let child: ChildProcess | undefined;
  let pending: { id: string; settle(reply: Reply | Error): void } | undefined;
  let idle: NodeJS.Timeout | undefined;
  const stop = (reason = "Decision cancelled.") => {
    clearTimeout(idle);
    const previous = child;
    child = undefined;
    previous?.kill();
    pending?.settle(new Error(reason));
  };
  const start = () => {
    const started = fork(worker, [], {
      execPath: process.execPath,
      execArgv: [],
      serialization: "advanced",
      env: { ...process.env },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    // The idle model process must not keep the backend alive; a running request does.
    started.unref();
    started.channel?.unref();
    started.on("message", (reply: Reply) => {
      if (child === started && pending?.id === reply.id) pending.settle(reply);
    });
    const ended = (message: string) => () => {
      if (child !== started) return;
      child = undefined;
      clearTimeout(idle);
      pending?.settle(new Error(message));
    };
    started.once("error", ended("The decision model process could not start"));
    started.once("close", ended("The decision model process stopped unexpectedly"));
    return started;
  };
  return {
    loaded: () => child !== undefined,
    stop: () => stop(),
    run: (work) =>
      new Promise((resolve, reject) => {
        clearTimeout(idle);
        const deadline = setTimeout(
          () => stop("The decision model did not answer within 5 minutes."),
          REQUEST_BUDGET_MS,
        );
        pending = {
          id: work.request.requestId,
          settle(reply) {
            pending = undefined;
            clearTimeout(deadline);
            if (child) {
              idle = setTimeout(() => stop(), idleMs);
              idle.unref();
            }
            if (reply instanceof Error) reject(reply);
            else if (reply.result) resolve(reply.result);
            else reject(new Error(reply.error ?? "Could not run the decision model."));
          },
        };
        child ??= start();
        child.send(work, (error) => {
          if (error && pending?.id === work.request.requestId) stop();
        });
      }),
  };
}

/** Single-flight access to the bundled decision model. Cancellation IDs never target another request. */
export class DecisionService {
  private active: { id: string; done: Promise<unknown> } | undefined;
  constructor(
    private readonly modelRoot: string,
    private readonly executor: DecisionExecutor = decisionSidecar(),
  ) {}

  /** Checks presence only. Checksums are verified when the files are prepared. */
  private async available() {
    const directory = join(
      this.modelRoot,
      BUNDLED_DECISION_MODEL.id,
      BUNDLED_DECISION_MODEL.checkpoint,
    );
    const files = await Promise.all(
      DECISION_MODEL_FILES.map((name) =>
        stat(join(directory, name)).then(
          (info) => info.isFile(),
          () => false,
        ),
      ),
    );
    return files.every(Boolean);
  }

  async status(): Promise<DecisionStatus> {
    return {
      model: DECISION_MODEL_LABEL,
      source: `${BUNDLED_DECISION_MODEL.upstream}, ONNX export ${BUNDLED_DECISION_MODEL.id}`,
      license: BUNDLED_DECISION_MODEL.license,
      available: await this.available(),
      loaded: this.executor.loaded(),
      operation: this.active ? { requestId: this.active.id } : null,
    };
  }

  async decide(request: DecisionRequest): Promise<DecisionResult> {
    if (this.active) throw new Error("Wait for the current decision or cancel it.");
    const task = { id: request.requestId, done: Promise.resolve() as Promise<unknown> };
    this.active = task;
    const done = (async () => {
      if (!(await this.available()))
        throw new Error(
          "The decision model is not installed. In a source checkout, run npm run prepare:decision-model.",
        );
      if (this.active !== task) throw new Error("Decision cancelled.");
      return this.executor.run({ modelRoot: this.modelRoot, request });
    })();
    task.done = done;
    try {
      return await done;
    } finally {
      if (this.active === task) this.active = undefined;
    }
  }

  /** Cancels the running request. The model process ends, so the next request loads it again. */
  async cancel(id?: string) {
    const task = this.active;
    if (!task || (id !== undefined && task.id !== id)) return;
    this.active = undefined;
    this.executor.stop();
    await task.done.catch(() => {});
  }

  /** Ends the model process at shutdown. */
  close() {
    this.active = undefined;
    this.executor.stop();
  }
}
