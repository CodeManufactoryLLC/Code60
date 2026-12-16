import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import type { RelayReviewEntry, Review } from "../bridge/index.js";
import { type CoreDeps, TaskLoop } from "../core/index.js";
import { privateDirectory } from "../platform/index.js";
import type { ExecutionWorker } from "./execution-host.js";
import { RelayReviewIndex } from "./relay-review-index.js";
import { readRelayState, verifyRelayStorage } from "./relay-storage.js";
import { ReviewStore } from "./reviews.js";

interface Assignment {
  key: string;
  reviewId: string;
  targetId: string;
  turn: number;
  pinned: boolean;
  workerSaved: boolean;
}
const groupKey = (worker: ExecutionWorker) =>
  JSON.stringify([
    worker.owner.generation,
    worker.owner.taskId,
    worker.target.id,
    worker.workspaceMode,
    // Exploratory workers get their own review, so they never hold back or join an integration.
    worker.exploratory === true,
  ]);

/** Lazy evidence storage. Its ephemeral assignments never authorize worker controls. */
export class RelayReviewStore {
  readonly liveSubmissions = new Set<string>();
  private readonly groups = new Map<string, string>();
  private readonly assignments = new Map<string, Assignment>();
  /** Group keys that still have released workers, so the group outlives its last live entry. */
  private readonly released = new Set<string>();
  /**
   * Reviews already assigned to a worker whose record creation or index publication has not
   * finished. A failed write leaves the assignment in place, so the next attempt must still
   * create the record and publish it instead of assuming both happened.
   */
  private readonly unpublished = new Set<string>();
  private writes: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private epoch = 0;
  private constructor(
    readonly root: string,
    readonly id: string,
    readonly index: RelayReviewIndex,
    private readonly deps: CoreDeps,
  ) {}
  static async open(root: string, id: string, deps: CoreDeps): Promise<RelayReviewStore> {
    await privateDirectory(root);
    await privateDirectory(join(root, "records"));
    return new RelayReviewStore(
      root,
      id,
      await RelayReviewIndex.open(join(root, "index"), id),
      deps,
    );
  }
  private async storage() {
    for (const path of [this.root, join(this.root, "records"), join(this.root, "index")])
      await verifyRelayStorage(path, true);
  }
  read(id: string, create = false): Promise<ReviewStore> {
    // Native privacy checks hold non-delete-sharing handles. Keep bounded record
    // reads and publication in one I/O queue; Git capture stays outside it.
    return this.serial(() => this.load(id, create));
  }
  private async load(id: string, create = false): Promise<ReviewStore> {
    await this.storage();
    const store = await ReviewStore.open(join(this.root, "records"), this.id, {
      recordId: id,
      create,
      liveSubmissions: this.liveSubmissions,
      read: (path) => readRelayState(path, 16 * 1_048_576),
    });
    if (store.list().length && store.get(id).relay?.conversationId !== this.id)
      throw new Error("Invalid Relay review conversation provenance");
    return store;
  }
  write<T>(id: string, action: (store: ReviewStore) => Promise<T>): Promise<T> {
    return this.serial(async () => action(await this.load(id)));
  }
  private serial<T>(work: () => Promise<T>): Promise<T> {
    if (this.pending >= 256) return Promise.reject(new Error("Relay review writes are busy"));
    this.pending++;
    const result = this.writes.then(work).finally(() => this.pending--);
    this.writes = result.catch(() => {});
    return result;
  }
  assignment(runId: string): { reviewId: string; targetId: string; turn: number } | undefined {
    const found = this.assignments.get(runId);
    return found
      ? { reviewId: found.reviewId, targetId: found.targetId, turn: found.turn }
      : undefined;
  }
  /**
   * The review a worker's evidence goes to. A retired worker's assignment is released, so this
   * falls back to its task and target group, which lasts as long as the task does. A group that
   * overflowed into a new review after 100 workers points at the newer one.
   */
  link(worker: ExecutionWorker): { reviewId: string; targetId: string } | undefined {
    const found = this.assignment(worker.id);
    if (found) return { reviewId: found.reviewId, targetId: found.targetId };
    const reviewId =
      worker.workspaceMode === "direct" ? undefined : this.groups.get(groupKey(worker));
    return reviewId ? { reviewId, targetId: worker.target.id } : undefined;
  }
  /**
   * Releases a retired worker's assignment once its evidence is saved: the worker is in the review
   * record and the review is in the index. An unfinished write keeps the entry so a retry can
   * still complete it. The group stays: later workers of the same task and target still join the
   * same review. Returns whether nothing is left to release.
   */
  release(runId: string): boolean {
    const found = this.assignments.get(runId);
    if (!found) return true;
    if (!found.workerSaved || this.unpublished.has(found.reviewId)) return false;
    this.assignments.delete(runId);
    this.released.add(found.key);
    return true;
  }
  /** Releases the review groups of a human task that can no longer dispatch workers. */
  releaseTask(taskId: string): void {
    for (const key of [...this.groups.keys(), ...this.released]) {
      if ((JSON.parse(key) as unknown[])[1] !== taskId) continue;
      if ([...this.assignments.values()].some((item) => item.key === key)) continue;
      this.groups.delete(key);
      this.released.delete(key);
    }
  }
  reset(): void {
    this.epoch++;
    this.groups.clear();
    this.assignments.clear();
    this.released.clear();
    this.unpublished.clear();
    this.liveSubmissions.clear();
  }
  async loop(review: Review): Promise<TaskLoop | undefined> {
    const origin = review.relay;
    const git = this.deps.git.tasks;
    if (!origin || origin.conversationId !== this.id || origin.workspaceMode !== "worktree" || !git)
      return undefined;
    const repo = await this.deps.git.repoInfo(origin.cwd);
    const checkout = await realpath(repo.topLevel);
    return new TaskLoop(checkout, join(this.root, "tasks", origin.targetId), git, undefined, [
      this.root,
    ]);
  }
  /** Associate only after dispatch/reply acceptance. A metadata failure never authorizes replay. */
  associate(
    worker: ExecutionWorker,
    turn: number,
    baseline = worker.taskBaseline?.taskId === worker.owner.taskId
      ? worker.taskBaseline.commit
      : undefined,
    origin?: { chatId: string; turn: number },
  ): Promise<string | undefined> {
    if (worker.workspaceMode === "direct") return Promise.resolve(undefined);
    const epoch = this.epoch;
    const key = groupKey(worker);
    const valid = () => {
      if (epoch !== this.epoch || key !== groupKey(worker))
        throw new Error("Relay review assignment was superseded");
    };
    return this.serial(async () => {
      valid();
      if (worker.owner.id !== this.id) throw new Error("Worker belongs to another Relay");
      const previous = this.assignments.get(worker.id);
      if (
        previous?.key === key &&
        previous.turn === turn &&
        previous.workerSaved &&
        previous.pinned === !!worker.checkout &&
        !this.unpublished.has(previous.reviewId)
      ) {
        return previous.reviewId;
      }
      let id = previous?.key === key ? previous.reviewId : this.groups.get(key);
      const unfinished = id !== undefined && this.unpublished.has(id);
      let store = id ? await this.load(id, unfinished) : undefined;
      valid();
      if (
        store &&
        id &&
        store.list().some((review) => review.id === id) &&
        store.get(id).workers.length >= 100 &&
        !store.get(id).workers.some((item) => item.runId === worker.id)
      ) {
        store = undefined;
        id = undefined;
      }
      const fresh = !id || unfinished;
      id ??= randomUUID();
      if (fresh) this.unpublished.add(id);
      // Keep the accepted worker's evidence link even if a later write fails.
      const assignment: Assignment = {
        key,
        reviewId: id,
        targetId: worker.target.id,
        turn,
        pinned: !!worker.checkout,
        workerSaved: false,
      };
      this.assignments.set(worker.id, assignment);
      if (
        previous &&
        previous.key !== key &&
        ![...this.assignments.values()].some((item) => item.key === previous.key) &&
        !this.released.has(previous.key) &&
        this.groups.get(previous.key) === previous.reviewId
      )
        this.groups.delete(previous.key);
      if (fresh || !this.groups.has(key)) this.groups.set(key, id);
      if (!store) store = await this.load(id, true);
      valid();
      if (!store.list().some((review) => review.id === id)) {
        await store.create(
          origin?.chatId ?? this.id,
          origin?.turn ?? 0,
          worker.label ?? `${worker.provider} changes`,
          {
            conversationId: this.id,
            generation: worker.owner.generation,
            taskId: worker.owner.taskId,
            targetId: worker.target.id,
            cwd: worker.target.cwd,
            device: worker.target.device.toString(),
            inode: worker.target.inode.toString(),
            workspaceMode: worker.workspaceMode,
            ...(worker.exploratory ? { exploratory: true as const } : {}),
            ...(baseline ? { baseline } : {}),
          },
        );
      }
      valid();
      if (baseline && !store.get(id).relay?.baseline)
        await store.mutate(id, (review) => {
          if (!review.relay) throw new Error("Missing Relay review provenance");
          review.relay.baseline = baseline;
        });
      const review = store.get(id);
      if (baseline && review.relay?.baseline !== baseline)
        throw new Error("Relay task target already has another baseline");
      if (review.relay?.baseline)
        await (await this.loop(review))?.baseline(id, review.relay.baseline);
      valid();
      if (!worker.record.base || !worker.record.branch)
        throw new Error("Relay review requires the accepted isolated worker checkout");
      await store.addWorker(
        id,
        worker.id,
        worker.label ?? worker.provider,
        turn,
        worker.checkout
          ? {
              cwd: worker.checkout.cwd,
              device: worker.checkout.device.toString(),
              inode: worker.checkout.inode.toString(),
              base: worker.record.base,
              branch: worker.record.branch,
            }
          : undefined,
      );
      const savedCheckout = store
        .get(id)
        .workers.find((item) => item.runId === worker.id)?.checkout;
      valid();
      assignment.pinned = !!savedCheckout;
      assignment.workerSaved = true;
      if (fresh) {
        const label = [...worker.target.cwd];
        const entry: RelayReviewEntry = {
          id,
          taskId: worker.owner.taskId,
          targetId: worker.target.id,
          generation: worker.owner.generation,
          title: review.title,
          targetLabel: label.slice(0, 256).join(""),
          labelTruncated: label.length > 256,
          workspaceMode: worker.workspaceMode,
          ...(worker.exploratory ? { exploratory: true as const } : {}),
          at: new Date().toISOString(),
        };
        await this.index.append(entry);
        this.unpublished.delete(id);
      }
      return id;
    });
  }
  async settled(): Promise<void> {
    await this.writes;
  }
}
