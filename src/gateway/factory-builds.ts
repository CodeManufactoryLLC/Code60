import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSpec, Agents } from "../agents/index.js";
import {
  type DesktopWorkflows,
  type FactoryBuildState,
  type FactoryBuilds,
  type McpRuntimePorts,
  WorkflowCheckoutBusyError,
} from "../application/index.js";
import {
  buildOwnerReview,
  FACTORY_CHECK_MS,
  FACTORY_LIMITS,
  FACTORY_REVIEW_DIFF_FILE,
  FACTORY_REVIEW_REPO_FOLDER,
  type FactoryReview,
  type FactoryReviewInput,
  type GithubCommitChecks,
  type GithubFactoryPullState,
  type GithubRepositoryDefaults,
  type WorkflowProviderOption,
} from "../contracts/index.js";
import { reviewFactoryChange } from "../core/index.js";
import {
  PRIVATE_FILE_MODE,
  privateDirectory,
  userErrorMessage,
  writePrivateFile,
} from "../platform/index.js";
import type { UsageStore } from "../usage/index.js";
import { exposeReviewFiles } from "./review-files.js";

/** Where the Factory reads what its builds spent: Code60's usage records. */
export type FactoryUsage = Pick<UsageStore, "specTokenTotals" | "specTokenTurns">;

/**
 * Each spec's chats, open or closed, by spec id, over every project: the ids its chat turns and its
 * chat's workers' turns are recorded under.
 */
export type FactorySpecChats = () => ReadonlyMap<string, readonly string[]>;

/**
 * Writes the reviewed commit's files into `dest`, a folder of the review's own, for the reviewer
 * to read. `signal` aborts it when Code60 closes.
 */
type FactoryReviewFiles = (dest: string, signal: AbortSignal) => Promise<unknown>;

/** One review by the reviewer Code60 runs, over `files`, the reviewed commit's. */
export type FactoryReviewRun = (
  input: FactoryReviewInput,
  onText: ((chunk: string) => void) | undefined,
  workflowId: string,
  files: FactoryReviewFiles,
  /** For a workstream's review: the conversation it counts for, in place of a workflow. */
  conversationId?: string | null,
) => Promise<FactoryReview>;

/** How a finished build leaves Code60: the application's push and its one pull request call. */
export interface FactoryDelivery {
  pushFactoryBranch(directory: string, branch: string, target: string): Promise<string>;
  fetchFactoryBase(directory: string, base: string): Promise<string>;
  commentFactoryPullRequest(
    directory: string,
    number: number,
    body: string,
  ): Promise<{ done: boolean; uncertain: boolean }>;
  /** Workflow IDs currently being read by a reviewer. */
  reviewing?: ReadonlySet<string>;
  review: FactoryReviewRun;
  factoryPull(directory: string, number: number): Promise<GithubFactoryPullState>;
  factoryCommitChecks(directory: string, commit: string): Promise<GithubCommitChecks>;
  /** Absent, a Factory nobody saved yet keeps the built-in base branch and merge method. */
  factoryRepository?(directory: string, signal?: AbortSignal): Promise<GithubRepositoryDefaults>;
  factoryStageLabel: FactoryBuilds["label"];
  factoryMerge(
    directory: string,
    merge: Parameters<FactoryBuilds["merge"]>[1],
  ): Promise<{ done: boolean; uncertain: boolean; queued: boolean; reason?: string }>;
  factoryRerun(directory: string, rerun: { number: number; head: string }): Promise<number>;
  openFactoryPullRequest(
    directory: string,
    pull: Parameters<FactoryBuilds["openPullRequest"]>[1],
  ): Promise<{ repository: string; number: number }>;
}

/** How long a page's read of a Factory waits for GitHub to describe the repository. */
const REPOSITORY_READ_MS = 5_000;

/** Repairs and retries of a Factory build: the defaults of a workflow a person starts. */
const ATTEMPTS = 2;

/**
 * Runs Factory builds as workflows. Every value comes from the Factory's saved
 * state; the origin marks the record so the engine denies what a build may not do instead of asking.
 */
