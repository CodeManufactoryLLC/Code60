import { type ChildProcess, fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type BoundCodebaseSearchArgs,
  CODEBASE_SEARCH_LIMITS,
  CODEBASE_SEARCH_SERVER_NAME,
  type CodebaseFetchStatus,
  type CodebaseFolderReport,
  type CodebaseIndexedRepository,
  type CodebaseIndexOverview,
  type CodebaseIndexProgress,
  type CodebaseIndexStatus,
  type CodebaseSearchResult,
  codebaseFolderNotice,
  codebaseSearchToolsForRole,
  parseCodebaseSearchArgs,
  parseCodebaseStatusArgs,
} from "../bridge/index.js";
import type {
  CodebaseFolderState,
  CodebaseGitOps,
  CodebaseMainSnapshot,
  Git,
  SessionResourceFactory,
} from "../core/index.js";
import { diagnosticText, hostPlatform } from "../platform/index.js";
import { CODEBASE_LIMITS, detectCodeLanguage, isIndexableCodeFile } from "../search/index.js";
import type { CodeModeService } from "./code-mode-service.js";
import {
  CODEBASE_CHUNKER_IDENTITY,
  CODEBASE_MODEL_IDENTITY,
  CODEBASE_MODEL_LABEL,
  type StoredRepository,
  type StoredRepositorySummary,
} from "./codebase-store.js";
import type {
  CodebaseDeletePathsInput,
  CodebaseFinalizeInput,
  CodebaseIndexBatchInput,
  CodebaseIndexBatchResult,
  CodebaseIndexFileInput,
  CodebaseWorkerSearchInput,
  CodebaseWorkerSearchOutput,
} from "./codebase-worker.js";
import type { McpRuntime, McpRuntimePorts } from "./mcp-runtime.js";

const DEFAULT_FETCH_COOLDOWN_MS = 60_000;
const DEFAULT_REFRESH_INTERVAL_MS = 5 * 60_000;
const DEFAULT_INLINE_WAIT_MS = 15_000;
const DEFAULT_REFRESH_WAIT_MS = 3_000;
const DEFAULT_IDLE_TIMEOUT_MS = 120_000;
const DEFAULT_CALL_TIMEOUT_MS = 120_000;
const FILE_BATCH_SIZE = 24;

export interface CodebaseWorkerClient {
  call<T>(op: string, args: unknown[], signal?: AbortSignal): Promise<T>;
  close(): Promise<void>;
}

export interface CodebaseServiceOptions {
  fetchCooldownMs?: number;
  refreshIntervalMs?: number;
  inlineWaitMs?: number;
  refreshWaitMs?: number;
  idleTimeoutMs?: number;
  worker?: CodebaseWorkerClient;
}

function repoKeyOf(commonDir: string): string {
  return createHash("sha256").update(commonDir).digest("hex");
}

/**
 * Returns the path to persist for a repository shared by several worktrees. Linked worktrees are
 * often ephemeral, so prefer the primary worktree (the parent of a non-bare `.git` common dir).
 */
function primaryTopLevel(commonDir: string, topLevel: string): string {
  if (basename(commonDir) === ".git") {
    const primary = dirname(commonDir);
    if (existsSync(primary)) return primary;
  }
  return topLevel;
}

function folderReport(state: CodebaseFolderState): CodebaseFolderReport {
  const counts = {
    upstream: state.upstream?.name ?? null,
    behind: state.upstream?.behind ?? 0,
    ahead: state.upstream?.ahead ?? 0,
    uncommittedFiles: state.uncommittedFiles,
  };
  const notice = codebaseFolderNotice(counts);
  return { branch: state.branch, commit: state.commit, ...counts, ...(notice ? { notice } : {}) };
}

function isCompatibleIndex(repo: StoredRepository): boolean {
  return repo.modelId === CODEBASE_MODEL_IDENTITY && repo.chunkerId === CODEBASE_CHUNKER_IDENTITY;
}

