import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type {
  AgentHandle,
  OwnerAddress,
  WorkerRefusalReason,
  WorkerWaitReason,
} from "../bridge/index.js";
import { firstWaitReason, WORKER_REFUSAL_MEMORY_MS, workerSlotStatus } from "../bridge/index.js";
import type {
  Config,
  CoreDeps,
  Orchestrator,
  ProviderFallback,
  RunEvent,
  RunRecord,
  SessionResourceFactory,
  SessionSelection,
  Workspace,
} from "../core/index.js";
import { ACTIVE_STATUSES, type Actor, type MessageTrace, prepareRuns } from "../core/index.js";
import { ExecutionBaselines } from "./execution-baselines.js";
import type { GatheredSlotHolder } from "./worker-slots.js";

type WorkspaceMode = "direct" | "worktree";
export interface ExecutionTarget {
  id: string;
  cwd: string;
  device: bigint;
  inode: bigint;
}
export interface ExecutionOwner {
  id: string;
  generation: number;
  taskId: string;
  /**
   * The address of the conversation that dispatches the workers (REQ-1.4): Relay or a Custom
   * Assistant. Saved on each worker's run record.
   */
  address: OwnerAddress;
}
export interface ExecutionWorker {
  id: string;
  owner: ExecutionOwner;
  target: ExecutionTarget;
  workspaceMode: WorkspaceMode;
  provider: string;
  label?: string;
  orchestrator: Orchestrator;
  workspace: Workspace;
  record: RunRecord;
  checkout?: Pick<ExecutionTarget, "cwd" | "device" | "inode">;
  /** A worktree worker whose captured changes Code60 never integrates into its target. */
  exploratory?: true;
  /** Only a default-base dispatch freezes this task/target baseline. */
  taskBaseline?: { taskId: string; commit: string };
  /** When the dispatch that made it was accepted (epoch milliseconds). */
  acceptedAt?: number;
}
/** Where an accepted dispatch is in `prepare`, for the worker slots view. */
interface PreparationProgress {
  since: number;
  provider: string;
  label?: string | undefined;
  /** `folder_wait` only while it waits for a folder stop in progress. */
  phase: "target" | "folder_wait" | "baseline" | "checkpoint" | "launching";
  /** The canonical folder, once resolved. */
  cwd?: string;
}
/** An owner's slot use as its own check counts it, with each holder (see `ExecutionHost.slots`). */
export interface ExecutionSlots {
  used: number;
  holders: GatheredSlotHolder[];
  lastRefusal: { at: number; reason: WorkerRefusalReason } | null;
}
export interface TargetDispatch {
  requestId: string;
  cwd: string;
  workspaceMode: WorkspaceMode;
  provider: string;
  prompt: string;
  label?: string | undefined;
  base?: string | undefined;
  turnTimeout?: string | undefined;
  exploratory?: boolean | undefined;
}
/** A dispatch request ID, kept so a retry returns its accepted worker instead of a new one. */
interface RequestEntry {
  key: string;
  result: Promise<ExecutionWorker>;
  /** The epoch the request was made in. */
  epoch: number;
  /** Set once the request's worker is accepted. */
  workerId?: string;
}
const ownerKey = (owner: ExecutionOwner) => `${owner.id}:${owner.generation}`;
const taskTarget = (owner: ExecutionOwner, cwd: string) =>
  JSON.stringify([ownerKey(owner), owner.taskId, cwd]);

/**
 * Targets are independent of database membership, navigation and complete desktop controllers.
 *
 * Entries below record the epoch they belong to. `stopAll()` starts a new epoch, and
 * the next dispatch frees what earlier epochs left behind once its runs have ended, so a
 * long-lived host does not fill its request, baseline or target limits. Stopped workers stay
 * listed until then, so people can still inspect them after a stop.
 */