export function factoryBuilds(
  workflows: Pick<
    DesktopWorkflows,
    | "startScheduled"
    | "readScheduledState"
    | "readScheduledHealth"
    | "cancelScheduled"
    | "commitScheduled"
    | "ignoredScheduled"
    | "mergeScheduledBase"
    | "takeScheduledHead"
    | "readScheduledDiffFrom"
    | "exportScheduledTree"
    | "readScheduledPathsFrom"
    | "removeScheduled"
    | "extendScheduled"
    | "reportScheduled"
    | "stoppedScheduled"
    | "deliveryAnswerScheduled"
    | "workingAgentsByWorkflow"
    | "workflowOrigin"
    | "factorySpecWorkflows"
  > &
    Partial<Pick<DesktopWorkflows, "workflowSnapshot" | "amendScheduled" | "modelOptions">>,
  defaultProvider: () => string | null,
  delivery: FactoryDelivery,
  /** Code60's providers, to check one a spec or its Factory names. */
  providers: () => readonly WorkflowProviderOption[] = () => [],
  /** Absent, every spec reads as having spent nothing. */
  usage?: FactoryUsage,
  /** Absent, a spec's total counts only the workflows that built it. */
  specChats: FactorySpecChats = () => new Map(),
  workingSpecAgents: () => Map<string, number> = () => new Map(),
): FactoryBuilds {
  const describe = delivery.factoryRepository?.bind(delivery);
  return {
    providers,
    defaultProvider,
    ...(workflows.modelOptions ? { modelOptions: workflows.modelOptions.bind(workflows) } : {}),
    workingAgents: (manualSpec) => {
      const counts = workingSpecAgents();
      const active = workflows.workingAgentsByWorkflow();
      for (const id of delivery.reviewing ?? []) active.set(id, (active.get(id) ?? 0) + 1);
      for (const [id, count] of active) {
        const origin = workflows.workflowOrigin(id);
        const specId = origin?.kind === "factory" ? origin.specId : !origin && manualSpec(id);
        if (specId) counts.set(specId, (counts.get(specId) ?? 0) + count);
      }
      return counts;
    },
    tokens: async () => {
      if (!usage) return new Map<string, number>();
      const links = new Map<string, { workflowIds: string[]; conversationIds: string[] }>();
      const link = (specId: string) => {
        const found = links.get(specId) ?? { workflowIds: [], conversationIds: [] };
        links.set(specId, found);
        return found;
      };
      for (const { workflowId, specId } of await workflows.factorySpecWorkflows())
        link(specId).workflowIds.push(workflowId);
      // A spec with a chat and no build yet has a total too (one query per batch of ids).
      for (const [specId, chatIds] of specChats()) link(specId).conversationIds.push(...chatIds);
      const totals = usage.specTokenTotals([...links].map(([key, ids]) => ({ key, ...ids })));
      // By spec id, so the line's limit drops specs without favoring built ones over chat-only ones.
      return new Map([...totals].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    },
    // The card and its dialog agree because a stored turn names at most one spec: build turns carry
    // no chat id, and each chat belongs to one spec. A turn naming two specs would count on one card
    // but in both dialogs.
    tokenTurns: async (specId) => {
      if (!usage) return [];
      const built = await workflows.factorySpecWorkflows();
      return usage
        .specTokenTurns(
          built.filter((entry) => entry.specId === specId).map((entry) => entry.workflowId),
          specChats().get(specId) ?? [],
        )
        .map(({ startedAt, tokens, helperKind, conversation }) => {
          const review = helperKind === "factory-review";
          return { startedAt, tokens, review, ...(conversation && !review ? { chat: true } : {}) };
        });
    },
    push: async ({ repository, workflowId, branch, target, message, specFile }) => {
      await workflows.commitScheduled(workflowId, message, specFile);
      return delivery.pushFactoryBranch(repository, branch, target);
    },
    diff: async (workflowId, from, base, exclude) => {
      const { text, head } = await workflows.readScheduledDiffFrom(workflowId, from, base, exclude);
      return { text, head };
    },
    ignored: (repository, path) => workflows.ignoredScheduled(repository, path),
    update: async ({ repository, workflowId, base, specFile }) => {
      const commit = await delivery.fetchFactoryBase(repository, base);
      let merged: Awaited<ReturnType<typeof workflows.mergeScheduledBase>>;
      try {
        merged = await workflows.mergeScheduledBase(workflowId, commit, specFile);
      } catch (error) {
        // The branch is as it was. The message stays fixed for the workflow; Git's own words,
        // redacted and bounded, go beside it to the person only (KB-SUB-002).
        const detail = userErrorMessage(error);
        throw Object.assign(
          new Error(`Git could not merge the branch ${base.slice(0, 100)} into the build.`),
          detail === undefined ? {} : { detail },
        );
      }
      return { base: commit, conflicts: merged.conflicts };
    },
    takeHead: async ({ repository, workflowId, base, branch }) => {
      const tip = await delivery.fetchFactoryBase(repository, base);
      // Read last: GitHub may have an even newer head than the one the Factory saw.
      const commit = await delivery.fetchFactoryBase(repository, branch);
      try {
        return { commit, base: await workflows.takeScheduledHead(workflowId, commit, tip) };
      } catch (error) {
        const detail = userErrorMessage(error);
        throw Object.assign(
          new Error("Git could not bring the new commit into the build's worktree."),
          detail === undefined ? {} : { detail },
        );
      }
    },
    rerun: async (repository, rerun) => {
      try {
        const started = await delivery.factoryRerun(repository, rerun);
        return started > 0
          ? { outcome: "done" }
          : { outcome: "failed", reason: "GitHub Actions has no failed run to run again." };
      } catch (error) {
        const reason = error instanceof Error ? error.message : "GitHub could not be asked.";
        return { outcome: "failed", reason };
      }
    },
    base: (repository, base) => delivery.fetchFactoryBase(repository, base),
    // Bounded, so a page never waits long on a GitHub that does not answer.
    ...(describe
      ? { repository: (project) => describe(project, AbortSignal.timeout(REPOSITORY_READ_MS)) }
      : {}),
    review: (input, onText, workflowId, commit) => {
      const last = workflows.workflowSnapshot?.(workflowId)?.accepted.at(-1);
      const evidence = last && { revision: last.revision, reason: last.verdict.reason };
      return delivery.review(
        evidence ? { ...input, evidence } : input,
        onText,
        workflowId,
        (dest, signal) => workflows.exportScheduledTree(workflowId, commit, dest, signal),
      );
    },
    paths: (workflowId, from, commit, base) =>
      workflows.readScheduledPathsFrom(workflowId, from, commit, base),
    pull: async (repository, number) => {
      const pull = await delivery.factoryPull(repository, number);
      return {
        state: pull.state,
        head: pull.head,
        base: pull.base,
        mergeable: pull.mergeable,
        inQueue: pull.inQueue,
        mergeCommit: pull.mergeCommit,
        checks: pull.checks.state,
        ...(pull.required
          ? {
              required: {
                state: pull.required.state,
                passed: pull.required.passed,
                optionalFailed: pull.required.optionalFailed.map((name) =>
                  name.slice(0, FACTORY_LIMITS.checkRunName),
                ),
              },
            }
          : {}),
      };
    },
    label: async (repository, number, label) => {
      try {
        await delivery.factoryStageLabel(repository, number, label);
      } catch (error) {
        // Fixed words only; a change that may have reached GitHub stays marked.
        const reason = error instanceof Error ? error.message : "GitHub could not be asked.";
        const uncertain = (error as { uncertain?: unknown } | null)?.uncertain === true;
        throw Object.assign(new Error(`Could not set the stage label on #${number}. ${reason}`), {
          uncertain,
        });
      }
    },
    checks: async (repository, commit) => {
      const { state, runs } = await delivery.factoryCommitChecks(repository, commit);
      return {
        state,
        runs: runs.slice(0, FACTORY_LIMITS.checkRuns).map(({ name, state }) => ({
          name: name.slice(0, FACTORY_LIMITS.checkRunName),
          state,
        })),
      };
    },
    merge: async (repository, merge) => {
      try {
        const result = await delivery.factoryMerge(repository, merge);
        if (result.done) return { outcome: result.queued ? "queued" : "merged" };
        if (result.reason) return { outcome: "refused", reason: result.reason };
        return result.uncertain
          ? { outcome: "unknown", reason: "GitHub did not answer." }
          : { outcome: "failed", reason: "GitHub refused the merge." };
      } catch (error) {
        // Thrown before anything was sent: the token, the repository or the read of the pull request.
        const reason = error instanceof Error ? error.message : "GitHub could not be asked.";
        return { outcome: "refused", reason };
      }
    },
    tidy: async (taskId) => {
      await workflows.removeScheduled(taskId).catch(() => 0);
    },
    comment: async (repository, pull, body) => {
      try {
        const result = await delivery.commentFactoryPullRequest(repository, pull, body);
        return result.done ? "done" : result.uncertain ? "unknown" : "failed";
      } catch {
        return "failed";
      }
    },
    openPullRequest: async (repository, pull) => {
      try {
        return { outcome: "done", ...(await delivery.openFactoryPullRequest(repository, pull)) };
      } catch (error) {
        // Fixed words only: a GitHub failure never carries response text.
        const reason = error instanceof Error ? error.message : "GitHub could not be asked.";
        const unknown = (error as { uncertain?: unknown } | null)?.uncertain === true;
        return { outcome: unknown ? "unknown" : "failed", reason };
      }
    },
    start: async (input) => {
      // The Factory checked the provider it names just now; without one, Code60's default.
      const provider = input.provider ?? defaultProvider();
      if (!provider) throw new Error("Connect a verified provider first.");
      try {
        await workflows.startScheduled({
          workflowId: input.workflowId,
          name: input.name,
          repository: input.repository,
          baseBranch: input.baseBranch,
          // Fetched from GitHub just now: never a local branch, which may be far behind.
          baseCommit: input.baseCommit,
          branch: input.branch,
          provider,
          ...(input.verification ? { verification: input.verification } : {}),
          ...(input.verification?.verifier && !input.verification.skipIndependentVerification
            ? { roles: { agents: { verifier: input.verification.verifier.provider } } }
            : {}),
          ...(input.modelSettings ? { modelSettings: input.modelSettings } : {}),
          tasks: input.tasks,
          repairs: ATTEMPTS,
          retries: ATTEMPTS,
          autoApprove: input.autoApprove,
          workflowTimeoutMinutes: input.maxMinutes,
          concurrent: input.concurrent,
          holding: input.holding,
          // Only the command the person saved is run by the engine; the plan's checks never are.
          ...(input.checkCommand ? { trustedChecks: [input.checkCommand] } : {}),
          ...(input.prepareCommand ? { trustedPrepare: input.prepareCommand } : {}),
          origin: {
            kind: "factory",
            taskId: input.taskId,
            specId: input.specId,
            specRevision: input.specRevision,
          },
        });
      } catch (error) {
        if (error instanceof WorkflowCheckoutBusyError) return error.reason;
        throw error;
      }
      return "started";
    },
    amend: async (request) => {
      if (!workflows.amendScheduled) throw new Error("The build cannot accept amendments.");
      await workflows.amendScheduled(request);
    },
    discussion: (id) => {
      const snapshot = workflows.workflowSnapshot?.(id);
      if (!snapshot?.budget) return undefined;
      const reviews = (snapshot.decisions ?? []).map((d) => buildOwnerReview(snapshot, d));
      if (reviews.some((r) => r?.status === "person")) return "owner_question";
      if (reviews.some((r) => r?.status === "unavailable")) return "unavailable";
      if (reviews.some((r) => r?.status === "reviewing")) return "owner";
      return snapshot.decisions?.length || snapshot.decision ? "person" : "active";
    },
    health: async (workflowId) => (await workflows.readScheduledHealth(workflowId)) ?? undefined,
    state: async (workflowId): Promise<FactoryBuildState> => {
      const record = await workflows.readScheduledState(workflowId);
      if (!record) return "missing";
      if (record.state === "preparation_failed") return "failed";
      const status = record.snapshot?.status;
      if (record.snapshot?.budget?.extensionId) return "budget";
      if (record.snapshot?.budget && status === "paused" && !record.snapshot.decision)
        return "paused";
      if (status === "completed" || status === "failed" || status === "cancelled") return status;
      // A workflow the engine paused for a question waits as one that needs input does.
      const held = status === "paused" && record.snapshot?.decision !== undefined;
      return status === "needs_input" || held ? "waiting" : "running";
    },
    cancel: async (workflowId) => {
      await workflows.cancelScheduled(workflowId);
    },
    repair: async ({ workflowId, tasks, concurrent, holding }) => {
      try {
        await workflows.extendScheduled(workflowId, tasks, concurrent, holding);
      } catch (error) {
        if (error instanceof WorkflowCheckoutBusyError) return error.reason;
        throw error;
      }
      return "started";
    },
    report: async (workflowId, stage, note) => {
      await workflows.reportScheduled(workflowId, stage, note).catch(() => {});
    },
    stopped: (workflowId, stage, reason, offer) =>
      workflows
        .stoppedScheduled(workflowId, stage, reason, offer)
        .catch(() => "unavailable" as const),
    answer: (workflowId) =>
      workflows.deliveryAnswerScheduled(workflowId).catch(() => "unreadable" as const),
  };
}

/**
 * Ticks every `FACTORY_CHECK_MS` until stopped; a Factory's own schedule decides starts. A tick that
 * fails is tried again at the next one. `wake` ticks now, for a person's play; one tick runs at a
 * time, and a wake during a tick runs one more right after it, so the request is never lost.
 */
export function startFactoryLoop(
  tick: () => Promise<void>,
  intervalMs: number = FACTORY_CHECK_MS,
): { stop(): void; wake(): void } {
  let stopped = false;
  let running = false;
  let again = false;
  const run = () => {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    void tick()
      .catch(() => {})
      .finally(() => {
        running = false;
        if (!again) return;
        again = false;
        run();
      });
  };
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
    wake: run,
  };
}