function forkCodebaseWorker(): ChildProcess {
  const workerPath = fileURLToPath(new URL("./codebase-worker.js", import.meta.url));
  if (!existsSync(workerPath)) {
    throw new Error("Codebase indexing sidecar is unavailable");
  }
  return fork(workerPath, [], {
    execPath: process.execPath,
    execArgv: [],
    serialization: "advanced",
    env: { ...process.env },
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
}

/** Lazily forks and supervises the codebase sidecar. `spawnWorker` is injectable for tests. */
export function createSidecarClient(
  stateRoot: string,
  modelRoot: string,
  idleTimeoutMs: number,
  spawnWorker: () => ChildProcess = forkCodebaseWorker,
): CodebaseWorkerClient {
  let child: ChildProcess | undefined;
  let booting: Promise<void> | undefined;
  let retiring: Promise<void> | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const requests = new Map<
    string,
    {
      resolve(value: unknown): void;
      reject(error: Error): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  const armIdle = () => {
    clearTimeout(idle);
    if (requests.size > 0 || closed) return;
    idle = setTimeout(() => {
      const current = child;
      if (!current) return;
      child = undefined;
      if (current.exitCode !== null || current.signalCode !== null) return;
      retiring = new Promise<void>((resolve) => {
        const kill = setTimeout(() => hostPlatform().forceStop(current), 1_000);
        current.once("exit", () => {
          clearTimeout(kill);
          resolve();
        });
        if (current.connected) current.disconnect();
        else current.kill();
      }).finally(() => {
        retiring = undefined;
      });
    }, idleTimeoutMs);
    idle.unref();
  };

  const request = <T>(op: string, args: unknown[], signal?: AbortSignal): Promise<T> => {
    const current = child;
    if (!current?.connected) return Promise.reject(new Error("Codebase sidecar is unavailable"));
    if (signal?.aborted) return Promise.reject(new Error("Codebase operation cancelled"));
    clearTimeout(idle);
    return new Promise<T>((resolve, reject) => {
      const id = randomUUID();
      const onAbort = () => {
        const pending = requests.get(id);
        if (!pending) return;
        clearTimeout(pending.timer);
        requests.delete(id);
        reject(new Error("Codebase operation cancelled"));
        armIdle();
      };
      const timer = setTimeout(() => {
        requests.delete(id);
        signal?.removeEventListener("abort", onAbort);
        reject(new Error("Codebase search operation timed out"));
        current.kill();
      }, DEFAULT_CALL_TIMEOUT_MS);
      requests.set(id, {
        resolve: (value) => {
          signal?.removeEventListener("abort", onAbort);
          resolve(value as T);
        },
        reject: (error) => {
          signal?.removeEventListener("abort", onAbort);
          reject(error);
        },
        timer,
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      current.send({ id, op, args }, (error) => {
        if (!error) return;
        const pending = requests.get(id);
        if (!pending) return;
        clearTimeout(pending.timer);
        requests.delete(id);
        signal?.removeEventListener("abort", onAbort);
        reject(new Error("Could not send request to codebase sidecar"));
      });
    });
  };

  const ready = async (): Promise<void> => {
    await retiring;
    if (closed) throw new Error("Codebase search service is stopping");
    if (booting) return booting;
    if (child?.connected) return;
    const spawned = spawnWorker();
    child = spawned;
    spawned.on("message", (message: { id?: string; error?: string; result?: unknown }) => {
      if (typeof message.id !== "string") return;
      const pending = requests.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      requests.delete(message.id);
      if (message.error) pending.reject(new Error(message.error));
      else pending.resolve(message.result);
      armIdle();
    });
    const failed = () => {
      if (child !== spawned) return;
      child = undefined;
      booting = undefined;
      for (const pending of requests.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error("Codebase sidecar stopped"));
      }
      requests.clear();
    };
    spawned.once("error", failed);
    spawned.once("exit", failed);
    booting = request("init", [stateRoot, modelRoot])
      .then(
        () => {},
        (error: unknown) => {
          // Never cache a connected worker whose store failed to open: every later RPC would fail.
          if (child === spawned) child = undefined;
          if (spawned.exitCode === null && spawned.signalCode === null) spawned.kill();
          throw error;
        },
      )
      .finally(() => {
        booting = undefined;
      });
    return booting;
  };

  return {
    async call<T>(op: string, args: unknown[], signal?: AbortSignal): Promise<T> {
      await ready();
      return request<T>(op, args, signal);
    },
    async close(): Promise<void> {
      closed = true;
      clearTimeout(idle);
      const current = child;
      child = undefined;
      for (const pending of requests.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error("Codebase search service closed"));
      }
      requests.clear();
      if (current && current.exitCode === null && current.signalCode === null) {
        await new Promise<void>((resolve) => {
          const kill = setTimeout(() => hostPlatform().forceStop(current), 1_000);
          current.once("exit", () => {
            clearTimeout(kill);
            resolve();
          });
          if (current.connected) current.disconnect();
          else current.kill();
        });
      }
      await retiring;
    },
  };
}

function waitWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ settled: true; value: T } | { settled: false }> {
  if (timeoutMs <= 0) return Promise.resolve({ settled: false });
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Codebase search cancelled"));
      return;
    }
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const onAbort = () => finish(() => reject(new Error("Codebase search cancelled")));
    const timer = setTimeout(() => finish(() => resolve({ settled: false })), timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => finish(() => resolve({ settled: true, value })),
      (error) => finish(() => reject(error)),
    );
  });
}

/**
 * Composes multiple optional `SessionResourceFactory` instances into one factory so built-in
 * read-only code tools attach cleanly alongside user/project MCP connectors.
 */
export function composeSessionResources(
  ...factories: readonly (SessionResourceFactory | undefined)[]
): SessionResourceFactory | undefined {
  const active = factories.filter((f): f is SessionResourceFactory => f !== undefined);
  if (active.length === 0) return undefined;
  if (active.length === 1) return active[0];
  return async (context, signal) => {
    const acquired: Awaited<ReturnType<SessionResourceFactory>>[] = [];
    try {
      for (const factory of active) {
        acquired.push(await factory(context, signal));
      }
    } catch (error) {
      await Promise.allSettled(acquired.map((resource) => resource.close()));
      throw error;
    }
    return {
      servers: acquired.flatMap((resource) => resource.servers),
      beginTurn(deadline: number) {
        for (const resource of acquired) resource.beginTurn(deadline);
      },
      endTurn() {
        for (const resource of acquired) resource.endTurn();
      },
      async close() {
        const results = await Promise.allSettled(acquired.map((resource) => resource.close()));
        const rejected = results.find((result) => result.status === "rejected");
        if (rejected?.status === "rejected") throw rejected.reason;
      },
    };
  };
}

interface ActiveIndexJob {
  promise: Promise<StoredRepository>;
  abort: AbortController;
  progress: CodebaseIndexProgress;
  snapshot?: CodebaseMainSnapshot;
}