export class ExecutionHost {
  private readonly targets = new Map<string, ExecutionTarget>();
  /** The last epoch each canonical target folder was resolved in. */
  private readonly targetEpochs = new Map<string, number>();
  private readonly workers = new Map<string, ExecutionWorker>();
  /** The epoch each worker was accepted in, and whether all of its runs have ended. */
  private readonly lifetimes = new Map<string, { epoch: number; ended: boolean }>();
  private readonly reservations = new Map<string, number>();
  private readonly requests = new Map<string, RequestEntry>();
  /** Paused task/target keys, with the epoch each pause began in. */
  private readonly paused = new Map<string, number>();
  private readonly controls = new Map<string, Promise<unknown>>();
  private readonly preparations = new Map<
    Promise<unknown>,
    {
      owner: ExecutionOwner;
      target: Promise<ExecutionTarget>;
      abort: AbortController;
      progress: PreparationProgress;
    }
  >();
  /** Each owner's last refused dispatch, kept for `WORKER_REFUSAL_MEMORY_MS`. */
  private readonly refusals = new Map<string, { at: number; reason: WorkerRefusalReason }>();
  private readonly folderPauses = new Set<Promise<string>>();
  private readonly orphans = new Map<Orchestrator, ExecutionTarget>();
  private epoch = 0;
  private stopping = 0;
  private closing = false;
  private readonly baselines: ExecutionBaselines;

  /** The fallback a new worker starts with, which keeps its record's provider current. */
  private fallbackOption(): { providerFallback?: ProviderFallback } {
    const fallback = this.hooks.providerFallback?.((runId, provider) => {
      const worker = this.workers.get(runId);
      if (worker) worker.provider = provider;
      this.changed(worker?.target.id);
    });
    return fallback ? { providerFallback: fallback } : {};
  }

  constructor(
    private readonly deps: CoreDeps,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly hooks: {
      orchestrationAutoApproval?: () => boolean;
      authorize(owner: ExecutionOwner): void;
      sessionResources?(
        owner: ExecutionOwner,
        target: ExecutionTarget,
      ): SessionResourceFactory | undefined;
      event(worker: ExecutionWorker, event: RunEvent): void;
      changed(targetId?: string): void;
      warning(message: string): void;
      initialSettings?(provider: string): readonly SessionSelection[];
      /**
       * Where a new worker goes when its provider cannot start. It is told the provider the
       * worker moved to; a running worker never changes provider.
       */
      providerFallback?(
        moved: (runId: string, provider: string) => void,
      ): ProviderFallback | undefined;
      /** The orchestrating agent whose prompts these workers receive. */
      sender?(): { from: Actor; onBehalfOf?: Actor };
      /** The conversation the workers' turns belong to. */
      trace?(): Partial<MessageTrace>;
      /** The rules of the campaign the owner belongs to, leading each of its workers' turns. */
      campaignRules?(): string | undefined;
      assignHandle?(): AgentHandle;
      checkout?(worker: ExecutionWorker): Promise<void>;
      checkpoint?(
        owner: ExecutionOwner,
        target: ExecutionTarget,
        mode: WorkspaceMode,
      ): Promise<void>;
      authorizeTarget?(
        owner: ExecutionOwner,
        request: TargetDispatch,
        target: ExecutionTarget,
      ): void;
    },
  ) {
    this.baselines = new ExecutionBaselines(deps.git);
  }

  list(owner?: Pick<ExecutionOwner, "id" | "generation">): ExecutionWorker[] {
    return [...this.workers.values()].filter(
      (worker) =>
        !owner || (worker.owner.id === owner.id && worker.owner.generation === owner.generation),
    );
  }
  liveCount(owner: ExecutionOwner): number {
    return (
      (this.reservations.get(ownerKey(owner)) ?? 0) +
      this.list(owner).filter((worker) =>
        worker.orchestrator.runs().some((run) => ACTIVE_STATUSES.has(run.status)),
      ).length
    );
  }

