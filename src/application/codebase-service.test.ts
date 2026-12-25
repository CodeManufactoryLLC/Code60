import { type ChildProcess, execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { deserialize, serialize } from "node:v8";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultDeps } from "../core/index.js";
import type { RagEmbedder } from "../search/index.js";
import {
  CodebaseIndexService,
  type CodebaseWorkerClient,
  createSidecarClient,
} from "./codebase-service.js";
import { CODEBASE_VECTOR_DIMENSIONS, CodebaseStore } from "./codebase-store.js";
import {
  type CodebaseDeletePathsInput,
  type CodebaseFinalizeInput,
  type CodebaseIndexBatchInput,
  type CodebaseWorkerSearchInput,
  indexCodebaseBatch,
  searchCodebaseStore,
} from "./codebase-worker.js";

const execFileAsync = promisify(execFile);
/** A test that runs about forty real Git commands, on a loaded machine. */
const GIT_HEAVY_TEST_BUDGET_MS = 20_000;
const dirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
  return stdout;
}

function createFakeEmbedder(): { embedder: RagEmbedder; embedCalls: () => number } {
  let calls = 0;
  const vectorFor = (text: string): Float32Array => {
    const v = new Float32Array(CODEBASE_VECTOR_DIMENSIONS);
    for (const word of text.toLowerCase().match(/[a-z0-9_]+/g) ?? ["empty"]) {
      let hash = 2166136261;
      for (let i = 0; i < word.length; i++) {
        hash ^= word.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      const bucket = Math.abs(hash) % CODEBASE_VECTOR_DIMENSIONS;
      v[bucket] = (v[bucket] ?? 0) + 1;
    }
    const norm = Math.hypot(...v) || 1;
    for (let i = 0; i < v.length; i++) v[i] = (v[i] ?? 0) / norm;
    return v;
  };
  return {
    embedCalls: () => calls,
    embedder: {
      countTokens: (text) => 2 + (text.trim() ? text.trim().split(/\s+/).length : 0),
      embedDocuments: async (texts) => {
        calls += texts.length;
        return texts.map(vectorFor);
      },
      embedQuery: async (text) => vectorFor(text),
    },
  };
}

function createInProcessWorker(
  dbPath: string,
  embedder: RagEmbedder,
  hooks: { beforeCall?: (op: string) => void } = {},
): CodebaseWorkerClient & { store: CodebaseStore } {
  const store = new CodebaseStore(dbPath);
  return {
    store,
    async call<T>(op: string, args: unknown[]): Promise<T> {
      hooks.beforeCall?.(op);
      switch (op) {
        case "deletePaths": {
          const input = args[0] as CodebaseDeletePathsInput;
          return store.deletePaths(input.repoKey, input.paths) as T;
        }
        case "status":
          return store.getRepository(String(args[0])) as T;
        case "listRepositories":
          return store.listRepositories() as T;
        case "deleteRepository":
          return store.deleteRepository(String(args[0])) as T;
        case "indexedFiles":
          return [...store.indexedFiles(String(args[0])).entries()] as T;
        case "upsertRepository":
          store.upsertRepository(args[0] as Parameters<CodebaseStore["upsertRepository"]>[0]);
          return null as T;
        case "markSync":
          return store.markSync(args[0] as Parameters<CodebaseStore["markSync"]>[0]) as T;
        case "chunkCount":
          return store.chunkCount(String(args[0])) as T;
        case "indexBatch":
          return (await indexCodebaseBatch(
            store,
            args[0] as CodebaseIndexBatchInput,
            async () => embedder,
          )) as T;
        case "finalizeCommit":
          return store.finalizeCommit(args[0] as CodebaseFinalizeInput) as T;
        case "search":
          return (await searchCodebaseStore(
            store,
            args[0] as CodebaseWorkerSearchInput,
            async () => embedder,
          )) as T;
        default:
          throw new Error(`Unknown op ${op}`);
      }
    },
    async close() {
      store.close();
    },
  };
}

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("CodebaseIndexService", () => {
  it(
    "indexes the folder's checked-out commit, reports how far it is behind the remote, and embeds only changed files",
    async () => {
      const bare = await makeTempDir("code60-svc-bare-");
      const seed = await makeTempDir("code60-svc-seed-");
      const clone = await makeTempDir("code60-svc-clone-");
      const worktree = join(await makeTempDir("code60-svc-wt-"), "wt1");
      const state = await makeTempDir("code60-svc-state-");

      await git(["init", "--bare", "-b", "main"], bare);
      await git(["init", "-b", "main"], seed);
      await git(["remote", "add", "origin", bare], seed);
      await writeFile(
        join(seed, "alpha.ts"),
        "export function alphaScheduler() { return 'schedule_alpha'; }\n",
      );
      await writeFile(
        join(seed, "beta.ts"),
        "export function betaRouter() { return 'route_beta'; }\n",
      );
      await git(["add", "alpha.ts", "beta.ts"], seed);
      await git(["commit", "-m", "v1"], seed);
      await git(["push", "-u", "origin", "main"], seed);
      await git(["clone", bare, clone], tmpdir());
      await git(["worktree", "add", "-b", "code60/test-wt", worktree, "HEAD"], clone);

      const { embedder, embedCalls } = createFakeEmbedder();
      const service = new CodebaseIndexService(state, state, defaultDeps().git, {
        fetchCooldownMs: 0,
        refreshIntervalMs: 0,
        worker: createInProcessWorker(join(state, "index.sqlite"), embedder),
      });

      try {
        const first = await service.search(clone, { query: "alphaScheduler", limit: 5 });
        expect(first.status).toBe("ready");
        expect(first.branch).toBe("main");
        expect(first.ref).toBe("HEAD");
        expect(first.fetchStatus).toBe("fetched");
        expect(first.hits[0]?.path).toBe("alpha.ts");
        expect(first.folder).toMatchObject({
          branch: "main",
          upstream: "origin/main",
          behind: 0,
          ahead: 0,
          uncommittedFiles: 0,
        });
        expect(first.folder?.notice).toBeUndefined();
        expect(embedCalls()).toBe(2);

        // A linked worktree on the same commit shares the index without re-embedding.
        const fromWorktree = await service.search(worktree, { query: "betaRouter", limit: 5 });
        expect(fromWorktree.status).toBe("ready");
        expect(fromWorktree.hits[0]?.path).toBe("beta.ts");
        expect(embedCalls()).toBe(2);

        // origin/main gains gamma.ts. The folder does not have it, so search must not find it:
        // a worker started from this folder could not edit it either.
        await writeFile(
          join(seed, "gamma.ts"),
          "export function gammaVectorEngine() { return 'onnx_gamma'; }\n",
        );
        await git(["add", "gamma.ts"], seed);
        await git(["commit", "-m", "v2"], seed);
        await git(["push", "origin", "main"], seed);
        await writeFile(join(clone, "draft.ts"), "export const draftOnly = 'not committed';\n");

        const behind = await service.search(clone, { query: "gammaVectorEngine", limit: 5 });
        expect(behind.status).toBe("ready");
        expect(behind.fresh).toBe(true);
        expect(behind.totalFiles).toBe(2);
        expect(behind.hits.map((hit) => hit.path)).not.toContain("gamma.ts");
        expect(behind.hits.map((hit) => hit.path)).not.toContain("draft.ts");
        expect(behind.folder).toMatchObject({ upstream: "origin/main", behind: 1, ahead: 0 });
        expect(behind.folder?.uncommittedFiles).toBe(1);
        expect(behind.folder?.notice).toContain("1 commit behind origin/main");
        expect(behind.folder?.notice).toContain("1 uncommitted file in the folder is not searched");
        expect(embedCalls()).toBe(2);
        expect(await service.folder(clone)).toEqual(behind.folder);

        // Once the folder itself moves to the new commit, only gamma.ts is embedded.
        await git(["merge", "--ff-only", "origin/main"], clone);
        const second = await service.search(clone, { query: "gammaVectorEngine", limit: 5 });
        expect(second.status).toBe("ready");
        expect(second.totalFiles).toBe(3);
        expect(second.hits[0]?.path).toBe("gamma.ts");
        expect(second.folder).toMatchObject({ behind: 0, uncommittedFiles: 1 });
        expect(embedCalls()).toBe(3);

        const status = await service.status(clone);
        expect(status.status).toBe("ready");
        expect(status.fileCount).toBe(3);
        expect(status.chunkCount).toBe(3);
        expect(status.folder).toEqual(second.folder);

        let notifications = 0;
        const unsubscribe = service.subscribe(() => {
          notifications++;
        });
        try {
          const overview = await service.overview();
          expect(overview.repositories).toHaveLength(1);
          const repoEntry = overview.repositories[0];
          if (!repoEntry) throw new Error("Expected indexed repository in overview");
          expect(repoEntry.fileCount).toBe(3);
          expect(repoEntry.chunkCount).toBe(3);
          expect(repoEntry.sizeBytes).toBeGreaterThan(0);
          expect(repoEntry.lastDurationMs).toBeGreaterThanOrEqual(0);
          expect(repoEntry.languages).toEqual([{ language: "typescript", files: 3, chunks: 3 }]);

          const byKey = await service.searchByKey(repoEntry.repoKey, {
            query: "alphaScheduler",
            limit: 5,
          });
          expect(byKey.status).toBe("ready");
          expect(byKey.hits[0]?.path).toBe("alpha.ts");

          expect(await service.removeByKey(repoEntry.repoKey)).toBe(true);
          expect(notifications).toBeGreaterThan(0);
          expect((await service.overview()).repositories).toHaveLength(0);
        } finally {
          unsubscribe();
        }
      } finally {
        await service.close();
      }
      // About forty real Git commands: allow for a loaded machine.
    },
    GIT_HEAVY_TEST_BUDGET_MS,
  );

  it("stops refreshing a tracked repository once it is gone, and keeps it through a Git failure (#685)", async () => {
    const [kept, deleted, unrepo, flaky] = [
      await makeTempDir("code60-svc-kept-"),
      await makeTempDir("code60-svc-deleted-"),
      await makeTempDir("code60-svc-unrepo-"),
      await makeTempDir("code60-svc-flaky-"),
    ];
    const state = await makeTempDir("code60-svc-state-");
    for (const repo of [kept, deleted, unrepo, flaky]) {
      await git(["init", "-b", "main"], repo);
      await writeFile(join(repo, "alpha.ts"), "export function alpha() { return 1; }\n");
      await git(["add", "alpha.ts"], repo);
      await git(["commit", "-m", "v1"], repo);
    }
    const [keptTop, unrepoTop, flakyTop] = [
      await realpath(kept),
      await realpath(unrepo),
      await realpath(flaky),
    ];
    const real = defaultDeps().git;
    const answers: Array<[string, "fulfilled" | "rejected"]> = [];
    let failFlaky = false;
    const gitOps: typeof real = {
      ...real,
      repoInfo: async (cwd) => {
        try {
          if (failFlaky && cwd === flakyTop) {
            failFlaky = false;
            throw Object.assign(new Error("spawn git EMFILE"), { code: "EMFILE" });
          }
          const info = await real.repoInfo(cwd);
          answers.push([cwd, "fulfilled"]);
          return info;
        } catch (error) {
          answers.push([cwd, "rejected"]);
          throw error;
        }
      },
    };
    const refreshMs = 60_000;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { embedder } = createFakeEmbedder();
    const service = new CodebaseIndexService(state, state, gitOps, {
      fetchCooldownMs: 0,
      refreshIntervalMs: refreshMs,
      worker: createInProcessWorker(join(state, "index.sqlite"), embedder),
    });
    const tracked = () =>
      [...(service as unknown as { tracked: Map<string, string> }).tracked.values()].sort();
    const outcomes = (path: string) =>
      answers.filter(([cwd]) => cwd === path).map(([, outcome]) => outcome);
    try {
      for (const repo of [kept, deleted, unrepo, flaky]) await service.ensureIndexed(repo);
      expect(tracked()).toHaveLength(4);
      answers.length = 0;
      await rm(deleted, { recursive: true, force: true });
      await rm(join(unrepo, ".git"), { recursive: true, force: true });
      failFlaky = true;

      vi.advanceTimersByTime(refreshMs);
      await vi.waitFor(() => {
        expect(outcomes(unrepoTop)).toEqual(["rejected"]);
        expect(outcomes(flakyTop)).toEqual(["rejected"]);
        expect(outcomes(keptTop)).toContain("fulfilled");
        expect(tracked()).toEqual([keptTop, flakyTop].sort());
      });

      // The folder a Git failure left tracked is refreshed again; the gone ones are not.
      vi.advanceTimersByTime(refreshMs);
      await vi.waitFor(() => expect(outcomes(flakyTop)).toContain("fulfilled"));
      expect(outcomes(unrepoTop)).toEqual(["rejected"]);
      expect(tracked()).toEqual([keptTop, flakyTop].sort());
    } finally {
      await service.close();
      vi.useRealTimers();
    }
  });

  it("drops chunks of files that become binary and falls back to the primary worktree once the indexed folder is gone", async () => {
    const repo = await makeTempDir("code60-svc-primary-");
    const worktree = join(await makeTempDir("code60-svc-linked-"), "wt");
    const state = await makeTempDir("code60-svc-state-");
    await git(["init", "-b", "main"], repo);
    await writeFile(join(repo, "alpha.ts"), "export function alphaScheduler() { return 1; }\n");
    await writeFile(join(repo, "beta.ts"), "export function betaRouter() { return 2; }\n");
    await git(["add", "alpha.ts", "beta.ts"], repo);
    await git(["commit", "-m", "v1"], repo);
    await git(["worktree", "add", "-b", "code60/linked", worktree, "HEAD"], repo);

    const { embedder } = createFakeEmbedder();
    const service = new CodebaseIndexService(state, state, defaultDeps().git, {
      fetchCooldownMs: 0,
      refreshIntervalMs: 0,
      worker: createInProcessWorker(join(state, "index.sqlite"), embedder),
    });
    try {
      // The index follows the folder that was asked about, here a linked worktree.
      const first = await service.search(worktree, { query: "betaRouter", limit: 5 });
      expect(first.status).toBe("ready");
      expect(first.totalFiles).toBe(2);
      const overview = await service.overview();
      const entry = overview.repositories[0];
      if (!entry) throw new Error("Expected indexed repository");
      expect(entry.topLevel).toBe(await realpath(worktree));

      // beta.ts becomes binary in the primary worktree and the linked one is removed: the index
      // moves to the primary folder and the previous text chunks must disappear.
      await writeFile(join(repo, "beta.ts"), Buffer.from([0x62, 0x00, 0x65, 0x74, 0x61]));
      await git(["add", "beta.ts"], repo);
      await git(["commit", "-m", "binary"], repo);
      await git(["worktree", "remove", "--force", worktree], repo);

      const byKey = await service.searchByKey(entry.repoKey, { query: "betaRouter", limit: 5 });
      expect(byKey.status).toBe("ready");
      expect(byKey.totalFiles).toBe(1);
      expect(byKey.hits.map((hit) => hit.path)).not.toContain("beta.ts");
      expect(await service.reindexByKey(entry.repoKey)).toEqual({ started: true });
      expect(await service.removeByKey(entry.repoKey)).toBe(true);
    } finally {
      await service.close();
    }
  });

  it("drops stale chunks of modified files left unprocessed when the chunk cap truncates a batch", async () => {
    const repo = await makeTempDir("code60-svc-cap-");
    const state = await makeTempDir("code60-svc-state-");
    await git(["init", "-b", "main"], repo);
    await writeFile(join(repo, "alpha.ts"), "export function alphaScheduler() { return 1; }\n");
    await writeFile(join(repo, "beta.ts"), "export function betaRouter() { return 2; }\n");
    await writeFile(join(repo, "gamma.ts"), "export function gammaLegacyEngine() { return 3; }\n");
    await git(["add", "."], repo);
    await git(["commit", "-m", "v1"], repo);

    const { embedder } = createFakeEmbedder();
    const inner = createInProcessWorker(join(state, "index.sqlite"), embedder);
    // Cap the repository at its current size so the next batch truncates part-way.
    let maxTotalChunks: number | null = null;
    const truncatedBatches: boolean[] = [];
    const deleteCalls: string[][] = [];
    const worker: CodebaseWorkerClient = {
      async call<T>(op: string, args: unknown[]): Promise<T> {
        if (op === "indexBatch" && maxTotalChunks !== null) {
          const input = args[0] as CodebaseIndexBatchInput;
          const result = await inner.call<{ truncated: boolean }>(op, [
            { ...input, maxTotalChunks },
          ]);
          truncatedBatches.push(result.truncated);
          return result as T;
        }
        if (op === "deletePaths")
          deleteCalls.push([...(args[0] as CodebaseDeletePathsInput).paths]);
        return inner.call<T>(op, args);
      },
      close: () => inner.close(),
    };
    const service = new CodebaseIndexService(state, state, defaultDeps().git, {
      fetchCooldownMs: 0,
      refreshIntervalMs: 0,
      worker,
    });
    try {
      const first = await service.search(repo, { query: "gammaLegacyEngine", limit: 5 });
      expect(first.status).toBe("ready");
      expect(first.hits[0]?.path).toBe("gamma.ts");
      const repoKey = (await service.overview()).repositories[0]?.repoKey ?? "";
      expect(inner.store.chunkCount(repoKey)).toBe(3);

      // A new file sorts first, then beta.ts and gamma.ts change. With a cap of 3 chunks the
      // batch fits aaa.ts and beta.ts, so gamma.ts is left with chunks from the old commit.
      await writeFile(join(repo, "aaa.ts"), "export function aaaStartup() { return 0; }\n");
      await writeFile(join(repo, "beta.ts"), "export function betaRouterV2() { return 22; }\n");
      await writeFile(
        join(repo, "gamma.ts"),
        "export function gammaModernEngine() { return 33; }\n",
      );
      await git(["add", "."], repo);
      await git(["commit", "-m", "v2"], repo);
      maxTotalChunks = 3;

      await service.ensureIndexed(repo);

      expect(truncatedBatches).toEqual([true]);
      expect(deleteCalls).toContainEqual(["gamma.ts"]);
      const indexed = inner.store.indexedFiles(repoKey);
      expect([...indexed.keys()].sort()).toEqual(["aaa.ts", "alpha.ts", "beta.ts"]);
      expect(inner.store.chunkCount(repoKey)).toBe(3);

      const stale = await service.search(repo, { query: "gammaLegacyEngine", limit: 5 });
      expect(stale.hits.map((hit) => hit.path)).not.toContain("gamma.ts");
    } finally {
      await service.close();
    }
  });

  it("indexes a file named constructor alongside ordinary files over a serializing channel", async () => {
    const repo = await makeTempDir("code60-svc-ctor-");
    const state = await makeTempDir("code60-svc-state-");
    await git(["init", "-b", "main"], repo);
    await mkdir(join(repo, "lib"), { recursive: true });
    await writeFile(join(repo, "constructor"), "builds the release bundle\n");
    await writeFile(join(repo, "lib", "CONSTRUCTOR"), "assembles the library\n");
    await writeFile(join(repo, "alpha.ts"), "export function alphaScheduler() { return 1; }\n");
    await git(["add", "."], repo);
    await git(["commit", "-m", "v1"], repo);

    const { embedder } = createFakeEmbedder();
    const inner = createInProcessWorker(join(state, "index.sqlite"), embedder);
    // The real sidecar receives its arguments over an advanced-serialization channel.
    const worker: CodebaseWorkerClient = {
      call: <T>(op: string, args: unknown[]) => inner.call<T>(op, deserialize(serialize(args))),
      close: () => inner.close(),
    };
    const service = new CodebaseIndexService(state, state, defaultDeps().git, {
      fetchCooldownMs: 0,
      refreshIntervalMs: 0,
      worker,
    });
    try {
      await service.ensureIndexed(repo);
      expect((await service.status(repo)).status).toBe("ready");
      const repoKey = (await service.overview()).repositories[0]?.repoKey ?? "";
      expect([...inner.store.indexedFiles(repoKey).keys()].sort()).toEqual([
        "alpha.ts",
        "constructor",
        "lib/CONSTRUCTOR",
      ]);
    } finally {
      await service.close();
    }
  });

  it("lists indexed files for Search without fetching, indexing or leaving the project folder", async () => {
    const repo = await realpath(await makeTempDir("code60-svc-paths-"));
    const plain = await makeTempDir("code60-svc-plain-");
    const state = await makeTempDir("code60-svc-state-");
    await git(["init", "-b", "main"], repo);
    await mkdir(join(repo, "app", "jobs"), { recursive: true });
    await writeFile(join(repo, "app", "jobs", "retry.ts"), "export function retryBackoff() {}\n");
    await writeFile(join(repo, "retry.ts"), "export function retryBackoffRoot() {}\n");
    await git(["add", "."], repo);
    await git(["commit", "-m", "v1"], repo);

    const { embedder } = createFakeEmbedder();
    const ops: string[] = [];
    const service = new CodebaseIndexService(state, state, defaultDeps().git, {
      fetchCooldownMs: 0,
      refreshIntervalMs: 0,
      worker: createInProcessWorker(join(state, "index.sqlite"), embedder, {
        beforeCall: (op) => ops.push(op),
      }),
    });
    try {
      // No index yet: Search gets nothing and starts no indexing.
      expect(await service.indexedPaths(repo, "retryBackoff")).toBeNull();
      expect(ops).toEqual(["status"]);
      expect((await service.status(repo)).status).toBe("unindexed");
      expect(await service.indexedPaths(plain, "retryBackoff")).toBeNull();
      expect(await service.indexedPaths(repo, "   ")).toBeNull();

      await service.ensureIndexed(repo);
      ops.length = 0;
      expect(await service.indexedPaths(repo, "retryBackoff")).toEqual(
        expect.arrayContaining(["app/jobs/retry.ts", "retry.ts"]),
      );
      // A project inside the repository sees only its own files, relative to itself.
      expect(await service.indexedPaths(join(repo, "app"), "retryBackoff")).toEqual([
        "jobs/retry.ts",
      ]);
      expect(ops.every((op) => op === "status" || op === "search")).toBe(true);
    } finally {
      await service.close();
    }
  });

  it("never reports an incompatible or wiped index as ready or searchable", async () => {
    const repo = await makeTempDir("code60-svc-upgrade-");
    const state = await makeTempDir("code60-svc-state-");
    await git(["init", "-b", "main"], repo);
    await writeFile(join(repo, "alpha.ts"), "export function alphaScheduler() { return 1; }\n");
    await git(["add", "alpha.ts"], repo);
    await git(["commit", "-m", "v1"], repo);

    const { embedder } = createFakeEmbedder();
    let failIndexing = false;
    const worker = createInProcessWorker(join(state, "index.sqlite"), embedder, {
      beforeCall: (op) => {
        if (failIndexing && op === "indexBatch")
          throw new Error("Codebase index transient failure");
      },
    });
    const service = new CodebaseIndexService(state, state, defaultDeps().git, {
      fetchCooldownMs: 0,
      refreshIntervalMs: 0,
      worker,
    });
    try {
      expect((await service.search(repo, { query: "alphaScheduler", limit: 5 })).status).toBe(
        "ready",
      );
      const repoKey = (await service.overview()).repositories[0]?.repoKey ?? "";

      // Simulate an index written by an older embedding model.
      const sqlite = process.getBuiltinModule("node:sqlite");
      const raw = new sqlite.DatabaseSync(join(state, "index.sqlite"));
      raw.prepare("UPDATE repositories SET model_id = 'legacy-model'").run();
      raw.close();

      const legacy = await service.status(repo);
      expect(legacy.status).toBe("unindexed");
      expect(legacy.chunkCount).toBe(0);

      // A slow upgrade still reports `indexing` instead of throwing from the worker search.
      const slow = new CodebaseIndexService(state, state, defaultDeps().git, {
        fetchCooldownMs: 0,
        refreshIntervalMs: 0,
        inlineWaitMs: 0,
        worker: {
          call: <T>(op: string, args: unknown[], signal?: AbortSignal) =>
            op === "status"
              ? worker.call<T>(op, args)
              : new Promise<T>((_, reject) =>
                  signal?.addEventListener("abort", () => reject(new Error("cancelled"))),
                ),
          close: async () => {},
        },
      });
      try {
        const pending = await slow.search(repo, { query: "alphaScheduler", limit: 5 });
        expect(pending.status).toBe("indexing");
        expect(pending.hits).toEqual([]);
      } finally {
        await slow.close();
      }

      // The upgrade wipes chunks; a failed re-index must not mark the empty index ready.
      failIndexing = true;
      await expect(service.ensureIndexed(repo)).rejects.toThrow("transient failure");
      const failed = worker.store.getRepository(repoKey);
      expect(failed?.status).toBe("error");
      expect(failed?.commitSha).toBeNull();
      expect(failed?.chunkCount).toBe(0);
    } finally {
      await service.close();
    }
  });
});

/** Enough files for two index batches: the first batch holds 24. */
const MIXED_REFRESH_FILES = 25;

/**
 * Commit A holds `originalWord` in every file and commit B holds `replacementWord`. A is indexed
 * in full; the folder is left on B, not yet indexed.
 */
async function createTwoCommitRepository(): Promise<{
  repo: string;
  state: string;
  commitA: string;
  commitB: string;
}> {
  const repo = await makeTempDir("code60-svc-mixed-");
  const state = await makeTempDir("code60-svc-state-");
  await git(["init", "-b", "main"], repo);
  const writeAll = async (word: string) => {
    for (let i = 0; i < MIXED_REFRESH_FILES; i++) {
      const name = `file${String(i).padStart(2, "0")}.ts`;
      await writeFile(join(repo, name), `export const ${word} = ${i};\n`);
    }
  };
  await writeAll("originalWord");
  await git(["add", "."], repo);
  await git(["commit", "-m", "A"], repo);
  const commitA = (await git(["rev-parse", "HEAD"], repo)).trim();
  await writeAll("replacementWord");
  await git(["commit", "-am", "B"], repo);
  const commitB = (await git(["rev-parse", "HEAD"], repo)).trim();
  return { repo, state, commitA, commitB };
}

type RefreshFailure =
  /** The batch at this position (0 is the first) fails before it writes anything. */
  | { beforeBatch: number }
  /** The batch at this position is written, then its reply is lost. */
  | { afterBatch: number };

/** A worker whose next refresh fails once at a chosen batch. */
function createFailingRefreshWorker(dbPath: string, options: { dieOnFailure?: boolean } = {}) {
  const { embedder } = createFakeEmbedder();
  let failure: RefreshFailure | null = null;
  let batches = 0;
  let dead = false;
  let loseFailureRecord = false;
  let failNextRecord = false;
  const inner = createInProcessWorker(dbPath, embedder);
  const worker: CodebaseWorkerClient & { store: CodebaseStore } = {
    store: inner.store,
    async call<T>(op: string, args: unknown[]): Promise<T> {
      if (dead) throw new Error("Codebase sidecar stopped");
      if (op === "upsertRepository" && failNextRecord) {
        failNextRecord = false;
        throw new Error("Codebase index storage is busy");
      }
      if (op !== "indexBatch" || failure === null) return inner.call<T>(op, args);
      const position = batches++;
      if ("beforeBatch" in failure ? failure.beforeBatch !== position : false)
        return inner.call<T>(op, args);
      if ("afterBatch" in failure) {
        if (failure.afterBatch !== position) return inner.call<T>(op, args);
        await inner.call<T>(op, args);
      }
      failure = null;
      failNextRecord = loseFailureRecord;
      loseFailureRecord = false;
      dead = options.dieOnFailure === true;
      throw new Error("Codebase index transient failure");
    },
    close: () => inner.close(),
  };
  const failNextRefresh = (next: RefreshFailure) => {
    failure = next;
    batches = 0;
  };
  return {
    worker,
    failNextRefresh,
    failNextRefreshOnSecondBatch: () => failNextRefresh({ beforeBatch: 1 }),
    /** The service's attempt to record the next refresh failure is lost too. */
    loseNextFailureRecord: () => {
      loseFailureRecord = true;
    },
  };
}

function createMixedRefreshService(state: string, worker: CodebaseWorkerClient) {
  return new CodebaseIndexService(state, state, defaultDeps().git, {
    // A long cooldown keeps the folder's commit as the only reason to refresh.
    fetchCooldownMs: 3_600_000,
    refreshIntervalMs: 0,
    worker,
  });
}

describe("CodebaseIndexService after a refresh fails part-way", () => {
  it(
    "rebuilds instead of reporting the mixed index fresh when the folder returns to the previous commit",
    async () => {
      const { repo, state, commitA, commitB } = await createTwoCommitRepository();
      const { worker, failNextRefreshOnSecondBatch } = createFailingRefreshWorker(
        join(state, "index.sqlite"),
      );
      const service = createMixedRefreshService(state, worker);
      try {
        await git(["checkout", "-q", commitA], repo);
        const indexedA = await service.search(repo, { query: "originalWord", limit: 5 });
        expect(indexedA).toMatchObject({ status: "ready", fresh: true, commit: commitA });
        const repoKey = (await service.overview()).repositories[0]?.repoKey ?? "";

        await git(["checkout", "-q", commitB], repo);
        failNextRefreshOnSecondBatch();
        const failed = await service.search(repo, { query: "replacementWord", limit: 5 });
        expect(failed.fresh).toBe(false);
        // 24 of the 25 files now hold commit B: the stored index matches no commit.
        expect(worker.store.getRepository(repoKey)?.commitSha).toBeNull();
        expect(worker.store.getRepository(repoKey)?.status).toBe("error");

        await git(["checkout", "-q", commitA], repo);
        const back = await service.search(repo, { query: "replacementWord", limit: 5 });
        expect(back).toMatchObject({ status: "ready", fresh: true, commit: commitA });
        expect(back.totalFiles).toBe(MIXED_REFRESH_FILES);
        expect(back.hits.filter((hit) => hit.content.includes("replacementWord"))).toEqual([]);
        const original = await service.search(repo, { query: "originalWord", limit: 5 });
        expect(original).toMatchObject({ fresh: true, commit: commitA });
        expect(original.hits[0]?.content).toContain("originalWord");
        // The successful rebuild clears the invalid state.
        expect(worker.store.getRepository(repoKey)).toMatchObject({
          status: "ready",
          commitSha: commitA,
          lastError: null,
        });
      } finally {
        await service.close();
      }
    },
    GIT_HEAVY_TEST_BUDGET_MS,
  );

  it(
    "finishes the failed commit on retry and reports only its content as fresh",
    async () => {
      const { repo, state, commitA, commitB } = await createTwoCommitRepository();
      const { worker, failNextRefreshOnSecondBatch } = createFailingRefreshWorker(
        join(state, "index.sqlite"),
      );
      const service = createMixedRefreshService(state, worker);
      try {
        await git(["checkout", "-q", commitA], repo);
        await service.search(repo, { query: "originalWord", limit: 5 });
        await git(["checkout", "-q", commitB], repo);
        failNextRefreshOnSecondBatch();
        await expect(service.ensureIndexed(repo)).rejects.toThrow("transient failure");
        // The index status never names a commit the stored files do not all belong to.
        expect(await service.status(repo)).toMatchObject({ status: "error", commit: null });

        const retried = await service.search(repo, { query: "originalWord", limit: 5 });
        expect(retried).toMatchObject({ status: "ready", fresh: true, commit: commitB });
        expect(retried.totalFiles).toBe(MIXED_REFRESH_FILES);
        expect(retried.hits.filter((hit) => hit.content.includes("originalWord"))).toEqual([]);
        const replacement = await service.search(repo, { query: "replacementWord", limit: 5 });
        expect(replacement).toMatchObject({ fresh: true, commit: commitB });
        expect(replacement.hits[0]?.content).toContain("replacementWord");
      } finally {
        await service.close();
      }
    },
    GIT_HEAVY_TEST_BUDGET_MS,
  );

  it(
    "keeps the previous commit searchable when the first batch fails before writing anything",
    async () => {
      const { repo, state, commitA, commitB } = await createTwoCommitRepository();
      const { worker, failNextRefresh } = createFailingRefreshWorker(join(state, "index.sqlite"));
      const service = createMixedRefreshService(state, worker);
      try {
        await git(["checkout", "-q", commitA], repo);
        await service.search(repo, { query: "originalWord", limit: 5 });
        const repoKey = (await service.overview()).repositories[0]?.repoKey ?? "";

        await git(["checkout", "-q", commitB], repo);
        failNextRefresh({ beforeBatch: 0 });
        await expect(service.ensureIndexed(repo)).rejects.toThrow("transient failure");
        expect(worker.store.getRepository(repoKey)).toMatchObject({
          status: "ready",
          commitSha: commitA,
          lastError: "Codebase index transient failure",
        });

        // While the refresh keeps failing, search serves commit A and says it is not fresh.
        failNextRefresh({ beforeBatch: 0 });
        const stale = await service.search(repo, { query: "originalWord", limit: 5 });
        expect(stale).toMatchObject({ status: "ready", fresh: false, commit: commitA });
        expect(stale.message).toContain("not the folder's current commit");
        expect(stale.hits[0]?.content).toContain("originalWord");
        expect(stale.hits.filter((hit) => hit.content.includes("replacementWord"))).toEqual([]);

        await git(["checkout", "-q", commitA], repo);
        const back = await service.search(repo, { query: "replacementWord", limit: 5 });
        expect(back).toMatchObject({ status: "ready", fresh: true, commit: commitA });
        expect(back.totalFiles).toBe(MIXED_REFRESH_FILES);
        expect(back.hits.filter((hit) => hit.content.includes("replacementWord"))).toEqual([]);
        const original = await service.search(repo, { query: "originalWord", limit: 5 });
        expect(original).toMatchObject({ fresh: true, commit: commitA });
        expect(original.hits[0]?.content).toContain("originalWord");
      } finally {
        await service.close();
      }
    },
    GIT_HEAVY_TEST_BUDGET_MS,
  );

  it(
    "invalidates the index when a batch was written but its reply was lost",
    async () => {
      const { repo, state, commitA, commitB } = await createTwoCommitRepository();
      const { worker, failNextRefresh } = createFailingRefreshWorker(join(state, "index.sqlite"));
      const service = createMixedRefreshService(state, worker);
      try {
        await git(["checkout", "-q", commitA], repo);
        await service.search(repo, { query: "originalWord", limit: 5 });
        const repoKey = (await service.overview()).repositories[0]?.repoKey ?? "";

        await git(["checkout", "-q", commitB], repo);
        failNextRefresh({ afterBatch: 0 });
        await expect(service.ensureIndexed(repo)).rejects.toThrow("transient failure");
        expect(worker.store.getRepository(repoKey)).toMatchObject({
          status: "error",
          commitSha: null,
        });

        await git(["checkout", "-q", commitA], repo);
        const back = await service.search(repo, { query: "replacementWord", limit: 5 });
        expect(back).toMatchObject({ status: "ready", fresh: true, commit: commitA });
        expect(back.hits.filter((hit) => hit.content.includes("replacementWord"))).toEqual([]);
      } finally {
        await service.close();
      }
    },
    GIT_HEAVY_TEST_BUDGET_MS,
  );

  it(
    "rebuilds an index whose failed refresh could not be recorded",
    async () => {
      const { repo, state, commitA, commitB } = await createTwoCommitRepository();
      // With a remote, the first search fetches and starts the cooldown, so afterwards only the
      // state of the stored index can ask for a refresh.
      const bare = await makeTempDir("code60-svc-bare-");
      await git(["init", "--bare", "-b", "main"], bare);
      await git(["remote", "add", "origin", bare], repo);
      await git(["push", "-q", "-u", "origin", "main"], repo);
      const { worker, failNextRefreshOnSecondBatch, loseNextFailureRecord } =
        createFailingRefreshWorker(join(state, "index.sqlite"));
      const service = createMixedRefreshService(state, worker);
      try {
        await git(["checkout", "-q", commitA], repo);
        await service.search(repo, { query: "originalWord", limit: 5 });
        const repoKey = (await service.overview()).repositories[0]?.repoKey ?? "";

        await git(["checkout", "-q", commitB], repo);
        failNextRefreshOnSecondBatch();
        loseNextFailureRecord();
        await expect(service.ensureIndexed(repo)).rejects.toThrow("transient failure");
        // The row still names commit A, but it was left unfinished.
        expect(worker.store.getRepository(repoKey)).toMatchObject({
          status: "indexing",
          commitSha: commitA,
        });

        await git(["checkout", "-q", commitA], repo);
        const back = await service.search(repo, { query: "replacementWord", limit: 5 });
        expect(back).toMatchObject({ status: "ready", fresh: true, commit: commitA });
        expect(back.hits.filter((hit) => hit.content.includes("replacementWord"))).toEqual([]);
        expect(worker.store.getRepository(repoKey)?.status).toBe("ready");
      } finally {
        await service.close();
      }
    },
    GIT_HEAVY_TEST_BUDGET_MS,
  );

  it(
    "keeps the index invalid across a restart when the refresh died before it could record the failure",
    async () => {
      const { repo, state, commitA, commitB } = await createTwoCommitRepository();
      const dbPath = join(state, "index.sqlite");
      const first = createFailingRefreshWorker(dbPath, { dieOnFailure: true });
      const crashed = createMixedRefreshService(state, first.worker);
      try {
        await git(["checkout", "-q", commitA], repo);
        await crashed.search(repo, { query: "originalWord", limit: 5 });
        await git(["checkout", "-q", commitB], repo);
        first.failNextRefreshOnSecondBatch();
        await expect(crashed.ensureIndexed(repo)).rejects.toThrow("transient failure");
      } finally {
        await crashed.close();
      }

      await git(["checkout", "-q", commitA], repo);
      const second = createFailingRefreshWorker(dbPath);
      const restarted = createMixedRefreshService(state, second.worker);
      try {
        expect((await restarted.status(repo)).commit).toBeNull();
        const back = await restarted.search(repo, { query: "replacementWord", limit: 5 });
        expect(back).toMatchObject({ status: "ready", fresh: true, commit: commitA });
        expect(back.hits.filter((hit) => hit.content.includes("replacementWord"))).toEqual([]);
      } finally {
        await restarted.close();
      }
    },
    GIT_HEAVY_TEST_BUDGET_MS,
  );
});

class FakeSidecar extends EventEmitter {
  connected = true;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = 0;
  constructor(private readonly respond: (op: string) => { result?: unknown; error?: string }) {
    super();
  }
  send(message: { id: string; op: string }, callback?: (error: Error | null) => void): boolean {
    callback?.(null);
    queueMicrotask(() => this.emit("message", { id: message.id, ...this.respond(message.op) }));
    return true;
  }
  kill(): boolean {
    this.killed++;
    this.connected = false;
    this.exitCode = 1;
    queueMicrotask(() => this.emit("exit", 1, null));
    return true;
  }
  disconnect(): void {
    this.kill();
  }
}

describe("codebase sidecar client", () => {
  it("discards and kills a sidecar whose init failed so the next call starts fresh", async () => {
    const spawned: FakeSidecar[] = [];
    let initFails = true;
    const client = createSidecarClient("/state", "/models", 60_000, () => {
      const child = new FakeSidecar((op) => {
        if (op === "init" && initFails) return { error: "Codebase index storage is unavailable" };
        return { result: op === "init" ? { ready: true } : `ok:${op}` };
      });
      spawned.push(child);
      return child as unknown as ChildProcess;
    });
    try {
      await expect(client.call("status", ["key"])).rejects.toThrow("storage is unavailable");
      expect(spawned).toHaveLength(1);
      expect(spawned[0]?.killed).toBe(1);

      initFails = false;
      await expect(client.call("status", ["key"])).resolves.toBe("ok:status");
      expect(spawned).toHaveLength(2);
      await expect(client.call("chunkCount", ["key"])).resolves.toBe("ok:chunkCount");
      expect(spawned).toHaveLength(2);
    } finally {
      await client.close();
    }
  });
});