/** True for an error saying a path, or a folder on the way to it, does not exist. */
function isMissingPath(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * Application-owned automatic vector codebase indexing and hybrid search service.
 * Shared across Relay, Custom Assistants, Project Orchestrators, SubAgents and
 * Scheduled Agents.
 */
export class CodebaseIndexService {
  private readonly stateRoot: string;
  private readonly customWorker: boolean;
  private readonly worker: CodebaseWorkerClient;
  private readonly fetchCooldownMs: number;
  private readonly inlineWaitMs: number;
  private readonly refreshWaitMs: number;
  /**
   * Tracked folders keyed by `repoKey`. Worktrees of one repository share one index, which
   * follows the folder asked about most recently.
   */
  private readonly tracked = new Map<string, string>();
  private readonly lastFetchAt = new Map<string, number>();
  private readonly activeJobs = new Map<string, ActiveIndexJob>();
  private readonly listeners = new Set<() => void>();
  private readonly shutdownAbort = new AbortController();
  private lastProgressNotify = 0;
  private refreshTimer: ReturnType<typeof setInterval> | undefined;
  private closed = false;

  constructor(
    stateRoot: string,
    modelRoot: string,
    private readonly git: Git,
    options: CodebaseServiceOptions = {},
  ) {
    this.stateRoot = stateRoot;
    this.customWorker = Boolean(options.worker);
    this.fetchCooldownMs = options.fetchCooldownMs ?? DEFAULT_FETCH_COOLDOWN_MS;
    this.inlineWaitMs = options.inlineWaitMs ?? DEFAULT_INLINE_WAIT_MS;
    this.refreshWaitMs = options.refreshWaitMs ?? DEFAULT_REFRESH_WAIT_MS;
    this.worker =
      options.worker ??
      createSidecarClient(stateRoot, modelRoot, options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS);
    const interval = options.refreshIntervalMs ?? DEFAULT_REFRESH_INTERVAL_MS;
    if (interval > 0) {
      this.refreshTimer = setInterval(() => {
        if (this.closed) return;
        for (const [repoKey, repoPath] of this.tracked) void this.refreshTracked(repoKey, repoPath);
      }, interval);
      this.refreshTimer.unref();
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(force = true): void {
    if (this.listeners.size === 0) return;
    const now = Date.now();
    if (!force && now - this.lastProgressNotify < 250) return;
    this.lastProgressNotify = now;
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        /* Isolate subscriber errors from indexing work. */
      }
    }
  }

  private requireCodebaseGit(): CodebaseGitOps {
    if (!this.git.codebase) {
      throw new Error("Git codebase indexing operations are unavailable");
    }
    return this.git.codebase;
  }

  private track(repoKey: string, path: string): void {
    if (this.tracked.has(repoKey) || this.tracked.size < CODEBASE_LIMITS.maxRepositories) {
      this.tracked.set(repoKey, path);
    }
  }

  /**
   * Refreshes one tracked folder, and stops tracking it once it is definitely gone, is no longer
   * a Git repository or now belongs to another one. A deleted repository would otherwise be
   * retried on every refresh for the life of the process (#685). Any other failure, such as a
   * Git process that could not start, keeps the folder for the next refresh.
   */
  private async refreshTracked(repoKey: string, path: string): Promise<void> {
    const forget = () => {
      if (this.closed || this.tracked.get(repoKey) !== path) return;
      this.tracked.delete(repoKey);
      this.lastFetchAt.delete(repoKey);
    };
    let canonical: string;
    try {
      canonical = await realpath(path);
    } catch (error) {
      if (isMissingPath(error)) forget();
      return;
    }
    let info: { topLevel: string; commonDir: string };
    try {
      info = await this.git.repoInfo(canonical);
    } catch {
      // Git says why only in words; a tracked folder is a top level, so no .git entry settles it.
      if (await stat(join(canonical, ".git")).then(() => false, isMissingPath)) forget();
      return;
    }
    if (repoKeyOf(info.commonDir) !== repoKey) {
      forget();
      return;
    }
    if (!this.closed) await this.ensureIndexed(info.topLevel).catch(() => {});
  }

  private async resolveRepository(cwd: string): Promise<{
    repoKey: string;
    topLevel: string;
    commonDir: string;
  }> {
    // The contract accepts both POSIX and Windows forms; only this host's own is absolute here.
    if (!isAbsolute(cwd)) throw new Error("Target repository directory must be absolute");
    const canonical = await realpath(cwd).catch(() => {
      throw new Error("Target repository directory does not exist");
    });
    const info = await this.git.repoInfo(canonical).catch(() => {
      throw new Error("Target directory is not inside a Git repository");
    });
    return {
      repoKey: repoKeyOf(info.commonDir),
      topLevel: info.topLevel,
      commonDir: info.commonDir,
    };
  }

  /** Resolves a stored repository key to the folder it follows, or the primary worktree once that is gone. */
  private storedDirectory(repo: StoredRepository): string {
    return existsSync(repo.topLevel)
      ? repo.topLevel
      : primaryTopLevel(repo.commonDir, repo.topLevel);
  }

  /**
   * Reads the folder that search covers and workers start from. Null when it cannot be read
   * (not a repository, no commits, or Git is unavailable): callers report nothing, not an error.
   */
  async folder(cwd: string, signal?: AbortSignal): Promise<CodebaseFolderReport | null> {
    if (this.closed || !this.git.codebase) return null;
    try {
      const resolved = await this.resolveRepository(cwd);
      return folderReport(await this.git.codebase.folderState(resolved.topLevel, signal));
    } catch (error) {
      if (signal?.aborted) throw error;
      return null;
    }
  }

  /** Registers a folder for background automatic indexing of its checked-out commit. */
  trackRepository(cwd: string): void {
    if (this.closed || !this.git.codebase) return;
    void this.resolveRepository(cwd)
      .then(({ repoKey, topLevel }) => {
        if (this.closed) return;
        this.track(repoKey, topLevel);
        return this.ensureIndexed(topLevel);
      })
      .catch(() => {
        /* Non-Git directories or transient offline states never disrupt callers. */
      });
  }

  /** Triggers or joins single-flight incremental indexing of the folder's checked-out commit. */
  async ensureIndexed(
    cwd: string,
    options: { forceFetch?: boolean } = {},
  ): Promise<StoredRepository> {
    if (this.closed) throw new Error("Codebase search service is closing");
    const resolved = await this.resolveRepository(cwd);
    this.track(resolved.repoKey, resolved.topLevel);
    const existingJob = this.activeJobs.get(resolved.repoKey);
    if (existingJob) return existingJob.promise;

    const abort = new AbortController();
    const progress: CodebaseIndexProgress = {
      filesIndexed: 0,
      filesTotal: 0,
      chunksIndexed: 0,
    };
    const signal = AbortSignal.any([this.shutdownAbort.signal, abort.signal]);
    const job: ActiveIndexJob = {
      abort,
      progress,
      promise: Promise.reject(new Error("uninitialized")),
    };
    job.promise.catch(() => {});
    const promise = this.runIndexJob(resolved, job, options.forceFetch === true, signal).finally(
      () => {
        if (this.activeJobs.get(resolved.repoKey) === job) {
          this.activeJobs.delete(resolved.repoKey);
        }
        this.notify(true);
      },
    );
    job.promise = promise;
    this.activeJobs.set(resolved.repoKey, job);
    this.notify(true);
    return promise;
  }

  private async runIndexJob(
    resolved: { repoKey: string; topLevel: string; commonDir: string },
    job: ActiveIndexJob,
    forceFetch: boolean,
    signal: AbortSignal,
  ): Promise<StoredRepository> {
    const startedAt = Date.now();
    const codebaseGit = this.requireCodebaseGit();
    const lastFetch = this.lastFetchAt.get(resolved.repoKey) ?? 0;
    const shouldFetch = forceFetch || Date.now() - lastFetch >= this.fetchCooldownMs;

    const existing = await this.worker.call<StoredRepository | null>(
      "status",
      [resolved.repoKey],
      signal,
    );
    // The fetch only refreshes the remote-tracking ref the folder is compared with. The index
    // itself follows the folder's own HEAD: the files workers start from and merge back into.
    const remote = await codebaseGit.syncMainBranch(resolved.topLevel, {
      fetch: shouldFetch,
      signal,
    });
    const folder = await codebaseGit.folderState(resolved.topLevel, signal);
    const snapshot: CodebaseMainSnapshot = {
      ...remote,
      branch: folder.branch,
      ref: "HEAD",
      commit: folder.commit,
    };
    job.snapshot = snapshot;
    const storedTopLevel = snapshot.topLevel;
    if (shouldFetch && snapshot.hasOrigin) {
      this.lastFetchAt.set(resolved.repoKey, Date.now());
    }
    const now = new Date().toISOString();
    const effectiveFetchStatus: CodebaseFetchStatus =
      snapshot.fetchStatus === "skipped" ? "cached" : snapshot.fetchStatus;

    if (
      existing &&
      existing.status === "ready" &&
      existing.commitSha === snapshot.commit &&
      isCompatibleIndex(existing)
    ) {
      const refreshed = await this.worker.call<StoredRepository | null>(
        "markSync",
        [
          {
            repoKey: resolved.repoKey,
            commonDir: snapshot.commonDir,
            topLevel: storedTopLevel,
            branch: snapshot.branch,
            ref: snapshot.ref,
            lastSyncAt: now,
            fetchStatus: effectiveFetchStatus,
            fetchWarning: snapshot.fetchWarning ?? null,
          },
        ],
        signal,
      );
      return refreshed ?? existing;
    }

    await this.worker.call(
      "upsertRepository",
      [
        {
          repoKey: resolved.repoKey,
          commonDir: snapshot.commonDir,
          topLevel: storedTopLevel,
          branch: snapshot.branch,
          ref: snapshot.ref,
          lastSyncAt: now,
          fetchStatus: effectiveFetchStatus,
          fetchWarning: snapshot.fetchWarning ?? null,
          status: "indexing",
          lastError: null,
        },
      ],
      signal,
    );

    // Batches commit one by one, so a refresh that fails after a write leaves files from two
    // commits. A rejected write call does not say whether it committed (the reply can be lost
    // after the transaction), so the error handler compares the stored files with this record.
    let writeAttempted = false;
    let indexedBefore: ReadonlyMap<string, string> | undefined;
    try {
      const entries = await codebaseGit.listTreeFiles(snapshot.topLevel, snapshot.commit, signal);
      const eligible = entries
        .filter((entry) => isIndexableCodeFile(entry.path, entry.size))
        .slice(0, CODEBASE_LIMITS.maxFilesPerRepo);
      const indexedEntries = await this.worker.call<Array<[string, string]>>(
        "indexedFiles",
        [resolved.repoKey],
        signal,
      );
      const indexedMap = new Map(indexedEntries);
      indexedBefore = indexedMap;
      const keepPaths = new Set(eligible.map((entry) => entry.path));
      const deletedPaths = [...indexedMap.keys()].filter((path) => !keepPaths.has(path));
      const toIndex = eligible.filter((entry) => indexedMap.get(entry.path) !== entry.oid);
      const deletePaths = (paths: readonly string[]) => {
        if (paths.length > 0) writeAttempted = true;
        return this.worker.call<number>(
          "deletePaths",
          [{ repoKey: resolved.repoKey, paths } satisfies CodebaseDeletePathsInput],
          signal,
        );
      };

      // Remove deleted files before batching so their chunks never consume the chunk budget.
      let totalChunks = await deletePaths(deletedPaths);
      job.progress = {
        filesIndexed: eligible.length - toIndex.length,
        filesTotal: eligible.length,
        chunksIndexed: totalChunks,
      };

      for (let offset = 0; offset < toIndex.length; offset += FILE_BATCH_SIZE) {
        signal.throwIfAborted();
        const slice = toIndex.slice(offset, offset + FILE_BATCH_SIZE);
        const blobs = await codebaseGit.readBlobs(
          snapshot.topLevel,
          slice.map((entry) => entry.oid),
          { maxBytes: CODEBASE_LIMITS.maxFileBytes, signal },
        );
        const files: CodebaseIndexFileInput[] = [];
        const unreadable: string[] = [];
        for (const entry of slice) {
          const content = blobs.get(entry.oid);
          if (content === undefined) {
            // Became binary, non-UTF-8 or unreadable: drop chunks from its previous text version.
            if (indexedMap.has(entry.path)) unreadable.push(entry.path);
            continue;
          }
          files.push({
            path: entry.path,
            oid: entry.oid,
            language: detectCodeLanguage(entry.path),
            content,
          });
        }
        if (unreadable.length > 0) {
          totalChunks = await deletePaths(unreadable);
          deletedPaths.push(...unreadable);
        }
        if (files.length > 0) writeAttempted = true;
        const batchResult = await this.worker.call<CodebaseIndexBatchResult>(
          "indexBatch",
          [
            {
              repoKey: resolved.repoKey,
              files,
              maxTotalChunks: CODEBASE_LIMITS.maxChunksPerRepo,
            } satisfies CodebaseIndexBatchInput,
          ],
          signal,
        );
        totalChunks = batchResult.totalChunks;
        job.progress = {
          filesIndexed: Math.min(eligible.length, job.progress.filesIndexed + slice.length),
          filesTotal: eligible.length,
          chunksIndexed: totalChunks,
        };
        this.notify(false);
        if (batchResult.truncated) {
          // The chunk cap was reached: drop outdated chunks of modified files that were not
          // re-indexed so search never serves content from an older commit.
          const unprocessed = [
            ...files.slice(batchResult.filesProcessed).map((file) => file.path),
            ...toIndex.slice(offset + FILE_BATCH_SIZE).map((entry) => entry.path),
          ].filter((path) => indexedMap.has(path));
          if (unprocessed.length > 0) {
            totalChunks = await deletePaths(unprocessed);
            deletedPaths.push(...unprocessed);
          }
          break;
        }
      }

      const finalized = await this.worker.call<StoredRepository>(
        "finalizeCommit",
        [
          {
            repoKey: resolved.repoKey,
            commonDir: snapshot.commonDir,
            topLevel: storedTopLevel,
            branch: snapshot.branch,
            ref: snapshot.ref,
            commitSha: snapshot.commit,
            indexedAt: new Date().toISOString(),
            lastSyncAt: now,
            durationMs: Math.max(0, Date.now() - startedAt),
            fetchStatus: effectiveFetchStatus,
            fetchWarning: snapshot.fetchWarning ?? null,
            deletedPaths,
          } satisfies CodebaseFinalizeInput,
        ],
        signal,
      );
      return finalized;
    } catch (error) {
      if (!signal.aborted) {
        const message = diagnosticText(
          error instanceof Error ? error.message : "Codebase indexing failed",
        ).slice(0, 240);
        const wroteChunks =
          writeAttempted && !(await this.indexedFilesMatch(resolved.repoKey, indexedBefore));
        await this.worker
          .call("upsertRepository", [
            {
              repoKey: resolved.repoKey,
              commonDir: snapshot.commonDir,
              topLevel: storedTopLevel,
              branch: snapshot.branch,
              ref: snapshot.ref,
              lastSyncAt: now,
              lastDurationMs: Math.max(0, Date.now() - startedAt),
              fetchStatus: effectiveFetchStatus,
              fetchWarning: snapshot.fetchWarning ?? null,
              // A refresh that failed after a write leaves files from two commits. Record that
              // the index matches no commit, so no search trusts it until a rebuild finishes. A
              // failure that wrote nothing (the model could not embed the first batch) keeps the
              // complete previous snapshot searchable.
              invalidateCommit: wroteChunks,
              // Only keep `ready` when a compatible, completed index survives untouched; an
              // incompatible upgrade wipe leaves zero chunks and no commit, which must not look
              // searchable.
              status:
                !wroteChunks &&
                existing?.status === "ready" &&
                isCompatibleIndex(existing) &&
                existing.commitSha !== null
                  ? "ready"
                  : "error",
              lastError: message,
            },
          ])
          .catch(() => {});
      }
      throw error;
    }
  }

  /**
   * Whether the stored files are exactly those recorded before a refresh, so the refresh wrote
   * nothing. Every write a refresh makes changes a file's blob or removes the file. An index
   * that cannot be read counts as changed.
   */
  private async indexedFilesMatch(
    repoKey: string,
    before: ReadonlyMap<string, string> | undefined,
  ): Promise<boolean> {
    if (!before) return false;
    try {
      const now = await this.worker.call<Array<[string, string]>>("indexedFiles", [repoKey]);
      return now.length === before.size && now.every(([path, oid]) => before.get(path) === oid);
    } catch {
      return false;
    }
  }

  /** Hybrid ONNX vector + lexical search over the committed files of the folder at `cwd`. */
  async search(
    cwd: string,
    args: BoundCodebaseSearchArgs,
    signal?: AbortSignal,
  ): Promise<CodebaseSearchResult> {
    if (this.closed) throw new Error("Codebase search service is closing");
    const resolved = await this.resolveRepository(cwd);
    const existing = await this.worker.call<StoredRepository | null>(
      "status",
      [resolved.repoKey],
      signal,
    );
    const hasUsableIndex =
      existing !== null &&
      isCompatibleIndex(existing) &&
      existing.commitSha !== null &&
      (existing.status === "ready" || existing.chunkCount > 0);
    const lastFetch = this.lastFetchAt.get(resolved.repoKey) ?? 0;
    const before = await this.requireCodebaseGit().folderState(resolved.topLevel, signal);
    const needsSync =
      !hasUsableIndex ||
      // A row a refresh left unfinished (its failure could not be recorded) is never trusted as is.
      existing.status !== "ready" ||
      existing.commitSha !== before.commit ||
      this.activeJobs.has(resolved.repoKey) ||
      Date.now() - lastFetch >= this.fetchCooldownMs;

    let fresh = hasUsableIndex && !needsSync;
    let indexingInProgress = false;

    if (needsSync) {
      const indexPromise = this.ensureIndexed(resolved.topLevel);
      // Prevent unhandled rejection when search stops waiting inline and lets indexing finish.
      void indexPromise.catch(() => {});
      const waitBudget = hasUsableIndex ? this.refreshWaitMs : this.inlineWaitMs;
      try {
        const waited = await waitWithTimeout(indexPromise, waitBudget, signal);
        if (waited.settled) {
          fresh = true;
        } else {
          indexingInProgress = true;
        }
      } catch (error) {
        if (signal?.aborted || !hasUsableIndex) throw error;
        fresh = false;
      }
    }

    const current = await this.worker.call<StoredRepository | null>(
      "status",
      [resolved.repoKey],
      signal,
    );
    const active = this.activeJobs.get(resolved.repoKey);
    // Read again after a sync: its fetch can change how far behind the folder is.
    const folder = folderReport(
      needsSync ? await this.requireCodebaseGit().folderState(resolved.topLevel, signal) : before,
    );

    if (
      !current ||
      !isCompatibleIndex(current) ||
      current.commitSha === null ||
      (current.chunkCount === 0 && current.status !== "ready")
    ) {
      return {
        status: "indexing",
        repository: resolved.topLevel,
        branch: active?.snapshot?.branch ?? current?.branch ?? folder.branch,
        ref: active?.snapshot?.ref ?? current?.ref ?? "HEAD",
        commit: active?.snapshot?.commit ?? current?.commitSha ?? "",
        indexedAt: current?.indexedAt ?? null,
        fresh: false,
        fetchStatus: current?.fetchStatus ?? "skipped",
        ...(current?.fetchWarning ? { fetchWarning: current.fetchWarning } : {}),
        model: CODEBASE_MODEL_LABEL,
        totalFiles: current?.fileCount ?? 0,
        totalChunks: current?.chunkCount ?? 0,
        truncated: false,
        ...(active ? { progress: { ...active.progress } } : {}),
        message:
          "Initial indexing of the project folder is in progress. Retry code60_search_codebase shortly.",
        folder,
        hits: [],
      };
    }

    const output = await this.worker.call<CodebaseWorkerSearchOutput>(
      "search",
      [
        {
          repoKey: resolved.repoKey,
          query: args.query,
          limit: args.limit,
          ...(args.pathPrefix ? { pathPrefix: args.pathPrefix } : {}),
          ...(args.language ? { language: args.language } : {}),
        } satisfies CodebaseWorkerSearchInput,
      ],
      signal,
    );

    // An index still catching up to the folder (another commit, or another worktree of the same
    // repository) is never reported as fresh, and says which commit the hits come from.
    const stale = output.repository.commitSha !== folder.commit;
    return {
      status: indexingInProgress ? "indexing" : "ready",
      repository: output.repository.topLevel,
      branch: output.repository.branch,
      ref: output.repository.ref,
      commit: output.repository.commitSha ?? "",
      indexedAt: output.repository.indexedAt,
      fresh: fresh && !stale,
      ...(stale
        ? {
            message: `These hits come from commit ${(output.repository.commitSha ?? "").slice(0, 12)}, not the folder's current commit ${folder.commit.slice(0, 12)}. The index is catching up; retry shortly.`,
          }
        : {}),
      folder,
      fetchStatus: output.repository.fetchStatus,
      ...(output.repository.fetchWarning ? { fetchWarning: output.repository.fetchWarning } : {}),
      model: CODEBASE_MODEL_LABEL,
      totalFiles: output.repository.fileCount,
      totalChunks: output.repository.chunkCount,
      truncated: output.repository.chunkCount >= CODEBASE_LIMITS.maxChunksPerRepo,
      ...(indexingInProgress && active ? { progress: { ...active.progress } } : {}),
      hits: output.hits,
    };
  }

  /**
   * Files an index that is already built ranks for a query, best first, as paths relative to
   * `cwd`. Search reads only what exists: this never fetches, starts or waits on indexing.
   * Null when `cwd` has no usable index; worker failures reject.
   */
  async indexedPaths(cwd: string, query: string, signal?: AbortSignal): Promise<string[] | null> {
    const trimmed = query.trim();
    if (this.closed || !trimmed || trimmed.length > CODEBASE_SEARCH_LIMITS.query) return null;
    if (!this.customWorker && !existsSync(join(this.stateRoot, "index.sqlite"))) return null;
    let root: string;
    let resolved: Awaited<ReturnType<CodebaseIndexService["resolveRepository"]>>;
    try {
      root = await realpath(cwd);
      resolved = await this.resolveRepository(root);
    } catch {
      return null;
    }
    const prefix = relative(await realpath(resolved.topLevel), root)
      .split(sep)
      .join("/");
    if (prefix === ".." || prefix.startsWith("../") || isAbsolute(prefix)) return null;
    const stored = await this.worker.call<StoredRepository | null>(
      "status",
      [resolved.repoKey],
      signal,
    );
    if (
      !stored ||
      !isCompatibleIndex(stored) ||
      stored.commitSha === null ||
      (stored.status !== "ready" && stored.chunkCount === 0)
    )
      return null;
    const output = await this.worker.call<CodebaseWorkerSearchOutput>(
      "search",
      [
        {
          repoKey: resolved.repoKey,
          query: trimmed,
          limit: CODEBASE_SEARCH_LIMITS.limitMax,
          ...(prefix ? { pathPrefix: prefix } : {}),
        } satisfies CodebaseWorkerSearchInput,
      ],
      signal,
    );
    const paths: string[] = [];
    for (const hit of output.hits) {
      const path = prefix ? hit.path.slice(prefix.length + 1) : hit.path;
      if (path && !paths.includes(path)) paths.push(path);
    }
    return paths;
  }

  /** Returns the current codebase index status without triggering a remote fetch. */
  async status(cwd: string, signal?: AbortSignal): Promise<CodebaseIndexStatus> {
    if (this.closed) throw new Error("Codebase search service is closing");
    const resolved = await this.resolveRepository(cwd);
    const active = this.activeJobs.get(resolved.repoKey);
    const stored = await this.worker.call<StoredRepository | null>(
      "status",
      [resolved.repoKey],
      signal,
    );
    const folder = await this.folder(resolved.topLevel, signal);
    if (!stored) {
      return {
        ...(folder ? { folder } : {}),
        status: active ? "indexing" : "unindexed",
        repository: resolved.topLevel,
        branch: active?.snapshot?.branch ?? null,
        ref: active?.snapshot?.ref ?? null,
        commit: active?.snapshot?.commit ?? null,
        indexedAt: null,
        lastSyncAt: null,
        fetchStatus: null,
        fileCount: 0,
        chunkCount: 0,
        model: CODEBASE_MODEL_LABEL,
        ...(active ? { progress: { ...active.progress } } : {}),
      };
    }
    const compatible = isCompatibleIndex(stored);
    return {
      ...(folder ? { folder } : {}),
      status: active ? "indexing" : compatible ? stored.status : "unindexed",
      repository: stored.topLevel,
      branch: stored.branch,
      ref: stored.ref,
      commit: stored.commitSha,
      indexedAt: stored.indexedAt,
      lastSyncAt: stored.lastSyncAt,
      fetchStatus: stored.fetchStatus,
      ...(stored.fetchWarning ? { fetchWarning: stored.fetchWarning } : {}),
      fileCount: compatible ? stored.fileCount : 0,
      chunkCount: compatible ? stored.chunkCount : 0,
      model: CODEBASE_MODEL_LABEL,
      ...(active ? { progress: { ...active.progress } } : {}),
      ...(stored.lastError ? { error: stored.lastError } : {}),
    };
  }

  private async storeFileBytes(): Promise<number> {
    let total = 0;
    for (const file of ["index.sqlite", "index.sqlite-wal"]) {
      const info = await stat(join(this.stateRoot, file)).catch(() => null);
      if (info) total += info.size;
    }
    return total;
  }

  /** Returns an overview of all indexed repositories and active indexing jobs for the UI. */
  async overview(signal?: AbortSignal): Promise<CodebaseIndexOverview> {
    if (this.closed) throw new Error("Codebase search service is closing");
    const storeBytes = await this.storeFileBytes();
    const dbExists = existsSync(join(this.stateRoot, "index.sqlite"));
    const stored =
      !this.customWorker && !dbExists && this.activeJobs.size === 0
        ? []
        : await this.worker.call<StoredRepositorySummary[]>("listRepositories", [], signal);
    const byKey = new Map<string, CodebaseIndexedRepository>();
    for (const repo of stored) {
      const active = this.activeJobs.get(repo.repoKey);
      byKey.set(repo.repoKey, {
        repoKey: repo.repoKey,
        name: basename(repo.topLevel) || repo.topLevel,
        topLevel: repo.topLevel,
        commonDir: repo.commonDir,
        branch: repo.branch,
        ref: repo.ref,
        commit: repo.commitSha,
        status: active ? "indexing" : repo.status,
        modelId: repo.modelId,
        chunkerId: repo.chunkerId,
        fileCount: repo.fileCount,
        chunkCount: repo.chunkCount,
        sizeBytes: repo.sizeBytes,
        indexedAt: repo.indexedAt,
        lastSyncAt: repo.lastSyncAt,
        lastDurationMs: repo.lastDurationMs,
        fetchStatus: repo.fetchStatus,
        fetchWarning: repo.fetchWarning,
        lastError: repo.lastError,
        ...(active ? { progress: { ...active.progress } } : {}),
        languages: repo.languages,
      });
    }
    for (const [repoKey, job] of this.activeJobs.entries()) {
      if (byKey.has(repoKey)) continue;
      const snap = job.snapshot;
      const topLevel = snap?.topLevel ?? repoKey;
      byKey.set(repoKey, {
        repoKey,
        name: basename(topLevel) || topLevel,
        topLevel,
        commonDir: snap?.commonDir ?? "",
        branch: snap?.branch ?? "main",
        ref: snap?.ref ?? "HEAD",
        commit: snap?.commit ?? null,
        status: "indexing",
        modelId: CODEBASE_MODEL_IDENTITY,
        chunkerId: CODEBASE_CHUNKER_IDENTITY,
        fileCount: job.progress.filesIndexed,
        chunkCount: job.progress.chunksIndexed,
        sizeBytes: 0,
        indexedAt: null,
        lastSyncAt: new Date().toISOString(),
        lastDurationMs: null,
        fetchStatus: snap?.fetchStatus === "skipped" ? "cached" : (snap?.fetchStatus ?? "skipped"),
        fetchWarning: snap?.fetchWarning ?? null,
        lastError: null,
        progress: { ...job.progress },
        languages: [],
      });
    }
    return {
      generatedAt: new Date().toISOString(),
      model: CODEBASE_MODEL_LABEL,
      storeBytes,
      maxRepositories: CODEBASE_LIMITS.maxRepositories,
      maxChunksPerRepository: CODEBASE_LIMITS.maxChunksPerRepo,
      repositories: [...byKey.values()],
    };
  }

  private async resolveStoredByKey(
    repoKey: string,
    signal?: AbortSignal,
  ): Promise<StoredRepository> {
    const repo = await this.worker.call<StoredRepository | null>("status", [repoKey], signal);
    if (!repo) throw new Error("Repository index not found");
    return repo;
  }

  /** Forces an immediate origin fetch and incremental re-index of a stored repository's folder. */
  async reindexByKey(repoKey: string, signal?: AbortSignal): Promise<{ started: boolean }> {
    if (this.closed) throw new Error("Codebase search service is closing");
    const stored = await this.resolveStoredByKey(repoKey, signal);
    if (this.activeJobs.has(repoKey)) return { started: false };
    void this.ensureIndexed(this.storedDirectory(stored), { forceFetch: true }).catch(() => {});
    return { started: true };
  }

  /** Validates a Git repository directory and starts indexing its checked-out commit. */
  async indexDirectory(cwd: string): Promise<{ repoKey: string }> {
    if (this.closed) throw new Error("Codebase search service is closing");
    const resolved = await this.resolveRepository(cwd);
    void this.ensureIndexed(resolved.topLevel, { forceFetch: true }).catch(() => {});
    return { repoKey: resolved.repoKey };
  }

  /** Cancels any active indexing job for `repoKey` and removes its derived SQLite index rows. */
  async removeByKey(repoKey: string): Promise<boolean> {
    if (this.closed) throw new Error("Codebase search service is closing");
    const active = this.activeJobs.get(repoKey);
    if (active) {
      active.abort.abort();
      await active.promise.catch(() => {});
    }
    this.tracked.delete(repoKey);
    this.lastFetchAt.delete(repoKey);
    const removed = await this.worker.call<boolean>("deleteRepository", [repoKey]);
    this.notify(true);
    return removed;
  }

  /** Runs a hybrid vector + FTS5 search against a stored repository identified by `repoKey`. */
  async searchByKey(
    repoKey: string,
    args: BoundCodebaseSearchArgs,
    signal?: AbortSignal,
  ): Promise<CodebaseSearchResult> {
    if (this.closed) throw new Error("Codebase search service is closing");
    const stored = await this.resolveStoredByKey(repoKey, signal);
    return this.search(this.storedDirectory(stored), args, signal);
  }

  /** Handles a built-in codebase MCP tool call for either Relay (explicit cwd) or bound sessions. */
  async callTool(
    role: "relay" | "bound",
    name: string,
    args: unknown,
    boundRepository?: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (name === "code60_search_codebase") {
      if (role === "relay") {
        const parsed = parseCodebaseSearchArgs("relay", args);
        const { cwd, ...searchArgs } = parsed;
        return this.search(cwd, searchArgs, signal);
      }
      if (!boundRepository) throw new Error("No repository is bound for codebase search");
      return this.search(boundRepository, parseCodebaseSearchArgs("bound", args), signal);
    }
    if (name === "code60_codebase_index_status") {
      if (role === "relay") {
        const parsed = parseCodebaseStatusArgs("relay", args);
        return this.status(parsed.cwd, signal);
      }
      if (!boundRepository) throw new Error("No repository is bound for codebase search");
      parseCodebaseStatusArgs("bound", args);
      return this.status(boundRepository, signal);
    }
    throw new Error("Unknown codebase search tool");
  }

  /**
   * Creates a `SessionResourceFactory` exposing the read-only `code60-code` MCP server bound
   * strictly to `repositoryPath` via the gateway's existing capability broker.
   */
  sessionResources(
    repositoryPath: string,
    expose: McpRuntimePorts["expose"] | undefined,
    codeMode?: CodeModeService,
  ): SessionResourceFactory | undefined {
    if (!expose) return undefined;
    const tools = codebaseSearchToolsForRole("bound").map((tool) => ({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    }));
    return async (context) => {
      this.trackRepository(repositoryPath);
      const owner = randomUUID();
      const exposed = await (codeMode?.exposeFor(context, expose) ?? expose)({
        id: CODEBASE_SEARCH_SERVER_NAME,
        owner,
        tools,
        call: async (name, args, signal) => {
          try {
            const result = await this.callTool("bound", name, args, repositoryPath, signal);
            return {
              content: [{ type: "text", text: JSON.stringify(result) }],
              isError: false,
            };
          } catch (error) {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    error:
                      error instanceof Error
                        ? diagnosticText(error.message)
                        : "Codebase search request failed",
                  }),
                },
              ],
              isError: true,
            };
          }
        },
      });
      return {
        servers: [exposed.descriptor],
        beginTurn() {},
        endTurn() {},
        close: () => exposed.revoke(),
      };
    };
  }

  /**
   * What a worker session receives. Where Code Mode applies, the search tools are offered to scripts
   * through the runtime's shared script server; otherwise this is `sessionResources`.
   * Scheduled sessions keep calling `sessionResources` and never get Code Mode.
   */
  workerResources(
    repositoryPath: string,
    runtime: Pick<McpRuntime, "expose" | "codeMode">,
  ): SessionResourceFactory | undefined {
    const { expose, codeMode } = runtime;
    return codeMode.wrap(this.sessionResources(repositoryPath, expose, codeMode), expose);
  }

  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.refreshTimer);
    this.refreshTimer = undefined;
    this.shutdownAbort.abort();
    for (const job of this.activeJobs.values()) job.abort.abort();
    await Promise.allSettled([...this.activeJobs.values()].map((job) => job.promise));
    this.activeJobs.clear();
    this.tracked.clear();
    await this.worker.close();
  }
}