  /**
   * The owner's slot use exactly as `dispatch` counts it (`liveCount`), each worker and
   * preparation it holds, and its last refusal in the past ten minutes. It changes no slot; it
   * only drops the owner's refusal entry once that has expired.
   */
  slots(owner: ExecutionOwner, now = Date.now()): ExecutionSlots {
    const key = ownerKey(owner);
    const holders: GatheredSlotHolder[] = [];
    for (const entry of this.preparations.values()) {
      if (ownerKey(entry.owner) !== key) continue;
      const { progress } = entry;
      const applies: WorkerWaitReason[] = [];
      if (progress.phase === "folder_wait") applies.push("folder_stop_in_progress");
      if (progress.cwd !== undefined && this.paused.has(taskTarget(entry.owner, progress.cwd)))
        applies.push("task_paused");
      if (progress.phase === "baseline") applies.push("preparing_baseline");
      if (progress.phase === "checkpoint") applies.push("checkpointing");
      holders.push({
        handle: null,
        label: progress.label?.trim() || null,
        provider: progress.provider,
        status: "preparing",
        holdsSlot: true,
        heldSince: new Date(progress.since).toISOString(),
        waiting: firstWaitReason(applies),
      });
    }
    for (const worker of this.list(owner)) {
      const status = worker.orchestrator.runs()[0]?.status;
      if (!status) continue;
      const holdsSlot = worker.orchestrator.runs().some((run) => ACTIVE_STATUSES.has(run.status));
      if (!holdsSlot && status !== "paused") continue;
      holders.push({
        handle: worker.record.handle?.name ?? null,
        label: worker.label?.trim() || null,
        provider: worker.provider,
        status: workerSlotStatus(status),
        holdsSlot,
        heldSince:
          worker.acceptedAt === undefined ? null : new Date(worker.acceptedAt).toISOString(),
        waiting: status === "paused" ? "paused_by_user" : null,
      });
    }
    const refusal = this.refusals.get(key);
    if (refusal && now - refusal.at >= WORKER_REFUSAL_MEMORY_MS) this.refusals.delete(key);
    return { used: this.liveCount(owner), holders, lastRefusal: this.refusals.get(key) ?? null };
  }
  private refused(owner: ExecutionOwner, reason: WorkerRefusalReason): void {
    const key = ownerKey(owner);
    this.refusals.delete(key);
    // Bounded like the other per-owner entries: the oldest refusal goes first.
    if (this.refusals.size >= 256) {
      const oldest = this.refusals.keys().next().value;
      if (oldest !== undefined) this.refusals.delete(oldest);
    }
    this.refusals.set(key, { at: Date.now(), reason });
  }

  private async resolve(cwd: string): Promise<ExecutionTarget> {
    if (
      cwd.length > 32_768 ||
      !isAbsolute(cwd) ||
      [...cwd].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
    )
      throw new Error("Worker cwd must be a bounded absolute directory");
    const canonical = await realpath(cwd);
    const info = await stat(canonical, { bigint: true });
    if (!info.isDirectory()) throw new Error("Worker target is not a directory");
    const current = this.targets.get(canonical);
    if (current) {
      if (current.device !== info.dev || current.inode !== info.ino)
        throw new Error("Execution target directory identity changed");
      this.targetEpochs.set(canonical, this.epoch);
      return current;
    }
    if (this.targets.size >= 256) throw new Error("Execution target limit reached");
    const target = { id: randomUUID(), cwd: canonical, device: info.dev, inode: info.ino };
    this.targets.set(canonical, target);
    this.targetEpochs.set(canonical, this.epoch);
    return target;
  }
  async target(cwd: string): Promise<ExecutionTarget> {
    return { ...(await this.resolve(cwd)) };
  }

  validateTarget(target: ExecutionTarget): Promise<void> {
    return this.revalidate(target.cwd, target);
  }

  private async revalidate(cwd: string, target: ExecutionTarget): Promise<void> {
    const canonical = await realpath(cwd);
    const info = await stat(canonical, { bigint: true });
    if (
      canonical !== target.cwd ||
      !info.isDirectory() ||
      info.dev !== target.device ||
      info.ino !== target.inode
    )
      throw new Error("Execution target directory identity changed before launch");
  }

  dispatch(
    owner: ExecutionOwner,
    request: TargetDispatch,
    config: Config,
  ): Promise<ExecutionWorker> {
    try {
      this.hooks.authorize(owner);
      if (this.closing || this.stopping) {
        this.refused(owner, "host_stopping");
        throw new Error("Execution host is stopping");
      }
      if (request.exploratory && request.workspaceMode !== "worktree")
        throw new Error("Exploratory workers need worktree mode.");
      this.sweep();
      const requestKey = `${ownerKey(owner)}:${request.requestId}`;
      const key = JSON.stringify({ ...request, taskId: owner.taskId });
      const previous = this.requests.get(requestKey);
      if (previous) {
        if (previous.key !== key)
          throw new Error("This requestId was already used with other arguments");
        return previous.result;
      }
      if (this.requests.size >= 4096)
        throw new Error(
          "This launch reached its worker request limit. Stop work before restarting.",
        );
      if (this.liveCount(owner) >= config.maxParallel) {
        this.refused(owner, "owner_slots_full");
        throw new Error(
          `All ${config.maxParallel} worker slots are in use, including idle workers.`,
        );
      }
      // Reserve synchronously, before canonicalization, baseline capture or any other await.
      const capacity = ownerKey(owner);
      this.reservations.set(capacity, (this.reservations.get(capacity) ?? 0) + 1);
      const epoch = this.epoch;
      const target = this.resolve(request.cwd);
      const abort = new AbortController();
      const progress: PreparationProgress = {
        since: Date.now(),
        provider: request.provider,
        label: request.label,
        phase: "target",
      };
      const result = this.prepare(
        owner,
        request,
        config,
        epoch,
        target,
        abort.signal,
        progress,
      ).finally(() => {
        const remaining = (this.reservations.get(capacity) ?? 1) - 1;
        if (remaining) this.reservations.set(capacity, remaining);
        else this.reservations.delete(capacity);
        this.preparations.delete(result);
      });
      const entry: RequestEntry = { key, result, epoch };
      this.requests.set(requestKey, entry);
      this.preparations.set(result, { owner, target, abort, progress });
      void result.then(
        (worker) => {
          entry.workerId = worker.id;
        },
        () => {
          // Only pre-acceptance failures may release the request ID for explicit retry.
          if (this.requests.get(requestKey) === entry) this.requests.delete(requestKey);
        },
      );
      return result;
    } catch (error) {
      return Promise.reject(error);
    }
  }

