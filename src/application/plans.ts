import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, opendir, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  type Plan,
  type PlanAction,
  type PlanCreate,
  type PlanTarget,
  type PlanUpdate,
  planMarkdown,
  planSchema,
  planSummary,
} from "../bridge/index.js";
import {
  atomicReplace,
  hostPlatform,
  PRIVATE_FILE_MODE,
  privateDirectory,
  writePrivateFile,
} from "../platform/index.js";
import {
  readRelayState,
  storageCode,
  verifyRelayStorage,
  writeRelayState,
} from "./relay-storage.js";

const MAX_BYTES = 1_048_576;
interface TimingOptions {
  now?: (() => number) | undefined;
  onTimingError?: (() => void) | undefined;
}
async function directory(path: string, strict: boolean) {
  if (strict) {
    try {
      await verifyRelayStorage(path, true);
      return;
    } catch (error) {
      if (storageCode(error) !== "ENOENT") throw error;
    }
  }
  await privateDirectory(path);
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Unsafe plan directory");
  if (strict) await verifyRelayStorage(path, true);
}
async function regular(path: string) {
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (info && (!info.isFile() || info.isSymbolicLink())) throw new Error("Unsafe plan file");
}
async function read(path: string): Promise<unknown> {
  await regular(path);
  const file = await hostPlatform().openNoFollow(path, constants.O_RDONLY);
  try {
    const info = await file.stat();
    const entry = await lstat(path);
    if (
      !info.isFile() ||
      entry.isSymbolicLink() ||
      info.dev !== entry.dev ||
      info.ino !== entry.ino ||
      info.size > MAX_BYTES
    )
      throw new Error("Unsafe plan record");
    const bytes = Buffer.alloc(MAX_BYTES + 1);
    let count = 0;
    while (count < bytes.length) {
      const result = await file.read(bytes, count, bytes.length - count, count);
      if (!result.bytesRead) break;
      count += result.bytesRead;
    }
    if (count > MAX_BYTES) throw new Error("Plan record too large");
    return JSON.parse(bytes.subarray(0, count).toString("utf8"));
  } finally {
    await file.close();
  }
}
async function write(path: string, data: string, strict = false) {
  if (Buffer.byteLength(data) > MAX_BYTES) throw new Error("Plan storage limit reached");
  await regular(path);
  if (strict)
    await verifyRelayStorage(path, false).catch((error) => {
      if (storageCode(error) !== "ENOENT") throw error;
    });
  const temporary = join(dirname(path), `${randomUUID()}.tmp`);
  try {
    await writePrivateFile(temporary, data, { flag: "wx", mode: PRIVATE_FILE_MODE });
    await atomicReplace(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Conversation-owned documents. Saved state never grants execution authority. */
export class PlanStore {
  private records = new Map<string, Plan>();
  private writes: Promise<unknown> = Promise.resolve();
  private readonly markdownRoot: string;
  private readonly recordRoot: string;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private timingStopped = false;
  private timingFailed = false;
  private constructor(
    readonly root: string,
    readonly chatId: string,
    private readonly strict: boolean,
    private readonly timing: TimingOptions,
  ) {
    this.markdownRoot = join(root, "plans");
    this.recordRoot = join(root, ".code60", "plans");
  }
  private async directories() {
    for (const path of [this.root, join(this.root, ".code60"), this.recordRoot, this.markdownRoot])
      await directory(path, this.strict);
  }
  static async open(root: string, chatId: string, strict = false, timing: TimingOptions = {}) {
    const store = new PlanStore(root, chatId, strict, timing);
    await store.directories();
    const entries: string[] = [];
    if (strict) {
      for await (const entry of await opendir(store.recordRoot)) {
        if (!/^[a-f0-9-]{36}\.json$/.test(entry.name))
          throw new Error("Unrecognized Relay plan metadata");
        entries.push(entry.name);
        if (entries.length > 100) throw new Error("Plan limit reached");
      }
    } else
      entries.push(
        ...(await readdir(store.recordRoot)).filter((name) => /^[a-f0-9-]{36}\.json$/.test(name)),
      );
    if (entries.length > 100) throw new Error("Plan limit reached");
    const orders = new Set<number>();
    for (const entry of entries) {
      const path = join(store.recordRoot, entry);
      const plan = planSchema.parse(await (strict ? readRelayState(path, MAX_BYTES) : read(path)));
      if (plan.chatId !== chatId || entry !== `${plan.id}.json`)
        throw new Error("Invalid plan identity");
      if (orders.has(plan.creationOrder)) throw new Error("Duplicate plan creation order");
      orders.add(plan.creationOrder);
      store.records.set(plan.id, structuredClone(plan));
      // A project chat's queued plan waits in its lasting mailbox until it is delivered, so it
      // stays queued; a running one, and any of Relay's (strict), was interrupted.
      if (plan.state === "running" || (strict && plan.state === "queued")) {
        plan.state = "paused";
        plan.error = "Execution interrupted. Inspect previous work before continuing.";
        plan.revision++;
      }
      await store.save(plan, true); // Recovery excludes downtime and repairs Markdown.
    }
    return store;
  }
  list() {
    return [...this.records.values()]
      .filter((plan) => !plan.rewound)
      .sort((a, b) => a.creationOrder - b.creationOrder)
      .map(planSummary);
  }
  active() {
    return [...this.records.values()].find(
      (plan) => !plan.rewound && !["completed", "dismissed"].includes(plan.state),
    );
  }
  get(id: string): Plan {
    const plan = this.records.get(id);
    if (!plan) throw new Error("Unknown plan in this conversation");
    return structuredClone(plan);
  }
  private serialized<T>(operation: () => Promise<T>) {
    const result = this.writes.then(operation);
    this.writes = result.catch(() => {});
    return result;
  }
  private now() {
    return Math.max(0, Math.trunc((this.timing.now ?? Date.now)()));
  }
  /** Only the host accrues timing. A recovered/restored anchor never counts downtime. */
  private trackTiming(plan: Plan, restoring: boolean) {
    const previous = this.records.get(plan.id);
    if (restoring) {
      if (plan.executionTiming) delete plan.executionTiming.runningSince;
      return;
    }
    const now = this.now();
    const timing: Plan["executionTiming"] = previous?.executionTiming
      ? { ...previous.executionTiming }
      : previous?.state === "draft" || !previous
        ? { elapsedMs: 0 }
        : undefined;
    if (previous?.state === "running" && timing?.runningSince !== undefined)
      timing.elapsedMs = Math.min(
        Number.MAX_SAFE_INTEGER,
        timing.elapsedMs + Math.max(0, now - timing.runningSince),
      );
    if (plan.state === "running") {
      plan.executionTiming = {
        ...(timing ?? { elapsedMs: 0, historyIncomplete: true }),
        runningSince: now,
      };
    } else if (timing) {
      delete timing.runningSince;
      plan.executionTiming = timing;
    }
  }
  private scheduleTiming() {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.timingStopped || ![...this.records.values()].some((plan) => plan.state === "running"))
      return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.checkpointTiming()
        .then(() => {
          this.timingFailed = false;
        })
        .catch(() => {
          if (!this.timingFailed) {
            this.timingFailed = true;
            try {
              this.timing.onTimingError?.();
            } catch {
              /* A warning cannot alter execution. */
            }
          }
        })
        .finally(() => this.scheduleTiming());
    }, 5_000);
    this.timer.unref();
  }
  /** Owner teardown cancels even a queued checkpoint, without reviving authority. */
  stopTiming() {
    this.timingStopped = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }
  checkpointTiming(): Promise<void> {
    return this.serialized(async () => {
      if (this.timingStopped) return;
      for (const original of this.records.values()) {
        if (original.state !== "running" || original.rewound) continue;
        const plan = structuredClone(original);
        this.trackTiming(plan, false);
        await this.saveRecord(plan);
      }
    });
  }
  private async saveRecord(plan: Plan) {
    planSchema.parse(plan);
    const path = join(this.recordRoot, `${plan.id}.json`);
    if (this.strict) await writeRelayState(path, plan, this.records.get(plan.id), MAX_BYTES);
    else await write(path, JSON.stringify(plan));
    this.records.set(plan.id, structuredClone(plan));
  }
  private async save(plan: Plan, restoring = false) {
    this.trackTiming(plan, restoring);
    planSchema.parse(plan);
    await this.directories();
    // The record is the commit point; reopening regenerates any interrupted projection.
    await write(join(this.markdownRoot, `${plan.id}.md`), planMarkdown(plan), this.strict);
    try {
      await this.saveRecord(plan);
    } catch (error) {
      const previous = this.records.get(plan.id);
      if (previous)
        await write(
          join(this.markdownRoot, `${plan.id}.md`),
          planMarkdown(previous),
          this.strict,
        ).catch(() => {});
      throw error;
    }
    this.scheduleTiming();
    return this.get(plan.id);
  }
  create(request: PlanCreate, project: string | null, targets?: readonly PlanTarget[]) {
    return this.serialized(async () => {
      if (
        request.tasks.some((task) => task.target) &&
        (!targets || targets.length !== request.tasks.length)
      )
        throw new Error("Explicit plan targets are only available in Relay");
      const key = JSON.stringify({ ...request, project, ...(targets ? { targets } : {}) });
      const previous = [...this.records.values()].find(
        (plan) => plan.requestId === request.requestId,
      );
      if (previous) {
        if (previous.creationKey !== key)
          throw new Error("requestId already used with different plan arguments");
        return this.get(previous.id);
      }
      if (this.active()) throw new Error("Revise or dismiss the unfinished plan first");
      if (this.records.size >= 100) throw new Error("Plan limit reached");
      return this.save({
        format: 1,
        id: randomUUID(),
        chatId: this.chatId,
        project,
        revision: 1,
        proposalRevision: 1,
        creationOrder:
          Math.max(0, ...[...this.records.values()].map((plan) => plan.creationOrder)) + 1,
        requestId: request.requestId,
        creationKey: key,
        title: request.title,
        description: request.description,
        ...(request.outOfScope?.length ? { outOfScope: request.outOfScope } : {}),
        ...(request.assumptions?.length ? { assumptions: request.assumptions } : {}),
        ...(request.verification?.length ? { verification: request.verification } : {}),
        state: "draft",
        tasks: request.tasks.map((task, index) => ({
          id: randomUUID(),
          text: task.text,
          ...(task.details ? { details: task.details } : {}),
          ...(task.verify ? { verify: task.verify } : {}),
          state: "pending",
          note: "",
          workerIds: [],
          ...(targets?.[index] ? { target: targets[index] } : {}),
        })),
      });
    });
  }
  mutate(id: string, edit: (plan: Plan) => void) {
    return this.serialized(async () => {
      const plan = this.get(id);
      if (plan.rewound) throw new Error("This plan was discarded by Undo");
      edit(plan);
      if (plan.creationOrder !== this.records.get(id)?.creationOrder)
        throw new Error("Plan creation order cannot change");
      plan.revision++;
      return this.save(plan);
    });
  }
  rewind(prefix: readonly Plan[]): Promise<void> {
    return this.serialized(async () => {
      const kept = new Set(prefix.map((plan) => plan.id));
      for (const current of this.records.values())
        if (!kept.has(current.id) && !current.rewound)
          await this.save({
            ...current,
            state: "dismissed",
            rewound: true,
            revision: current.revision + 1,
          });
      for (const original of prefix) {
        if (original.chatId !== this.chatId) throw new Error("Checkpoint plan owner changed");
        await this.save(
          {
            ...original,
            revision: Math.max(original.revision, this.records.get(original.id)?.revision ?? 0) + 1,
            state: ["queued", "running"].includes(original.state) ? "paused" : original.state,
            tasks: original.tasks.map((task) => ({ ...task, workerIds: [] })),
          },
          true,
        );
      }
    });
  }
  update(request: PlanUpdate, targets?: readonly PlanTarget[]) {
    return this.mutate(request.planId, (plan) => {
      if (plan.revision !== request.revision)
        throw new Error("Plan changed; read the latest revision");
      if (request.operation === "revise") {
        if (
          request.draft.tasks.some((task) => task.target) &&
          (!targets || targets.length !== request.draft.tasks.length)
        )
          throw new Error("Explicit plan targets are only available in Relay");
        if (plan.state !== "draft") throw new Error("Only draft plans can be revised");
        const ids = request.draft.tasks.flatMap((task) => (task.id ? [task.id] : []));
        if (
          new Set(ids).size !== ids.length ||
          ids.some((id) => !plan.tasks.some((task) => task.id === id))
        )
          throw new Error("Invalid task identity");
        plan.title = request.draft.title;
        plan.description = request.draft.description;
        if (request.draft.outOfScope?.length) plan.outOfScope = request.draft.outOfScope;
        else delete plan.outOfScope;
        if (request.draft.assumptions?.length) plan.assumptions = request.draft.assumptions;
        else delete plan.assumptions;
        if (request.draft.verification?.length) plan.verification = request.draft.verification;
        else delete plan.verification;
        plan.tasks = request.draft.tasks.map((task, index) => ({
          id: task.id ?? randomUUID(),
          text: task.text,
          ...(task.details ? { details: task.details } : {}),
          ...(task.verify ? { verify: task.verify } : {}),
          state: "pending",
          note: "",
          workerIds: [],
          ...(targets?.[index] ? { target: targets[index] } : {}),
        }));
        plan.proposalRevision++;
      } else {
        if (plan.state !== "running")
          throw new Error("Accept or resume this plan before reporting progress");
        const task = plan.tasks.find((task) => task.id === request.taskId);
        if (!task) throw new Error("Unknown plan task");
        task.state = request.state;
        task.note = request.note;
        if (request.workerIds) task.workerIds = request.workerIds;
        if (request.state === "blocked") plan.state = "paused";
        else if (plan.tasks.every((task) => task.state === "completed")) plan.state = "completed";
      }
    });
  }
  action(request: PlanAction) {
    return this.serialized(async () => {
      if (request.chatId !== this.chatId)
        throw new Error("This plan belongs to another conversation");
      const plan = this.get(request.planId);
      if (plan.rewound) throw new Error("This plan was discarded by Undo");
      if (request.type === "accept" && plan.acceptedRevision === request.revision) return plan;
      if (plan.revision !== request.revision)
        throw new Error("Plan changed; review the latest revision");
      if (request.type === "accept") {
        if (plan.state !== "draft") throw new Error("This plan is not awaiting acceptance");
        plan.acceptedRevision = request.revision;
        plan.state = "queued";
      } else if (request.type === "resume") {
        if (!["paused", "failed"].includes(plan.state) || !plan.acceptedRevision)
          throw new Error("This plan cannot be resumed");
        plan.state = "queued";
      } else {
        if (["running", "completed"].includes(plan.state))
          throw new Error("Stop the running plan before dismissing it");
        plan.state = "dismissed";
      }
      delete plan.error;
      plan.revision++;
      return this.save(plan);
    });
  }
}