/**
 * The Factory's reviewer: one isolated turn of the default provider, with no connectors, in a
 * private folder of each review's own that holds only the reviewed commit's files and the diff,
 * never the project folder. Only its private file tools may be allowed.
 * The folder is removed when the review ends. `stop` ends reviews in flight and
 * removes their folders.
 */
export function factoryReviewer(
  agents: Agents,
  resolve: (provider: string, cwd: string) => AgentSpec,
  defaultProvider: () => string | null,
  beginReview?: (
    workflowId: string,
  ) => Promise<{ signal: AbortSignal; finish(): void } | undefined>,
  expose?: McpRuntimePorts["expose"],
): { review: FactoryReviewRun; reviewing: ReadonlySet<string>; stop(): Promise<void> } {
  const reviewing = new Set<string>();
  const roots = new Set<string>();
  const stopped = new AbortController();
  return {
    reviewing,
    review: async (input, onText, workflowId, files, conversationId) => {
      stopped.signal.throwIfAborted();
      const provider = defaultProvider();
      if (!provider) throw new Error("Connect a verified provider first.");
      const root = await mkdtemp(join(tmpdir(), "code60-review-"));
      roots.add(root);
      let access: Awaited<ReturnType<typeof exposeReviewFiles>> | undefined;
      try {
        const cwd = join(root, "review");
        await privateDirectory(cwd);
        const repo = join(cwd, FACTORY_REVIEW_REPO_FOLDER);
        await privateDirectory(repo);
        try {
          await files(repo, stopped.signal);
        } catch (error) {
          stopped.signal.throwIfAborted();
          throw new Error("The reviewed commit's files could not be copied for the reviewer.", {
            cause: error,
          });
        }
        await writePrivateFile(join(cwd, FACTORY_REVIEW_DIFF_FILE), input.diff, {
          mode: PRIVATE_FILE_MODE,
          flag: "wx",
        });
        const spec = resolve(provider, cwd);
        if (expose) access = await exposeReviewFiles(expose, cwd, stopped.signal);
        const forWorkflow = conversationId === undefined;
        const charge = forWorkflow ? await beginReview?.(workflowId) : undefined;
        if (forWorkflow) reviewing.add(workflowId);
        try {
          const review = await reviewFactoryChange(
            agents,
            // The build reviewed, so the review's tokens count for its spec; never sent to the reviewer.
            {
              ...spec,
              usage: {
                ...spec.usage,
                surface: "helper",
                ...(forWorkflow ? { workflowId } : conversationId ? { conversationId } : {}),
              },
            },
            input,
            charge ? AbortSignal.any([stopped.signal, charge.signal]) : stopped.signal,
            charge ? null : undefined,
            onText,
            access?.descriptor,
          );
          charge?.finish();
          charge?.signal.throwIfAborted();
          return review;
        } finally {
          reviewing.delete(workflowId);
          charge?.finish();
        }
      } finally {
        try {
          await access?.revoke();
        } finally {
          roots.delete(root);
          await rm(root, { recursive: true, force: true });
        }
      }
    },
    stop: async () => {
      stopped.abort(new Error("Code60 is closing"));
      await Promise.all([...roots].map((root) => rm(root, { recursive: true, force: true })));
    },
  };
}