  private async prepare(
    owner: ExecutionOwner,
    request: TargetDispatch,
    config: Config,
    epoch: number,
    targetPromise: Promise<ExecutionTarget>,
    signal: AbortSignal,
    progress: PreparationProgress,
  ): Promise<ExecutionWorker> {
    const target = await targetPromise;
    progress.cwd = target.cwd;
    /** Waits for folder stops in progress, marked as such for the worker slots view. */
    const folderStops = async () => {
      if (!this.folderPauses.size) return;
      const phase = progress.phase;
      progress.phase = "folder_wait";
      try {
        await Promise.allSettled([...this.folderPauses]);
      } finally {
        progress.phase = phase;
      }
    };
    const authorize = () => {
      signal.throwIfAborted();
      this.hooks.authorize(owner);
      if (this.closing || epoch !== this.epoch) throw new Error("Worker preparation was stopped");
      if (this.paused.has(taskTarget(owner, target.cwd)))
        throw new Error(
          "Workers in this task/target are paused. Send a new human request to continue.",
        );
      this.hooks.authorizeTarget?.(owner, request, target);
    };
    await folderStops();
    authorize();
    if (request.workspaceMode === "worktree") progress.phase = "baseline";
    const base =
      request.workspaceMode === "worktree"
        ? await this.baselines.capture(owner, target, request.base, signal, epoch)
        : request.base;
    authorize();
    progress.phase = "checkpoint";
    await this.hooks.checkpoint?.(owner, target, request.workspaceMode);
    progress.phase = "launching";
    await this.revalidate(request.cwd, target);
    authorize();
    let accepted: ExecutionWorker | undefined;
    const pinCheckout = async (cwd: string) => {
      if (request.workspaceMode !== "worktree" || !this.hooks.checkout) return;
      const worker = accepted;
      if (!worker || cwd !== worker.record.worktree)
        throw new Error("Worker launch checkout does not match its accepted run");
      const canonical = await realpath(cwd);
      const info = await stat(canonical, { bigint: true });
      authorize();
      if (
        !info.isDirectory() ||
        canonical !== cwd ||
        (worker.checkout &&
          (worker.checkout.device !== info.dev || worker.checkout.inode !== info.ino))
      )
        throw new Error("Worker checkout was replaced or moved");
      worker.checkout = { cwd: canonical, device: info.dev, inode: info.ino };
      await this.hooks.checkout(worker);
      await this.revalidate(cwd, {
        id: worker.id,
        cwd: canonical,
        device: info.dev,
        inode: info.ino,
      });
      authorize();
    };
    const memory = this.deps.memory;
    const deps: CoreDeps = {
      ...this.deps,
      ...(memory ? { memory: (record: RunRecord) => memory(record, target.cwd) } : {}),
      agents: {
        start: async (spec, signal) => {
          await Promise.allSettled([...this.folderPauses]);
          authorize();
          await this.revalidate(request.cwd, target);
          authorize();
          await pinCheckout(spec.cwd);
          return this.deps.agents.start(spec, signal);
        },
        restore: async (spec, sessionId, signal) => {
          await Promise.allSettled([...this.folderPauses]);
          authorize();
          await this.revalidate(request.cwd, target);
          authorize();
          await pinCheckout(spec.cwd);
          if (!this.deps.agents.restore) throw new Error("Agent restoration is unavailable");
          return this.deps.agents.restore(spec, sessionId, signal);
        },
      },
    };
    const prepared = await prepareRuns(
      deps,
      {
        ...(this.hooks.sessionResources?.(owner, target)
          ? { sessionResources: this.hooks.sessionResources(owner, target)! }
          : {}),
        cwd: target.cwd,
        env: this.env,
        mode: "interactive",
        workspaceMode: request.workspaceMode,
        agents: [request.provider],
        prompt: request.prompt,
        orchestrationAutoApproval: this.hooks.orchestrationAutoApproval ?? (() => true),
        owner: "relay",
        ownerAddress: owner.address,
        ...(this.hooks.sender ? { promptSender: this.hooks.sender() } : {}),
        ...(this.hooks.trace ? { trace: this.hooks.trace } : {}),
        ...(this.hooks.campaignRules ? { campaignRules: () => this.hooks.campaignRules?.() } : {}),
        usageAttribution: { surface: "worker", conversationId: owner.id },
        initialSettings: (provider) => this.hooks.initialSettings?.(provider),
        ...this.fallbackOption(),
        ...(this.hooks.assignHandle ? { assignHandle: this.hooks.assignHandle } : {}),
        ...(base === undefined ? {} : { base }),
        ...(request.turnTimeout === undefined ? {} : { turnTimeout: request.turnTimeout }),
      },
      config,
    );
    const orchestrator = prepared.orchestrator;
    this.orphans.set(orchestrator, target);
    try {
      await folderStops();
      authorize();
      await this.revalidate(request.cwd, target);
      authorize();
    } catch (error) {
      await orchestrator.shutdown();
      this.orphans.delete(orchestrator);
      throw error;
    }
    const id = orchestrator.runs()[0]?.id;
    if (!id) throw new Error("Worker preparation returned no run");
    let record: RunRecord;
    try {
      record = await prepared.workspace.store.read(id);
      authorize();
    } catch (cause) {
      await orchestrator.shutdown();
      this.orphans.delete(orchestrator);
      throw cause;
    }
    const worker: ExecutionWorker = {
      id,
      owner: { ...owner },
      target,
      workspaceMode: request.workspaceMode,
      provider: request.provider,
      ...(request.label === undefined ? {} : { label: request.label }),
      ...(request.exploratory ? { exploratory: true as const } : {}),
      orchestrator,
      workspace: prepared.workspace,
      record,
      ...(request.workspaceMode === "worktree" && request.base === undefined && base !== undefined
        ? { taskBaseline: { taskId: owner.taskId, commit: base } }
        : {}),
      acceptedAt: progress.since,
    };
    const lifetime = { epoch, ended: false };
    this.workers.set(id, worker);
    this.lifetimes.set(id, lifetime);
    accepted = worker;
    this.orphans.delete(orchestrator);
    const dispose = [
      orchestrator.onEvent((event) => {
        try {
          this.hooks.event(worker, event);
        } catch {
          this.warning("Worker events could not be displayed. Inspect the saved transcript.");
        }
      }),
      orchestrator.onChange(() => this.changed(target.id)),
      orchestrator.onWarning((message) => this.warning(message)),
    ];
    void orchestrator.done.finally(() => {
      lifetime.ended = true;
      for (const stop of dispose) stop();
      this.changed(target.id);
    });
    // Registration is the acceptance boundary. Later presentation/persistence failures
    // must not reject this request and allow an already accepted run to be dispatched twice.
    orchestrator.start();
    this.changed(target.id);
    return worker;
  }

