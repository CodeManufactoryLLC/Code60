import { type ChildProcess, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { serialize } from "node:v8";
import type { ConfirmationId } from "../bridge/index.js";
import {
  DEFAULT_MEMORY_SETTINGS,
  type MemoryAction,
  type MemoryBrowse,
  type MemoryCandidate,
  type MemoryDetail,
  type MemoryFailureCategory,
  type MemoryGeneration,
  type MemoryLearningFailure,
  type MemoryPage,
  type MemoryRecord,
  type MemorySettings,
  type MemorySnapshot,
  type MemorySource,
  memorySettingsSchema,
  parseValue,
} from "../bridge/index.js";
import {
  type CoreDeps,
  fitCheckpoint,
  generateAgentMemory,
  MEMORY_GENERATION_TIMEOUT_MS,
  MemoryGenerationTimeoutError,
  memoryGenerationPrompt,
  memoryProviderFailure,
  validateMemoryGeneration,
} from "../core/index.js";
import { hostPlatform } from "../platform/index.js";
import { HelperDirectory } from "./helper-directory.js";
import { MEMORY_LIMITS } from "./memory-limits.js";
import { MemoryRuntime } from "./memory-runtime.js";

type Range = {
  sources: MemorySource[];
  cursor: number;
  boundary: number;
  previous: string;
};
export type GeneratedMemory = {
  result: MemoryGeneration;
  sources: MemorySource[];
  previous: string;
};
type Provider = { name: string; command: readonly [string, ...string[]] };
export type MemoryTarget = { cwd: string; device: bigint; inode: bigint };

/** Retires the idle sidecar; shorter than the maintenance interval so maintenance does not keep it alive. */
export const MEMORY_IDLE_MS = 5 * 60_000;
/** Retention is measured in days; hourly maintenance is ample. */
export const MEMORY_MAINTENANCE_MS = 60 * 60_000;

/** Consecutive failed learning jobs before "Learning is unavailable" is raised. */
export const MEMORY_FAILURE_THRESHOLD = 3;

const failureCategories = new WeakMap<object, MemoryFailureCategory>();
async function stage<T>(category: MemoryFailureCategory, run: () => Promise<T> | T): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error && typeof error === "object" && !failureCategories.has(error))
      failureCategories.set(error, category);
    throw error;
  }
}
function classifyFailure(error: unknown): MemoryFailureCategory {
  const message = error instanceof Error ? error.message : String(error);
  const tagged = error && typeof error === "object" ? failureCategories.get(error) : undefined;
  if (/timed out|timeout/i.test(message)) return "timeout";
  if (
    tagged !== "provider" &&
    tagged !== "validation" &&
    /ENOSPC|EDQUOT|EROFS|EACCES|EPERM|EIO|no space|disk|read-only|database or disk is full|readonly database/i.test(
      message,
    )
  )
    return "storage";
  return tagged ?? "provider";
}
/** Keeps the cause readable without leaking paths, addresses or secrets. */
export function redactFailureReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const line = raw.split(/\r?\n/).find((entry) => entry.trim()) ?? "";
  const text = line
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "<email>")
    .replace(/(^|[\s'"(=])((?:[A-Za-z]:)?(?:[\\/][^\s'"():,;]+)+)/g, "$1<path>")
    .replace(/\b(?:sk|pk|ghp|gho|xox[a-z])[-_][\w-]{8,}/gi, "<secret>")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "<secret>")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 200 ? `${text.slice(0, 197)}...` : text || "No further detail";
}
function failureAdvice(category: MemoryFailureCategory, provider: string | undefined): string {
  switch (category) {
    case "provider":
      return `Check that ${provider ? `the verified provider (${provider})` : "a verified provider"} is installed, signed in and within its limits.`;
    case "timeout":
      return "The provider or the Memory service was too slow; try again later.";
    case "validation":
      return "The provider's answer was rejected. Memory retries with new conversation text.";
    case "storage":
      return "Check available disk space and write access to Code60's data folder.";
    case "sidecar":
      return "Restart Code60 if this continues.";
  }
}
const CATEGORY_LABEL: Record<MemoryFailureCategory, string> = {
  provider: "the provider failed",
  timeout: "learning timed out",
  validation: "the provider's output was rejected",
  storage: "saving to storage failed",
  sidecar: "the Memory service failed",
};

/** Application-owned service; all SQLite/model/search work is outside Electron main. */
export class MemoryService {
  private child: ChildProcess | undefined;
  private booting: Promise<void> | undefined;
  private retiring: Promise<void> | undefined;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private readonly requests = new Map<
    string,
    {
      resolve(value: unknown): void;
      reject(error: Error): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private readonly runtimes = new Set<MemoryRuntime>();
  private readonly listeners = new Set<() => void>();
  private readonly jobs = new Map<string, { abort: AbortController; done: Promise<unknown> }>();
  private generationQueue: Promise<void> = Promise.resolve();
  private revision = 0;
  get generationRevision() {
    return this.revision;
  }
  private closed = false;
  private warning: string | null = null;
  private learningFailure: MemoryLearningFailure | null = null;
  private availabilityWarning: string | null = null;
  private providerKey = "";
  private mutating = 0;
  private toggling = false;
  private loaded = false;
  private maintenance: ReturnType<typeof setTimeout> | undefined;
  paused = false;
  settings: MemorySettings = structuredClone(DEFAULT_MEMORY_SETTINGS);
  readonly limits = { ...MEMORY_LIMITS };
  get capturing() {
    return this.loaded && !this.closed && !this.paused && !this.toggling && this.settings.enabled;
  }
  get learning() {
    return this.capturing && !this.mutating;
  }
  async loadSettings() {
    if (!this.loaded) await this.ready();
  }
  private scheduleMaintenance() {
    if (this.closed || !this.settings.retentionDays) {
      clearTimeout(this.maintenance);
      this.maintenance = undefined;
      return;
    }
    if (this.maintenance) return;
    this.maintenance = setTimeout(() => {
      this.maintenance = undefined;
      void this.call("maintain")
        .then(() => {
          if (this.warning === "Memory retention could not finish. Check available storage.") {
            this.warning = null;
            this.changed();
          }
        })
        .catch(() => this.report("Memory retention could not finish. Check available storage."))
        .finally(() => this.scheduleMaintenance());
    }, MEMORY_MAINTENANCE_MS);
    this.maintenance.unref();
  }

  constructor(
    private readonly root: string,
    private readonly modelRoot: string,
    private readonly deps: CoreDeps,
    private readonly provider: () => Provider | null,
    private readonly active = true,
    private readonly helpers = new HelperDirectory(),
    private readonly alternatives: () => readonly Provider[] = () => [],
  ) {}
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private changed() {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {}
    }
  }
  private failureNote(failure: MemoryLearningFailure) {
    return `The last learning attempt failed (${failure.category}): ${failure.reason}. One failure is not treated as a problem; this is shown if it repeats.`;
  }
  private recordFailure(error: unknown) {
    const category = classifyFailure(error);
    const failure: MemoryLearningFailure = {
      category,
      reason: redactFailureReason(error),
      count: (this.learningFailure?.count ?? 0) + 1,
      at: new Date().toISOString(),
    };
    this.learningFailure = failure;
    if (failure.count >= MEMORY_FAILURE_THRESHOLD)
      this.report(
        `Learning is unavailable: ${CATEGORY_LABEL[category]} ${failure.count} times in a row (${failure.reason}). ${failureAdvice(category, this.provider()?.name)}`,
      );
    else this.changed();
  }
  report(message: string) {
    this.warning = message;
    this.changed();
  }
  reportUnavailable(message: string) {
    this.availabilityWarning = message;
    this.changed();
  }
  async syncProvider() {
    const key = JSON.stringify(this.provider());
    if (key === this.providerKey) return;
    this.providerKey = key;
    this.revision++;
    await this.stopJobs();
  }
  cancelConversation(cid: string) {
    this.jobs.get(cid)?.abort.abort();
  }
  async rewind(key: string, turn: number): Promise<void> {
    if (!this.active) return;
    await this.loadSettings();
    const runtimes = [...this.runtimes].filter((runtime) => runtime.matches(key));
    for (const runtime of runtimes) runtime.invalidateContext();
    await Promise.all(runtimes.map((runtime) => runtime.settle()));
    const ids = await this.call<string[]>("rewind", key, turn);
    const jobs = ids.flatMap((id) => {
      const job = this.jobs.get(id);
      return job ? [job] : [];
    });
    for (const job of jobs) job.abort.abort();
    await Promise.allSettled(jobs.map((job) => job.done));
    this.changed();
  }
  /**
   * A project chat was deleted: the memories only it kept go, with their evidence. Memory that
   * is off has nothing stored to remove. Returns how many memories went.
   */
  async forgetChat(directory: string): Promise<number> {
    if (!this.active) return 0;
    const removed = await this.call<number>("forget-chat", directory);
    this.revision++;
    this.changed();
    return removed;
  }
  attach(
    deps: CoreDeps,
    role: "relay" | "project" | "worker",
    project?: string | null,
    key?: string,
    targets?: () => readonly MemoryTarget[],
    /** Whose memories this runtime recalls, when that outlives `key` (Relay connections). */
    owner?: string,
  ): CoreDeps {
    if (!this.active) return deps;
    return {
      ...deps,
      memory: (record, repository) => {
        const runtime = new MemoryRuntime(
          this,
          role,
          key ?? record.id,
          project === undefined ? repository : project,
          targets,
          owner,
        );
        this.runtimes.add(runtime);
        return runtime;
      },
    };
  }
  release(runtime: MemoryRuntime) {
    this.runtimes.delete(runtime);
  }
  private async ready() {
    while (this.retiring) await this.retiring;
    if (this.closed) throw new Error("Memory service is stopping");
    if (this.booting) return this.booting;
    if (this.child) return;
    const child = fork(fileURLToPath(new URL("./memory-worker.js", import.meta.url)), [], {
      execPath: process.execPath,
      execArgv: [],
      serialization: "advanced",
      env: { ...process.env },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    this.child = child;
    child.on(
      "message",
      (message: { id?: string; error?: string; result?: unknown; changed?: boolean }) => {
        if (message.changed) {
          this.changed();
          return;
        }
        if (typeof message.id !== "string") return;
        const pending = this.requests.get(message.id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.requests.delete(message.id);
        if (message.error) pending.reject(new Error(message.error));
        else pending.resolve(message.result);
        this.armIdle();
      },
    );
    const failed = () => {
      if (this.child !== child) return;
      this.child = undefined;
      this.booting = undefined;
      for (const request of this.requests.values()) {
        clearTimeout(request.timer);
        request.reject(new Error("Memory sidecar stopped"));
      }
      this.requests.clear();
    };
    child.once("error", failed);
    child.once("exit", failed);
    this.booting = this.request<{ settings: MemorySettings }>("init", [this.root, this.modelRoot])
      .then((snapshot) => {
        this.settings = snapshot.settings;
        this.loaded = true;
        this.availabilityWarning = null;
        this.scheduleMaintenance();
      })
      .catch(async (error: unknown) => {
        // A worker that failed `init` has no store. Keeping it would make every later
        // `ready()` succeed while every request fails, so retire it and let the next call retry.
        if (this.child === child) await this.retireChild(false);
        throw error;
      })
      .finally(() => {
        this.booting = undefined;
      });
    return this.booting;
  }
  private async retireChild(graceful: boolean): Promise<void> {
    clearTimeout(this.idle);
    this.idle = undefined;
    while (this.retiring) await this.retiring;
    const child = this.child;
    if (!child) return;
    this.child = undefined;
    this.booting = undefined;
    for (const request of this.requests.values()) {
      clearTimeout(request.timer);
      request.reject(new Error("Memory sidecar stopped"));
    }
    this.requests.clear();
    if (child.exitCode !== null || child.signalCode !== null) return;
    const retiring = new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        child.off("exit", done);
        child.off("error", done);
        resolve();
      };
      const timer = setTimeout(() => {
        try {
          hostPlatform().forceStop(child);
        } catch {}
      }, 1000);
      timer.unref?.();
      child.once("exit", done);
      child.once("error", done);
      if (graceful && child.connected) {
        try {
          child.disconnect();
        } catch {
          try {
            child.kill();
          } catch {}
        }
      } else {
        try {
          child.kill();
        } catch {}
      }
    }).finally(() => {
      if (this.retiring === retiring) this.retiring = undefined;
    });
    this.retiring = retiring;
    await retiring;
  }
  /**
   * Retires `child` for idleness only if it is still the current child with nothing in flight.
   * The wait for an earlier retirement can outlast the idle state the timer saw.
   */
  private async retireIdle(child: ChildProcess | undefined): Promise<void> {
    while (this.retiring) await this.retiring;
    if (!child || this.child !== child || this.requests.size) return;
    await this.retireChild(true);
  }
  private armIdle() {
    clearTimeout(this.idle);
    if (this.requests.size) return;
    const child = this.child;
    this.idle = setTimeout(() => {
      void this.retireIdle(child);
    }, MEMORY_IDLE_MS);
    this.idle.unref();
  }
  private request<T>(op: string, args: unknown[]): Promise<T> {
    const child = this.child;
    if (!child?.connected) return Promise.reject(new Error("Memory sidecar is unavailable"));
    if (this.requests.size >= 64 || serialize(args).byteLength > 256000)
      return Promise.reject(new Error("Memory queue or request limit exceeded"));
    clearTimeout(this.idle);
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => {
        this.requests.delete(id);
        reject(new Error("Memory operation timed out"));
        child.kill();
      }, 30000);
      this.requests.set(id, { resolve: (value) => resolve(value as T), reject, timer });
      child.send({ id, op, args }, (error) => {
        if (!error) return;
        clearTimeout(timer);
        this.requests.delete(id);
        reject(new Error("Memory request could not be sent"));
      });
    });
  }
  async call<T>(op: string, ...args: unknown[]): Promise<T> {
    await this.ready();
    return this.request<T>(op, args);
  }
  /**
   * Starts no sidecar once `signal` has aborted, and ignores a reply that arrives after it aborts.
   * A request already sent to the sidecar still runs there.
   */
  async snapshot(signal?: AbortSignal): Promise<MemorySnapshot> {
    signal?.throwIfAborted();
    const revision = this.revision;
    const snapshot = await this.call<
      Omit<MemorySnapshot, "provider" | "warning" | "busy"> & { retentionFailed?: boolean }
    >("snapshot");
    signal?.throwIfAborted();
    if (revision === this.revision && !this.mutating) {
      this.settings = snapshot.settings;
      this.loaded = true;
      this.availabilityWarning = null;
      this.scheduleMaintenance();
    }
    return {
      ...snapshot,
      provider: this.provider()?.name ?? null,
      note: this.learningFailure && !this.warning ? this.failureNote(this.learningFailure) : null,
      learningFailure: this.learningFailure,
      warning:
        this.warning ??
        this.availabilityWarning ??
        (snapshot.retentionFailed
          ? "Memory retention could not finish. Check available storage."
          : snapshot.indexFailed
            ? "Semantic search needs repair. Keyword recall remains available."
            : null),
      busy: this.jobs.size > 0,
    };
  }
  browse(query: MemoryBrowse) {
    return this.call<MemoryPage>("browse", query);
  }
  detail(id: string) {
    return this.call<MemoryDetail>("detail", id);
  }
  /** Active memories whose text shares a keyword with the query, for the Search page. */
  find(query: string) {
    return this.call<MemoryRecord[]>("find", query);
  }
  /**
   * Where an explicit memory tool may act: the live runtime's own conversation and execution
   * targets. Scope comes from the host, never from tool arguments.
   */
  async toolScope(key: string) {
    if (!this.active) throw new Error("Memory is unavailable in this application.");
    await this.loadSettings();
    const runtime = [...this.runtimes].find((entry) => entry.matches(key));
    if (!runtime) throw new Error("Memory is not attached to this conversation.");
    return runtime.toolScope();
  }
  searchMemories(cid: string, query: string, targets: readonly MemoryTarget[]) {
    return this.call<{ records: MemoryRecord[]; warning?: string }>("search", cid, query, targets);
  }
  visibleMemories(
    cid: string,
    targets: readonly MemoryTarget[],
    query: { type?: MemoryRecord["type"]; state?: MemoryRecord["state"]; cursor?: string },
  ) {
    return this.call<MemoryPage>("visible", cid, targets, query);
  }
  scopedMemory(cid: string, targets: readonly MemoryTarget[], id: string) {
    return this.call<MemoryDetail | undefined>("scoped", cid, targets, id);
  }
  /** Stores one memory an agent asked for. Resolves undefined when an identical one exists. */
  async rememberMemory(cid: string, candidate: Omit<MemoryCandidate, "citations">) {
    if (!this.learning)
      throw new Error(
        "Memory is off or changing, so nothing was stored. Ask the person to turn Memory on in Settings > Memory.",
      );
    const stored = await this.call<MemoryRecord | undefined>(
      "remember",
      cid,
      candidate,
      this.provider()?.name ?? "",
    );
    this.changed();
    return stored;
  }
  markMemoriesUsed(ids: readonly string[]) {
    return this.call("used", ids);
  }
  async action(
    action: MemoryAction,
    confirm: (presentation: ConfirmationId, detail: string) => Promise<boolean>,
  ) {
    if (this.mutating) throw new Error("Memory settings are changing. Try again.");
    await this.loadSettings();
    let retentionToken: string | undefined;
    if (action.type === "configure") {
      parseValue(memorySettingsSchema, action.settings);
      const before = this.settings.retentionDays;
      const after = action.settings.retentionDays;
      if (after && (!before || after < before)) {
        const preview = await this.call<{ token: string; count: number }>(
          "retention-preview",
          after,
        );
        if (
          !(await confirm(
            "enable-retention",
            `${preview.count} unpinned memories are currently older than ${after} days and will be deleted. Future unpinned memories will also expire after ${after} days. Original transcripts are kept.`,
          ))
        )
          return false;
        retentionToken = preview.token;
      }
    }
    if (action.type === "promote" || action.type === "forget" || action.type === "forget-scope") {
      const record = "id" in action ? (await this.detail(action.id)).record : undefined;
      if (
        !(await confirm(
          action.type === "promote" ? "share-memory" : "forget-memories",
          action.type === "promote"
            ? `${record?.text ?? ""}\n\nAll projects and agents may receive this memory. Original scope and evidence remain visible.`
            : "Exclude these derived memories from future recall and suppress recreation from the same sources. Original transcripts and already running agent context are not erased.",
        ))
      )
        return false;
    }
    if (this.mutating) throw new Error("Memory settings are changing. Try again.");
    this.revision++;
    this.mutating++;
    this.toggling =
      action.type === "configure" && action.settings.enabled !== this.settings.enabled;
    if (this.toggling) for (const runtime of this.runtimes) runtime.learningChanged();
    try {
      await this.stopJobs();
      await Promise.all([...this.runtimes].map((runtime) => runtime.settle()));
      if (action.type === "reindex") await this.call("reindex");
      else if (action.type === "configure")
        await this.call("configure", action.settings, retentionToken);
      else await this.call("action", action);
      if (action.type === "configure") this.settings = action.settings;
      if (action.type === "forget" || action.type === "forget-scope")
        for (const runtime of this.runtimes) runtime.invalidateContext();
      this.warning = null;
      this.availabilityWarning = null;
      return true;
    } finally {
      this.revision++;
      this.mutating--;
      this.toggling = false;
      for (const runtime of this.runtimes) runtime.resumeLearning();
      this.scheduleMaintenance();
      this.changed();
    }
  }
  private enqueue<T>(id: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.mutating || this.closed)
      return Promise.reject(new Error("Memory settings are changing or stopping"));
    if (this.jobs.size >= 64) return Promise.reject(new Error("Memory generation queue is full"));
    const revision = this.revision;
    const abort = new AbortController();
    let started = false;
    let cancelQueued = () => {};
    let entry: { abort: AbortController; done: Promise<unknown> } | undefined;
    const forget = () => {
      // A newer job may already use this id; only remove the entry this job created.
      if (entry && this.jobs.get(id) === entry) this.jobs.delete(id);
    };
    const cancelled = new Promise<T>((_resolve, reject) => {
      cancelQueued = () => {
        if (started) return;
        forget();
        this.changed();
        reject(new Error("Memory generation cancelled"));
      };
      abort.signal.addEventListener("abort", cancelQueued, { once: true });
    });
    const job = this.generationQueue.then(async () => {
      if (abort.signal.aborted || revision !== this.revision)
        throw new Error("Memory generation cancelled");
      started = true;
      const value = await run(abort.signal);
      abort.signal.throwIfAborted();
      if (revision !== this.revision) throw new Error("Memory generation was superseded");
      return value;
    });
    const settled = job.finally(() => {
      abort.signal.removeEventListener("abort", cancelQueued);
      forget();
      this.changed();
    });
    const done = Promise.race([settled, cancelled]);
    entry = { abort, done };
    this.jobs.set(id, entry);
    this.generationQueue = settled.then(
      () => {},
      () => {},
    );
    this.changed();
    return done;
  }
  /** All attempts share the checkpoint budget. Refresh membership before each new start. */
  private async runHelper(first: Provider, prompt: string, signal: AbortSignal) {
    const deadline = new AbortController();
    const timer = setTimeout(
      () => deadline.abort(new MemoryGenerationTimeoutError()),
      MEMORY_GENERATION_TIMEOUT_MS,
    );
    const budget = AbortSignal.any([signal, deadline.signal]);
    try {
      return await this.tryProviders(first, prompt, budget);
    } finally {
      clearTimeout(timer);
    }
  }
  private async tryProviders(first: Provider, prompt: string, budget: AbortSignal) {
    const tried = new Set<string>();
    let provider = first;
    for (;;) {
      budget.throwIfAborted();
      const cwd = await this.helpers.use();
      budget.throwIfAborted();
      tried.add(provider.name);
      try {
        const value = await generateAgentMemory(
          this.deps.agents,
          { ...provider, cwd },
          prompt,
          budget,
        );
        return { value, provider: provider.name };
      } catch (error) {
        if (budget.aborted || !memoryProviderFailure(error)) throw error;
        const next = this.alternatives().find((entry) => !tried.has(entry.name));
        if (!next) throw error;
        provider = next;
      }
    }
  }
  private async extract(
    sources: MemorySource[],
    previous: string,
    signal: AbortSignal,
    learning: boolean,
  ) {
    const primary = this.provider();
    if (!primary) throw new Error("Select a verified orchestration provider to prepare context");
    const { value, provider } = await stage("provider", () =>
      this.runHelper(primary, memoryGenerationPrompt(sources, previous, learning), signal),
    );
    const result = await stage("validation", () =>
      fitCheckpoint(
        validateMemoryGeneration(value, sources, previous),
        this.limits.checkpointTokens,
      ),
    );
    if (!learning) result.memories = [];
    return { result, provider };
  }
  summarize(sources: MemorySource[], previous: string, signal: AbortSignal) {
    const id = `continuity:${randomUUID()}`;
    const cancel = () => this.cancelConversation(id);
    const done = this.enqueue(id, async (ownSignal) => {
      const { result } = await this.extract(
        sources,
        previous,
        AbortSignal.any([signal, ownSignal]),
        false,
      );
      return result;
    });
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    return done.finally(() => signal.removeEventListener("abort", cancel));
  }
  generate(cid: string): Promise<GeneratedMemory | undefined> {
    const existing = this.jobs.get(cid);
    if (existing) return existing.done as Promise<GeneratedMemory | undefined>;
    const startRevision = this.revision;
    const done = this.enqueue(cid, async (signal) => {
      if (!this.learning) return;
      const revision = this.revision;
      const range = await stage("sidecar", () => this.call<Range>("range", cid));
      if (!range.sources.length || !this.learning) return;
      const { result, provider } = await this.extract(range.sources, range.previous, signal, true);
      signal.throwIfAborted();
      if (!this.learning || revision !== this.revision)
        throw new Error("Memory generation was superseded");
      await stage("sidecar", () =>
        this.call("publish", cid, range.cursor, range.boundary, result, provider, range.previous),
      );
      this.warning = null;
      this.learningFailure = null;
      return { result, sources: range.sources, previous: range.previous };
    });
    const abort = this.jobs.get(cid)?.abort;
    // Close, rewind, rollover, provider changes and settings edits cancel or supersede jobs on
    // purpose; those are not provider failures and must not leave a lasting warning.
    const cancelledOnPurpose = () =>
      Boolean(abort?.signal.aborted) || this.revision !== startRevision;
    return done.catch((error: unknown) => {
      if (this.learning && !cancelledOnPurpose()) this.recordFailure(error);
      throw error;
    });
  }
  async stopJobs() {
    for (const runtime of this.runtimes) runtime.pause();
    const jobs = [...this.jobs.values()];
    for (const job of jobs) job.abort.abort();
    await Promise.allSettled(jobs.map((job) => job.done));
  }
  /**
   * Gracefully retires the current stateless sidecar so the next request spawns a fresh
   * worker process. Unlike `close()` or `stop()`, this preserves service availability
   * (`closed`, `paused`, and retention maintenance remain unchanged).
   */
  async retireSidecar(): Promise<boolean> {
    if (this.closed) return false;
    clearTimeout(this.idle);
    this.idle = undefined;
    if (!this.child && !this.retiring) return false;
    await this.retireChild(true);
    this.changed();
    return true;
  }
  async stop() {
    this.paused = true;
    this.revision++;
    await this.stopJobs();
    await this.retireChild(false);
  }
  async close() {
    this.closed = true;
    clearTimeout(this.maintenance);
    await this.stop();
    await this.helpers.remove();
  }
}