  private changed(targetId?: string): void {
    try {
      this.hooks.changed(targetId);
    } catch {
      // Presentation failures after acceptance cannot make an accepted request retryable.
      this.warning("Worker presentation could not be refreshed.");
    }
  }
  private warning(message: string): void {
    try {
      this.hooks.warning(message);
    } catch {}
  }

  owned(owner: ExecutionOwner, id: string): ExecutionWorker {
    this.hooks.authorize(owner);
    const worker = this.workers.get(id);
    if (!worker || ownerKey(worker.owner) !== ownerKey(owner))
      throw new Error("This conversation generation does not own that worker");
    return worker;
  }

  control<T>(
    owner: ExecutionOwner,
    id: string,
    work: (worker: ExecutionWorker) => Promise<T>,
  ): Promise<T> {
    const worker = this.owned(owner, id);
    const key = worker.target.id;
    const result = (this.controls.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(() => {
        this.owned(owner, id);
        return work(worker);
      });
    this.controls.set(key, result);
    void result
      .finally(() => {
        if (this.controls.get(key) === result) this.controls.delete(key);
      })
      .catch(() => {});
    return result;
  }

  async stopFolder(cwd: string, owners: readonly ExecutionOwner[] = []): Promise<void> {
    const preparations = [...this.preparations];
    const affected = [
      ...owners,
      ...this.list().map((worker) => worker.owner),
      ...preparations.map(([, entry]) => entry.owner),
    ];
    const pause = realpath(cwd).then((canonical) => {
      for (const owner of affected) this.paused.set(taskTarget(owner, canonical), this.epoch);
      return canonical;
    });
    this.folderPauses.add(pause);
    void pause.finally(() => this.folderPauses.delete(pause)).catch(() => {});
    const canonical = await pause;
    const workers = this.list().filter((worker) => worker.target.cwd === canonical);
    const preparationsStopped = Promise.allSettled(
      preparations.map(async ([done, entry]) => {
        if ((await entry.target).cwd === canonical) {
          entry.abort.abort(
            new Error(
              "Workers in this task/target are paused. Send a new human request to continue.",
            ),
          );
          await done;
        }
      }),
    );
    const results = await Promise.allSettled(
      workers.map((worker) => worker.orchestrator.shutdown()),
    );
    await preparationsStopped;
    const cleanup = await Promise.allSettled(
      [...this.orphans]
        .filter(([, target]) => target.cwd === canonical)
        .map(async ([orchestrator]) => {
          await orchestrator.shutdown();
          this.orphans.delete(orchestrator);
        }),
    );
    this.cleanupErrors([...results, ...cleanup]);
  }

  /**
   * Stops every worker and starts a new epoch. Callers revoke the authority of every current
   * owner task first, so nothing from the earlier epoch can be dispatched or controlled again;
   * the next dispatch frees its entries (see `sweep`).
   */
  async stopAll(force = false): Promise<void> {
    this.stopping++;
    try {
      this.epoch++;
      for (const entry of this.preparations.values())
        entry.abort.abort(new Error("Worker preparation was stopped"));
      const results = await Promise.allSettled(
        [...this.list().map((worker) => worker.orchestrator), ...this.orphans.keys()].map(
          async (orchestrator) => {
            await orchestrator.shutdown(force);
            this.orphans.delete(orchestrator);
          },
        ),
      );
      await Promise.allSettled([...this.preparations.keys()]);
      const remaining = await Promise.allSettled(
        [...this.orphans.keys()].map(async (orchestrator) => {
          await orchestrator.shutdown(force);
          this.orphans.delete(orchestrator);
        }),
      );
      this.cleanupErrors([...results, ...remaining]);
    } finally {
      this.stopping--;
    }
  }
  async shutdown(force = false): Promise<void> {
    this.closing = true;
    await this.stopAll(force);
  }
  /**
   * Frees what earlier epochs left behind: ended workers and their accepted request IDs,
   * frozen baselines, pauses, and targets no remaining worker uses. A worker that a stop could
   * not end keeps its entry, its request ID and its target.
   */
  private sweep(): void {
    for (const [id, lifetime] of this.lifetimes) {
      if (lifetime.epoch >= this.epoch || !lifetime.ended) continue;
      this.workers.delete(id);
      this.lifetimes.delete(id);
    }
    for (const [key, entry] of this.requests)
      if (entry.epoch < this.epoch && entry.workerId && !this.workers.has(entry.workerId))
        this.requests.delete(key);
    for (const [key, epoch] of this.paused) if (epoch < this.epoch) this.paused.delete(key);
    this.baselines.sweep(this.epoch);
    const used = new Set([
      ...[...this.workers.values()].map((worker) => worker.target.cwd),
      ...[...this.orphans.values()].map((target) => target.cwd),
    ]);
    for (const [cwd, epoch] of this.targetEpochs) {
      if (epoch >= this.epoch || used.has(cwd)) continue;
      this.targets.delete(cwd);
      this.targetEpochs.delete(cwd);
    }
  }
  private cleanupErrors(results: PromiseSettledResult<unknown>[]) {
    if (results.some((result) => result.status === "rejected"))
      throw new Error(
        "Some workers could not be stopped. Their targets and transcripts were preserved.",
      );
  }
}
