import { randomUUID } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import {
  branchNameSchema,
  isStagedWorkflow,
  parseWorkflowRequest,
  type WorkflowDraft,
  type WorkflowDraftReply,
  type WorkflowList,
  type WorkflowOrigin,
  type WorkflowProviderOption,
  type WorkflowRead,
  type WorkflowRecord,
  type WorkflowRequest,
  type WorkflowRoleSettings,
  type WorkflowSnapshot,
  workflowDiffSchema,
  workflowDraftReplySchema,
  workflowDraftSchema,
  workflowEventsSchema,
  workflowOriginSchema,
  workflowRolePlan,
  workflowRoleProviders,
  workflowRoleSettings,
  workflowSnapshotSchema,
} from "../bridge/index.js";
import {
  type CoreDeps,
  type SessionResourceFactory,
  WorkflowEngine,
  WorkflowProviderError,
  type WorkflowProviderResolver,
} from "../core/index.js";
import {
  code60Paths,
  fileCode,
  lockPrivateState,
  readPrivateJson,
  writePrivateJson,
} from "../platform/index.js";
import { isBuiltinCodebaseSearchPermission } from "../search/index.js";
import { workflowContext, workflowDirectoryIdentity } from "./workflow-context.js";
import { WorkflowTemplateStore } from "./workflow-templates.js";

const maximum = 16 * 1024 * 1024;
const WORKFLOW_HISTORY_LIMIT = 1000;
const recordSchema = z.strictObject({
  stopPending: z.boolean().optional(),
  id: z.uuid(),
  name: z.string().max(160),
  repository: z.string().max(32_768),
  worktree: z.string().max(32_768),
  // A workflow's own branch, or the branch of the task a Factory builds (KB-ARCH-019).
  branch: z.string().regex(/^code60\/(workflow|factory)-[a-f0-9-]{36}$/),
  baseBranch: branchNameSchema.optional(),
  baseline: z.string().regex(/^[a-f0-9]{40,64}$/),
  repositoryIdentity: z.string().max(40_000),
  repositoryGitIdentity: z.string().max(40_000),
  worktreeIdentity: z.string().max(40_000),
  definition: workflowDraftSchema.omit({ repositoryToken: true }),
  origin: workflowOriginSchema.optional(),
  key: z.uuid(),
  createdAt: z.string().max(100),
  snapshot: workflowSnapshotSchema.optional(),
  updatedAt: z.string().max(100).optional(),
  state: z.enum(["preparing", "preparation_failed", "starting", "submitted", "uncertain"]),
});
const registrySchema = z.strictObject({
  format: z.literal(2),
  entries: z.array(recordSchema).max(WORKFLOW_HISTORY_LIMIT),
});
const ended = (record: WorkflowRecord) =>
  record.state === "preparation_failed" ||
  (!record.stopPending &&
    record.snapshot &&
    ["completed", "failed", "cancelled"].includes(record.snapshot.status));

/** A workflow record that failed its check on save, and the first reason why. */
export interface WorkflowRecordProblem {
  workflowId: string;
  issue: string;
}

/** What the person reads on a workflow whose record could not be saved. */
const workflowRecordProblemNote = (issue: string) =>
  `This workflow's record could not be saved: ${issue}`;

const firstIssue = (error: z.ZodError) => {
  const issue = error.issues[0];
  if (!issue) return "the record is not valid";
  const path = issue.path.map(String).join(".");
  return (path ? `${path}: ${issue.message}` : issue.message).slice(0, 240);
};

export interface WorkflowProviderPorts {
  list(): { providers: WorkflowProviderOption[]; defaultProvider: string | null };
  resolve: WorkflowProviderResolver;
}

type Choice = {
  path: string;
  identity: string;
  gitIdentity: string;
  formId: string;
  expires: number;
};
type Approval = {
  draft: WorkflowDraft;
  choice: Choice;
  formId: string;
  revision: number;
  expires: number;
  recordId?: string;
};

export class WorkflowCheckoutBusyError extends Error {
  constructor() {
    super("A workflow is already active or uncertain for this checkout");
    this.name = "WorkflowCheckoutBusyError";
  }
}

export interface ScheduledWorkflowStartInput {
  workflowId: string;
  name: string;
  repository: string;
  baseBranch: string;
  /** The branch the workflow works on; `code60/workflow-<id>` when absent. */
  branch?: string;
  /** Minutes of running time for the whole workflow; absent for no limit. */
  workflowTimeoutMinutes?: number;
  provider: string;
  tasks: WorkflowDraft["tasks"];
  repairs: number;
  retries: number;
  autoApprove: boolean;
  /** Who verifies and coordinates, and how many tasks run at once, as saved with the job. */
  roles?: WorkflowRoleSettings;
  /** The template the scheduled job's tasks were filled in from, as saved with the job. */
  template?: WorkflowDraft["template"];
  origin: WorkflowOrigin;
}

/** Human-approved ordered workflows running natively in-process through Code60's ACP agents. */
export class DesktopWorkflows {
  readonly root: string;
  private engine: WorkflowEngine | undefined;
  private unwatchEngine: (() => void) | undefined;
  private readonly workflowObservers = new Map<string, Set<(snapshot: WorkflowSnapshot) => void>>();
  private readonly globalObservers = new Set<
    (recordId: string, snapshot: WorkflowSnapshot) => void
  >();
  private choices = new Map<string, Choice>();
  private approvals = new Map<string, Approval>();
  private forms = new Map<string, number>();
  private drafts = new Map<
    string,
    { requestId: string; abort: AbortController; done: Promise<unknown> }
  >();
  private entries: WorkflowRecord[] = [];
  /** The last written copy of each record, by workflow id. */
  private saved = new Map<string, WorkflowRecord>();
  /** Records that failed their check on save and are held at their saved copy. */
  private problems = new Map<string, WorkflowRecordProblem>();
  /** How many save passes have started, and the pass in which each record last failed. */
  private passes = 0;
  private refused = new Map<string, { pass: number; issue: string }>();
  private readonly problemObservers = new Set<
    (workflowId: string, problem: WorkflowRecordProblem | null) => void
  >();
  private previous: unknown;
  private loading: Promise<void> | undefined;
  private release: (() => Promise<void>) | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private saveChain: Promise<unknown> = Promise.resolve();
  private queuedActions = 0;
  private pendingDrafts = 0;
  private generation = 0;
  private closed = false;
  private startup = new AbortController();
  private provider = "";
  private readonly templates: WorkflowTemplateStore;

  constructor(
    env: Readonly<NodeJS.ProcessEnv>,
    private readonly deps: CoreDeps,
    private readonly pick: () => Promise<string | null>,
    private readonly generate: (input: string, signal: AbortSignal) => Promise<WorkflowDraftReply>,
    private readonly providers: WorkflowProviderPorts,
    private readonly codebaseTools?: {
      sessionResources(repository: string): SessionResourceFactory | undefined;
      trackRepository?(repository: string): void;
    },
    /** Asks the person to confirm deleting the named template. */
    private readonly confirmTemplateDelete?: (name: string) => Promise<boolean>,
  ) {
    this.root = code60Paths(env).workflows;
    this.templates = new WorkflowTemplateStore(join(this.root, "templates.json"));
  }

  /** Worktrees currently owned by workflow records so maintenance never prunes them. */
  pinnedWorktrees(): string[] {
    return this.entries.map((entry) => entry.worktree).filter((p) => p.length > 0);
  }

  /** Number of workflow runs currently executing an agent task. */
  runningAgentCount(): number {
    let count = 0;
    for (const entry of this.entries) {
      if (entry.snapshot?.status === "running") count++;
    }
    return count;
  }

  private ensureEngine(): WorkflowEngine {
    if (!this.engine) {
      this.engine = new WorkflowEngine(
        join(this.root, "engine"),
        this.deps.agents,
        (providerId, cwd) => this.providers.resolve(providerId, cwd),
        (repository) => this.codebaseTools?.sessionResources(repository),
        {
          ...(this.deps.globalRules ? { globalRules: this.deps.globalRules } : {}),
          allowPermission: isBuiltinCodebaseSearchPermission,
          git: this.deps.git,
          // A failed import or save is reported; the old store is never dropped silently.
          warn: (message) => process.emitWarning(message, { code: "CODE60_WORKFLOWS" }),
        },
      );
      this.unwatchEngine = this.engine.onRunChange((snapshot) => {
        this.handleEngineSnapshot(snapshot);
      });
    }
    return this.engine;
  }

  /** The engine once its saved workflows are loaded. */
  private async loadedEngine(): Promise<WorkflowEngine> {
    const engine = this.ensureEngine();
    await engine.ready;
    return engine;
  }

  private notifyWorkflowObservers(recordId: string, snapshot: WorkflowSnapshot) {
    const scoped = this.workflowObservers.get(recordId);
    if (scoped) {
      for (const listener of scoped) {
        try {
          listener(snapshot);
        } catch {
          /* Observer failures must not disrupt workflow execution. */
        }
      }
    }
    for (const listener of this.globalObservers) {
      try {
        listener(recordId, snapshot);
      } catch {
        /* Observer failures must not disrupt workflow execution. */
      }
    }
  }

  private handleEngineSnapshot(snapshot: WorkflowSnapshot) {
    const record = this.entries.find((entry) => entry.snapshot?.runId === snapshot.runId);
    if (!record) return;
    try {
      this.snapshot(record, snapshot);
      if (
        record.stopPending &&
        ["completed", "failed", "cancelled"].includes(record.snapshot?.status ?? "")
      ) {
        delete record.stopPending;
      }
    } catch {
      /* Preserve existing record if snapshot validation rejects an inconsistent frame. */
    }
    if (!this.closed && this.release) {
      void this.save().catch(() => {});
    }
    this.notifyWorkflowObservers(record.id, snapshot);
  }

  private async syncActiveFromEngine(): Promise<void> {
    if (!this.engine) return;
    let dirty = false;
    for (const entry of this.entries) {
      if (!entry.snapshot || ended(entry)) continue;
      try {
        const latest = this.engine.status(entry.snapshot.runId);
        if (
          latest.eventCursor > entry.snapshot.eventCursor ||
          latest.status !== entry.snapshot.status
        ) {
          this.snapshot(entry, latest);
          if (
            entry.stopPending &&
            ["completed", "failed", "cancelled"].includes(entry.snapshot.status)
          ) {
            delete entry.stopPending;
          }
          dirty = true;
        }
      } catch {
        /* Retain last saved snapshot if engine lookup fails. */
      }
    }
    if (dirty && this.release) await this.save();
  }

  /** Resumes persisted unfinished workflows on startup without creating workflows/ on fresh installs. */
  async reconcileOnStartup(): Promise<void> {
    if (this.closed) return;
    const registryExists = await lstat(join(this.root, "registry.json"))
      .then(() => true)
      .catch((error: unknown) => {
        if (fileCode(error) === "ENOENT") return false;
        throw error;
      });
    if (!registryExists) return;
    await this.queueAction(async () => {
      if (this.closed) return;
      await this.load(true);
      await this.syncActiveFromEngine();
    });
  }

  observeWorkflow(workflowId: string, listener: (snapshot: WorkflowSnapshot) => void): () => void {
    let set = this.workflowObservers.get(workflowId);
    if (!set) {
      set = new Set();
      this.workflowObservers.set(workflowId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) this.workflowObservers.delete(workflowId);
    };
  }

  subscribeChanges(listener: (recordId: string, snapshot: WorkflowSnapshot) => void): () => void {
    this.globalObservers.add(listener);
    return () => {
      this.globalObservers.delete(listener);
    };
  }

  /**
   * Tells the listener once when a workflow's record cannot be saved, and once with `null`
   * when that record next saves.
   */
  subscribeRecordProblems(
    listener: (workflowId: string, problem: WorkflowRecordProblem | null) => void,
  ): () => void {
    this.problemObservers.add(listener);
    return () => {
      this.problemObservers.delete(listener);
    };
  }

  /** The workflow records that could not be saved and are held at their last saved copy. */
  recordProblems(): WorkflowRecordProblem[] {
    return [...this.problems.values()].map((problem) => ({ ...problem }));
  }

  private notifyProblemObservers(workflowId: string, problem: WorkflowRecordProblem | null) {
    for (const listener of this.problemObservers) {
      try {
        listener(workflowId, problem ? { ...problem } : null);
      } catch {
        /* Observer failures must not disrupt saving. */
      }
    }
  }

  workflowName(recordId: string): string | undefined {
    return this.entries.find((entry) => entry.id === recordId)?.name;
  }

  async hasActiveWorkflowForRepository(repositoryPath: string): Promise<boolean> {
    if (this.closed) return false;
    await this.load();
    await this.syncActiveFromEngine();
    let identity: string;
    try {
      identity = await workflowDirectoryIdentity(await realpath(repositoryPath));
    } catch {
      return false;
    }
    return this.entries.some((record) => record.repositoryIdentity === identity && !ended(record));
  }

  async startScheduled(input: ScheduledWorkflowStartInput): Promise<WorkflowRecord> {
    if (this.closed) throw new Error("Workflows is closing");
    return this.queueAction(async () => {
      if (this.closed) throw new Error("Workflows is closing");
      await this.load();
      await this.syncActiveFromEngine();
      if (this.entries.length >= WORKFLOW_HISTORY_LIMIT)
        throw new Error("Workflow history limit reached");
      const path = await realpath(input.repository);
      const repo = await this.deps.git.repoInfo(path);
      if (repo.topLevel !== path) throw new Error("Choose the repository root");
      const repoIdentity = await workflowDirectoryIdentity(path);
      const gitIdentity = await workflowDirectoryIdentity(repo.commonDir);
      if (
        this.entries.some((record) => record.repositoryIdentity === repoIdentity && !ended(record))
      )
        throw new WorkflowCheckoutBusyError();
      const baseline = await this.deps.git.resolveCommit(path, `refs/heads/${input.baseBranch}`);
      this.providers.resolve(input.provider, path);
      const staged = isStagedWorkflow(input.tasks);
      const roles = workflowRoleSettings(staged, input.provider, input.roles ?? {});
      // Every role's provider must be ready before any state is created.
      for (const role of workflowRoleProviders(workflowRolePlan(staged, input.provider, roles)))
        this.providers.resolve(role, path);
      const definition: Omit<WorkflowDraft, "repositoryToken"> = {
        name: input.name,
        provider: input.provider,
        tasks: structuredClone(input.tasks),
        repairs: input.repairs,
        retries: input.retries,
        autoApprove: input.autoApprove,
        ...(input.workflowTimeoutMinutes
          ? { workflowTimeoutMinutes: input.workflowTimeoutMinutes }
          : {}),
        ...roles,
        ...(input.template ? { template: structuredClone(input.template) } : {}),
      };
      const record: WorkflowRecord = {
        id: input.workflowId,
        name: input.name,
        repository: path,
        repositoryIdentity: repoIdentity,
        repositoryGitIdentity: gitIdentity,
        definition,
        baseBranch: input.baseBranch,
        origin: structuredClone(input.origin),
        worktree: join(`${path}.worktrees`, `workflow-${input.workflowId}`),
        worktreeIdentity: "",
        branch: input.branch ?? `code60/workflow-${input.workflowId}`,
        baseline,
        key: randomUUID(),
        createdAt: new Date().toISOString(),
        state: "preparing",
      };
      this.entries.push(record);
      await this.save(record.id);
      try {
        await mkdir(dirname(record.worktree), { recursive: true });
        await this.deps.git.addWorktree(
          {
            repoDir: record.repository,
            path: record.worktree,
            branch: record.branch,
            base: record.baseline,
          },
          this.startup.signal,
        );
        record.worktreeIdentity = await workflowDirectoryIdentity(record.worktree);
        record.state = "starting";
        await this.save(record.id);
      } catch {
        record.state = "preparation_failed";
        await this.save(record.id);
        throw new Error(
          "Worktree preparation failed before workflow dispatch. Evidence and any partial worktree were retained.",
        );
      }
      const submitted = await this.submit(record);
      if (submitted.snapshot) this.notifyWorkflowObservers(submitted.id, submitted.snapshot);
      return submitted;
    });
  }

  async readScheduledState(
    workflowId: string,
    options: { live?: boolean } = {},
  ): Promise<WorkflowRecord | null> {
    if (this.closed) return null;
    const live = options.live ?? true;
    return this.queueAction(async () => {
      if (this.closed) return null;
      await this.load(live);
      const record = this.entries.find((entry) => entry.id === workflowId);
      if (!record) return null;
      if (live && record.snapshot && !ended(record)) {
        try {
          await this.target(record);
          const latest = (await this.loadedEngine()).status(record.snapshot.runId);
          this.snapshot(record, latest);
          await this.save(record.id);
        } catch {
          /* Preserve last known persisted state when inspection cannot read live status. */
        }
      }
      return structuredClone(record);
    });
  }

  async cancelScheduled(workflowId: string): Promise<WorkflowRecord | null> {
    if (this.closed) return null;
    return this.queueAction(async () => {
      if (this.closed) return null;
      await this.load();
      const record = this.entries.find((entry) => entry.id === workflowId);
      if (!record || !record.snapshot || ended(record))
        return record ? structuredClone(record) : null;
      if (!record.stopPending) {
        record.stopPending = true;
        await this.save(record.id);
      }
      const nextSnapshot = await (await this.loadedEngine()).cancel(record.snapshot.runId);
      this.snapshot(record, nextSnapshot);
      if (["cancelled", "completed", "failed"].includes(record.snapshot.status))
        delete record.stopPending;
      await this.save(record.id);
      this.notifyWorkflowObservers(record.id, record.snapshot);
      return structuredClone(record);
    });
  }

  /**
   * Factory (KB-ARCH-019): commits what an ended workflow left in its worktree, without hooks or
   * signing, and returns the tip of its branch. A plain workflow does not commit by itself.
   */
  async commitScheduled(workflowId: string, message: string): Promise<string> {
    await this.load();
    const record = this.entries.find((entry) => entry.id === workflowId);
    if (!record || !ended(record)) throw new Error("The workflow has not ended");
    await this.target(record);
    if (!this.deps.git.commitWorktree) throw new Error("This build of Code60 cannot commit");
    return this.deps.git.commitWorktree(record.worktree, record.branch, message);
  }

  /**
   * Factory: removes the worktree and the local branch of every ended build of one task, once its
   * work is merged. A worktree that changed hands since the build is left alone. Returns how many
   * were removed.
   */
  async removeScheduled(taskId: string): Promise<number> {
    await this.load();
    let removed = 0;
    for (const record of this.entries) {
      if (record.origin?.kind !== "factory" || record.origin.taskId !== taskId || !ended(record))
        continue;
      try {
        await this.target(record);
        await this.deps.git.removeWorktree(record.repository, record.worktree, record.branch);
        removed++;
      } catch {
        /* Already gone, or no longer the build's own: nothing here is the Factory's to remove. */
      }
    }
    return removed;
  }

  /**
   * Factory: everything the workflow `workflowId` holds against the commit the workflow `from`
   * started at, and the commit it is at. `from` is the first build; `workflowId` is that build or
   * its latest repair.
   */
  async readScheduledDiffFrom(
    workflowId: string,
    from: string,
    limit: number,
  ): Promise<{ text: string; truncated: boolean; head: string; branch: string }> {
    await this.load();
    const record = this.entries.find((entry) => entry.id === workflowId);
    const first = this.entries.find((entry) => entry.id === from);
    if (!record || !first) throw new Error("Unknown workflow");
    await this.target(record);
    const text = await this.deps.git.diff(record.worktree, first.baseline);
    return {
      text: text.slice(0, limit),
      truncated: text.length > limit,
      head: await this.deps.git.resolveCommit(record.worktree, "HEAD"),
      branch: record.branch,
    };
  }

  /** Every path `commit` changes against the commit the workflow `from` started at. */
  async readScheduledPathsFrom(
    workflowId: string,
    from: string,
    commit: string,
  ): Promise<string[]> {
    await this.load();
    const record = this.entries.find((entry) => entry.id === workflowId);
    const first = this.entries.find((entry) => entry.id === from);
    if (!record || !first) throw new Error("Unknown workflow");
    await this.target(record);
    if (!this.deps.git.changedPaths) throw new Error("This Git cannot list changed paths");
    return this.deps.git.changedPaths(
      record.worktree,
      await this.deps.git.resolveCommit(record.worktree, first.baseline),
      commit,
    );
  }

  async readScheduledDiff(
    workflowId: string,
  ): Promise<{ runId: string; text: string; truncated: boolean }> {
    await this.load();
    const record = this.entries.find((entry) => entry.id === workflowId);
    if (!record) throw new Error("Unknown workflow");
    await this.target(record);
    const text = await this.deps.git.diff(record.worktree, record.baseline);
    return {
      runId: record.snapshot?.runId ?? record.id,
      text: text.slice(0, 48_000),
      truncated: text.length > 48_000,
    };
  }

  observeProvider(identity: string) {
    if (this.provider !== identity) {
      this.provider = identity;
      this.cancelDrafts();
    }
  }

  private cancelDrafts() {
    for (const draft of this.drafts.values()) draft.abort.abort();
  }

  async reset() {
    this.generation++;
    this.choices.clear();
    this.approvals.clear();
    this.forms.clear();
    this.cancelDrafts();
    await Promise.all([...this.drafts.values()].map((draft) => draft.done.catch(() => {})));
  }

  async close() {
    this.closed = true;
    this.startup.abort();
    await this.reset();
    await this.queue.catch(() => {});
    await this.loading?.catch(() => {});
    this.unwatchEngine?.();
    this.unwatchEngine = undefined;
    this.workflowObservers.clear();
    this.globalObservers.clear();
    await this.syncActiveFromEngine().catch(() => {});
    await this.engine?.close().catch(() => {});
    this.engine = undefined;
    await this.saveChain.catch(() => {});
    await this.release?.();
    this.release = undefined;
  }

  private queueAction<T>(operation: () => Promise<T>) {
    this.queuedActions++;
    const result = this.queue.then(operation).finally(() => {
      this.queuedActions--;
    });
    this.queue = result.catch(() => {});
    return result;
  }

  private async load(reconcileEngine = true) {
    this.loading ??= (async () => {
      this.release = await lockPrivateState(this.root);
      try {
        const raw = await readPrivateJson(join(this.root, "registry.json"), maximum).catch(
          (error) => {
            if (fileCode(error) === "ENOENT") return undefined;
            throw error;
          },
        );
        if (raw !== undefined) {
          this.entries = structuredClone(registrySchema.parse(raw).entries) as WorkflowRecord[];
          if (new Set(this.entries.map((entry) => entry.id)).size !== this.entries.length)
            throw new Error("Duplicate workflow registry identities");
          this.saved = new Map(this.entries.map((entry) => [entry.id, structuredClone(entry)]));
          this.previous = raw;
        }
      } catch (error) {
        await this.release?.();
        this.release = undefined;
        throw error;
      }
    })();
    await this.loading;
    // Reconcile any active or paused workflows saved on run records once callers allow live engine startup.
    if (
      reconcileEngine &&
      !this.engine &&
      this.entries.some((entry) => entry.snapshot && !ended(entry))
    ) {
      this.ensureEngine();
    }
  }

  /**
   * Writes the registry one record at a time. A record that fails its check is written as its
   * last saved copy (or left out when it was never saved), is put back to that copy in memory,
   * and is reported once; every other record is still saved. Throws only when `changed`, the
   * record the caller just changed, is the one that failed, or when the write itself fails.
   */
  private async save(changed?: string) {
    // A save queued earlier (the engine listener's) may meet the caller's change first and undo
    // it; the caller is still told, so it never carries on with a change that was not kept.
    const since = this.passes;
    const write = this.saveChain.then(async () => {
      const pass = ++this.passes;
      const written: WorkflowRecord[] = [];
      const valid = new Map<string, WorkflowRecord>();
      const failed: { entry: WorkflowRecord; issue: string }[] = [];
      for (const entry of this.entries) {
        const parsed = recordSchema.safeParse(entry);
        if (parsed.success) {
          const copy = JSON.parse(JSON.stringify(parsed.data)) as WorkflowRecord;
          valid.set(entry.id, copy);
          written.push(copy);
          continue;
        }
        failed.push({ entry, issue: firstIssue(parsed.error) });
        const last = this.saved.get(entry.id);
        if (last) written.push(last);
      }
      // The failed change does not stay in memory, whether or not the write below succeeds.
      const raised: WorkflowRecordProblem[] = [];
      for (const { entry, issue } of failed) {
        this.refused.set(entry.id, { pass, issue });
        const last = this.saved.get(entry.id);
        if (!last) {
          // Never saved: there is no copy to go back to and nothing on disk to link to.
          this.entries = this.entries.filter((candidate) => candidate !== entry);
          continue;
        }
        // In place: callers and the engine listener hold this object.
        for (const key of Object.keys(entry))
          delete (entry as unknown as Record<string, unknown>)[key];
        Object.assign(entry, structuredClone(last));
        const problem = { workflowId: entry.id, issue };
        if (!this.problems.has(entry.id)) raised.push(problem);
        this.problems.set(entry.id, problem);
      }
      for (const problem of raised) this.notifyProblemObservers(problem.workflowId, problem);
      const mine = changed === undefined ? undefined : this.refused.get(changed);
      const own = mine && mine.pass > since ? mine.issue : undefined;
      if (written.length > WORKFLOW_HISTORY_LIMIT)
        throw new Error("Workflow history limit reached");
      const normalized = { format: 2 as const, entries: written };
      await writePrivateJson(join(this.root, "registry.json"), normalized, this.previous, maximum);
      this.previous = normalized;
      for (const [id, copy] of valid) {
        // A record held at its saved copy has not saved again until a new version is written.
        if (this.problems.has(id) && JSON.stringify(copy) !== JSON.stringify(this.saved.get(id))) {
          this.problems.delete(id);
          this.notifyProblemObservers(id, null);
        }
        this.saved.set(id, copy);
      }
      for (const id of [...this.saved.keys()]) {
        if (valid.has(id) || failed.some(({ entry }) => entry.id === id)) continue;
        this.saved.delete(id);
        this.refused.delete(id);
        if (this.problems.delete(id)) this.notifyProblemObservers(id, null);
      }
      if (own !== undefined) throw new Error(workflowRecordProblemNote(own));
    });
    this.saveChain = write.catch(() => {});
    await write;
  }

  private form(formId: string, revision: number) {
    if (this.forms.size >= 32 && !this.forms.has(formId))
      throw new Error("Too many open workflow forms");
    const current = this.forms.get(formId) ?? -1;
    if (current > revision) throw new Error("Workflow form changed");
    this.forms.set(formId, revision);
  }

  private choice(token: string, formId: string) {
    const choice = this.choices.get(token);
    if (!choice || choice.formId !== formId || choice.expires < Date.now())
      throw new Error("Choose the workflow repository again");
    return choice;
  }

  private async identity(choice: Choice) {
    const repo = await this.deps.git.repoInfo(choice.path);
    if ((await workflowDirectoryIdentity(repo.commonDir)) !== choice.gitIdentity)
      throw new Error("Workflow Git repository identity changed");
    if ((await workflowDirectoryIdentity(choice.path)) !== choice.identity)
      throw new Error("Workflow repository changed");
  }

  /** Offer a verified repository to one form as an opaque, expiring choice. */
  private offer(formId: string, path: string, identity: string, gitIdentity: string) {
    this.drafts.get(formId)?.abort.abort();
    for (const [key, choice] of this.choices)
      if (choice.formId === formId || choice.expires < Date.now()) this.choices.delete(key);
    if (this.choices.size >= 32) throw new Error("Too many repository choices");
    const token = randomUUID();
    this.choices.set(token, {
      path,
      identity,
      gitIdentity,
      formId,
      expires: Date.now() + 60 * 60_000,
    });
    const busy = this.entries.some(
      (record) => record.repositoryIdentity === identity && !ended(record),
    );
    return { token, label: path, ...(busy ? { busy } : {}) };
  }

  private async templateAction(
    request: Extract<
      WorkflowRequest,
      { action: "templates" | "saveTemplate" | "deleteTemplate" | "templateRepository" }
    >,
    generation: number,
  ): Promise<unknown> {
    await this.templates.load();
    if (request.action === "templates") return { templates: this.templates.list() };
    if (request.action === "saveTemplate")
      return this.templates.save(request.id, request.revision, request.template);
    if (request.action === "deleteTemplate") {
      const target = this.templates.named(request.id, request.revision);
      if (!this.confirmTemplateDelete) throw new Error("Confirmation is unavailable");
      const confirmed = await this.confirmTemplateDelete(target.name);
      if (generation !== this.generation || this.closed) throw new Error("Workflow view changed");
      if (!confirmed) return false;
      await this.templates.remove(request.id, request.revision);
      return true;
    }
    // Reuse the last repository only while it is still the same directory and Git repository.
    const remembered = this.templates.repository(request.templateId);
    if (!remembered) return null;
    try {
      const path = await realpath(remembered.path);
      const repo = await this.deps.git.repoInfo(path);
      if (
        path !== remembered.path ||
        repo.topLevel !== path ||
        (await workflowDirectoryIdentity(path)) !== remembered.identity ||
        (await workflowDirectoryIdentity(repo.commonDir)) !== remembered.gitIdentity
      )
        return null;
      await this.deps.git.resolveCommit(path, "HEAD");
    } catch {
      return null;
    }
    return this.offer(request.formId, remembered.path, remembered.identity, remembered.gitIdentity);
  }

  private record(id: string) {
    const record = this.entries.find((entry) => entry.id === id);
    if (!record) throw new Error("Unknown workflow");
    return record;
  }

  private async target(record: WorkflowRecord) {
    if ((await workflowDirectoryIdentity(record.repository)) !== record.repositoryIdentity)
      throw new Error("Source repository identity changed");
    if (
      !record.worktreeIdentity ||
      (await workflowDirectoryIdentity(record.worktree)) !== record.worktreeIdentity
    )
      throw new Error(
        "Execution worktree identity changed; preserve evidence and recover manually",
      );
    const repo = await this.deps.git.repoInfo(record.worktree);
    if (
      repo.topLevel !== record.worktree ||
      (await workflowDirectoryIdentity(repo.commonDir)) !== record.repositoryGitIdentity
    )
      throw new Error("Execution worktree changed");
    const inventory = await this.deps.git.listWorktrees(record.repository, { sizes: false });
    if (
      !inventory.some((entry) => entry.path === record.worktree && entry.branch === record.branch)
    )
      throw new Error("Execution branch changed");
  }

  private snapshot(record: WorkflowRecord, raw: unknown) {
    const snapshot = workflowSnapshotSchema.parse(raw);
    const terminal = ["completed", "failed", "cancelled"].includes(snapshot.status);
    if (
      terminal !== (snapshot.activeTaskIndex === null) ||
      snapshot.accepted.length > snapshot.tasks.length ||
      (snapshot.status === "completed" && snapshot.accepted.length !== snapshot.tasks.length) ||
      snapshot.accepted.some((accepted, index) =>
        // The tasks of one stage are accepted in the order they finish, not in plan order.
        isStagedWorkflow(record.definition.tasks)
          ? !snapshot.tasks.some((task) => task.name === accepted.name && task.state === "accepted")
          : accepted.name !== record.definition.tasks[index]?.name ||
            snapshot.tasks[index]?.state !== "accepted",
      )
    )
      throw new Error("Workflow acceptance snapshot is inconsistent");
    if (record.snapshot && record.snapshot.runId !== snapshot.runId)
      throw new Error("Workflow response identity changed");
    if (
      snapshot.tasks.length !== record.definition.tasks.length ||
      snapshot.tasks.some(
        (task, index) => task.index !== index || task.name !== record.definition.tasks[index]?.name,
      ) ||
      (snapshot.activeTaskIndex !== null && snapshot.activeTaskIndex >= snapshot.tasks.length)
    )
      throw new Error("Workflow task snapshot does not match the approved definition");
    if (!record.snapshot || snapshot.eventCursor >= record.snapshot.eventCursor) {
      record.snapshot = snapshot;
      record.updatedAt = new Date().toISOString();
      record.state = "submitted";
    }
  }

  private async submit(record: WorkflowRecord) {
    await this.target(record);
    this.codebaseTools?.trackRepository?.(record.repository);
    const providerId = record.definition.provider ?? this.providers.list().defaultProvider;
    if (!providerId) {
      throw new WorkflowProviderError("Connect a verified provider first.");
    }
    const staged = isStagedWorkflow(record.definition.tasks);
    const roles = workflowRolePlan(staged, providerId, record.definition);
    try {
      const result = await this.ensureEngine().start({
        repository: record.worktree,
        provider: providerId,
        tasks: record.definition.tasks,
        confirmed: true,
        idempotencyKey: record.key,
        repairs: record.definition.repairs,
        retries: record.definition.retries,
        autoApprove: record.definition.autoApprove,
        // No person watches a Factory build: an ask it may not allow is denied (SEC-2.3.3).
        ...(record.origin?.kind === "factory" ? { unattended: true } : {}),
        turnTimeoutMinutes: record.definition.turnTimeoutMinutes ?? 0,
        workflowTimeoutMinutes: record.definition.workflowTimeoutMinutes ?? 0,
        // A plan with stages merges its lanes into the workflow's own branch (KB-ARCH-017).
        // A coordinating agent takes part in it, in that branch's checkout (section 2.6),
        // unless the person turned it off.
        ...(staged ? { integrationBranch: record.branch } : {}),
        ...(roles.coordinator ? { coordinator: true } : {}),
        ...(roles.agents ? { agents: roles.agents } : {}),
        ...(roles.maxParallel === undefined ? {} : { maxParallel: roles.maxParallel }),
      });
      this.snapshot(record, result);
      await this.save(record.id);
      return structuredClone(record);
    } catch (error) {
      if (error instanceof WorkflowProviderError) {
        record.state = "uncertain";
        await this.save(record.id);
        throw error;
      }
      record.state = "uncertain";
      await this.save(record.id);
      throw new Error(
        "Workflow start is unconfirmed. Keep this worktree and recover the same request; do not create a duplicate.",
      );
    }
  }

  async request(value: unknown): Promise<unknown> {
    const request = parseWorkflowRequest(value);
    if (this.closed) throw new Error("Workflows is closing");
    if (request.action === "disposeForm") {
      const draft = this.drafts.get(request.formId);
      draft?.abort.abort();
      this.forms.delete(request.formId);
      for (const [key, choice] of this.choices)
        if (choice.formId === request.formId) this.choices.delete(key);
      for (const [key, approval] of this.approvals)
        if (approval.formId === request.formId) this.approvals.delete(key);
      await draft?.done.catch(() => {});
      return null;
    }
    if (request.action === "cancelDraft") {
      const draft = this.drafts.get(request.formId);
      if (draft && (!request.requestId || draft.requestId === request.requestId)) {
        draft.abort.abort();
        await draft.done.catch(() => {});
      }
      return null;
    }
    if (request.action === "invalidate") {
      this.form(request.formId, request.revision);
      this.drafts.get(request.formId)?.abort.abort();
      for (const [key, approval] of this.approvals)
        if (approval.formId === request.formId && approval.revision !== request.revision)
          this.approvals.delete(key);
      return null;
    }
    if (request.action === "draft") {
      this.pendingDrafts++;
      try {
        return await this.draft(request);
      } finally {
        this.pendingDrafts--;
      }
    }
    if (request.action === "list") {
      await this.load();
      await this.syncActiveFromEngine();
      const { providers, defaultProvider } = this.providers.list();
      const response: WorkflowList = {
        entries: structuredClone(this.entries),
        providers,
        defaultProvider,
      };
      return response;
    }
    const generation = this.generation;
    const run = this.queueAction(async () => {
      if (generation !== this.generation || this.closed) throw new Error("Workflow view changed");
      await this.load();
      return this.handle(request, generation);
    });
    return run;
  }

  private async handle(
    request: Exclude<
      WorkflowRequest,
      { action: "draft" | "invalidate" | "cancelDraft" | "disposeForm" | "list" }
    >,
    generation: number,
  ): Promise<unknown> {
    if (
      request.action === "templates" ||
      request.action === "saveTemplate" ||
      request.action === "deleteTemplate" ||
      request.action === "templateRepository"
    )
      return this.templateAction(request, generation);
    if (request.action === "pickRepository") {
      const selected = await this.pick();
      if (generation !== this.generation) throw new Error("Workflow view changed");
      if (!selected) return null;
      const path = await realpath(selected);
      const repo = await this.deps.git.repoInfo(path);
      if (repo.topLevel !== path) throw new Error("Choose the repository root");
      await this.deps.git.resolveCommit(path, "HEAD");
      const identity = await workflowDirectoryIdentity(path);
      const gitIdentity = await workflowDirectoryIdentity(repo.commonDir);
      return this.offer(request.formId, path, identity, gitIdentity);
    }
    if (request.action === "review") {
      this.form(request.formId, request.revision);
      if (JSON.stringify(request.draft).length > 1_000_000)
        throw new Error("Workflow definition exceeds its limit");
      const choice = this.choice(request.draft.repositoryToken, request.formId);
      await this.identity(choice);
      const providerId = request.draft.provider ?? this.providers.list().defaultProvider;
      if (!providerId) throw new Error("Connect a verified provider first");
      this.providers.resolve(providerId, choice.path);
      // Keep only the role settings that apply to this plan, and check every provider they name.
      const {
        agents: _agents,
        coordinator: _coordinator,
        maxParallel: _limit,
        ...rest
      } = request.draft;
      const staged = isStagedWorkflow(request.draft.tasks);
      const roles = workflowRoleSettings(staged, providerId, request.draft);
      for (const role of workflowRoleProviders(workflowRolePlan(staged, providerId, roles)))
        this.providers.resolve(role, choice.path);
      const normalizedDraft: WorkflowDraft = { ...rest, provider: providerId, ...roles };
      if (normalizedDraft.template) {
        // Provenance is evidence: an unreadable template store only marks it unverified.
        const claimed = normalizedDraft.template;
        normalizedDraft.template = await this.templates
          .load()
          .then(() => this.templates.verify(claimed, normalizedDraft.tasks))
          .catch(() => ({ ...claimed, modified: true }));
      }
      for (const [key, approval] of this.approvals)
        if (approval.formId === request.formId || approval.expires < Date.now())
          this.approvals.delete(key);
      const approvalId = randomUUID();
      this.approvals.set(approvalId, {
        draft: structuredClone(normalizedDraft),
        choice,
        formId: request.formId,
        revision: request.revision,
        expires: Date.now() + 10 * 60_000,
      });
      return { approvalId, repository: choice.path, draft: normalizedDraft };
    }
    if (request.action === "start") {
      const approval = this.approvals.get(request.approvalId);
      if (
        !approval ||
        approval.expires < Date.now() ||
        approval.formId !== request.formId ||
        approval.revision !== request.revision ||
        this.forms.get(request.formId) !== request.revision
      )
        throw new Error("Workflow changed. Review it again before starting.");
      if (approval.recordId) return structuredClone(this.record(approval.recordId));
      await this.syncActiveFromEngine();
      await this.identity(approval.choice);
      if (this.entries.length >= WORKFLOW_HISTORY_LIMIT)
        throw new Error("Workflow history limit reached");
      if (
        this.entries.some(
          (record) => record.repositoryIdentity === approval.choice.identity && !ended(record),
        )
      )
        throw new Error("A workflow is already active or uncertain for this checkout");
      const id = randomUUID();
      const { repositoryToken: _token, ...definition } = approval.draft;
      const record: WorkflowRecord = {
        id,
        name: definition.name,
        repository: approval.choice.path,
        repositoryIdentity: approval.choice.identity,
        repositoryGitIdentity: approval.choice.gitIdentity,
        definition,
        worktree: join(`${approval.choice.path}.worktrees`, `workflow-${id}`),
        worktreeIdentity: "",
        branch: `code60/workflow-${id}`,
        baseline: "0".repeat(40),
        key: randomUUID(),
        createdAt: new Date().toISOString(),
        state: "preparing",
      };
      this.entries.push(record);
      approval.recordId = id;
      try {
        await this.save(record.id);
      } catch (error) {
        // A record that was refused is gone; the approval can be used again.
        if (!this.entries.includes(record)) delete approval.recordId;
        throw error;
      }
      try {
        const tasks = this.deps.git.tasks;
        if (!tasks) throw new Error("Current-file snapshots are unavailable");
        record.baseline = await tasks.snapshot(record.repository, {}, this.startup.signal);
        await this.identity(approval.choice);
        await mkdir(dirname(record.worktree), { recursive: true });
        await this.deps.git.addWorktree(
          {
            repoDir: record.repository,
            path: record.worktree,
            branch: record.branch,
            base: record.baseline,
          },
          this.startup.signal,
        );
        record.worktreeIdentity = await workflowDirectoryIdentity(record.worktree);
        record.state = "starting";
        await this.save(record.id);
      } catch {
        record.state = "preparation_failed";
        await this.save(record.id);
        throw new Error(
          "Worktree preparation failed before workflow dispatch. Evidence and any partial worktree were retained.",
        );
      }
      const submitted = await this.submit(record);
      if (definition.template) {
        // Remembering where the template ran is a convenience; it never fails a started run.
        const { path, identity, gitIdentity } = approval.choice;
        await this.templates
          .load()
          .then(() =>
            this.templates.remember(definition.template?.templateId ?? "", {
              path,
              identity,
              gitIdentity,
            }),
          )
          .catch(() => {});
      }
      return submitted;
    }

    const record = this.record(request.id);
    if (request.action === "recover") {
      if (record.snapshot || !["starting", "uncertain"].includes(record.state))
        throw new Error("Only an unconfirmed dispatch can be recovered");
      return this.submit(record);
    }
    if (request.action === "read") {
      // The note is on the workflow until its record next saves, and on the read that saves it,
      // so a problem that clears at once is still shown there.
      const held = () => {
        const problem = this.problems.get(record.id);
        return problem ? { note: workflowRecordProblemNote(problem.issue) } : {};
      };
      const before = held();
      if (!record.snapshot) {
        const res: WorkflowRead = { record: structuredClone(record), ...before };
        return res;
      }
      try {
        await this.target(record);
        const latest = (await this.loadedEngine()).status(record.snapshot.runId);
        this.snapshot(record, latest);
        await this.save(record.id);
        const res: WorkflowRead = { record: structuredClone(record), ...before, ...held() };
        return res;
      } catch (error) {
        const res: WorkflowRead = {
          record: structuredClone(record),
          ...before,
          ...held(),
          error: error instanceof Error ? error.message : String(error),
        };
        return res;
      }
    }
    if (!record.snapshot) throw new Error("Recover the workflow start first");
    await this.target(record);
    const engine = await this.loadedEngine();
    const runId = record.snapshot.runId;
    if (request.action === "events") {
      const page = workflowEventsSchema.parse({
        events: await engine.events(runId, request.after),
      });
      let sequence = request.after;
      for (const event of page.events) {
        if (event.sequence <= sequence) throw new Error("Invalid workflow event ordering");
        sequence = event.sequence;
        const detail = JSON.stringify(event.detail);
        if (detail.length > 32_768)
          event.detail = { excerpt: detail.slice(0, 32_000), incomplete: true };
      }
      return page;
    }
    if (request.action === "diff") {
      const page = workflowDiffSchema.parse(engine.diff(runId, request.offset));
      if (
        (page.nextOffset !== null && page.nextOffset <= request.offset) ||
        Buffer.from(page.content, "base64").toString("base64") !== page.content
      )
        throw new Error("Invalid accepted diff page");
      return page;
    }
    if (record.stopPending && request.action !== "cancel")
      throw new Error("Stop acknowledgement is pending");
    if (request.action === "cancel" && !record.stopPending) {
      record.stopPending = true;
      await this.save(record.id);
    }
    let nextSnapshot: unknown;
    switch (request.action) {
      case "pause":
        nextSnapshot = await engine.pause(runId);
        break;
      case "resume":
        nextSnapshot = engine.resume(runId);
        break;
      case "cancel":
        nextSnapshot = await engine.cancel(runId);
        break;
      case "answer":
        nextSnapshot = engine.answer(runId, request.questionId, request.answer);
        break;
      case "message":
        nextSnapshot = engine.message(runId, request.message, request.task);
        break;
    }
    this.snapshot(record, nextSnapshot);
    if (
      request.action === "cancel" &&
      ["cancelled", "completed", "failed"].includes(record.snapshot.status)
    )
      delete record.stopPending;
    await this.save(record.id);
    if (record.snapshot) this.notifyWorkflowObservers(record.id, record.snapshot);
    return structuredClone(record);
  }

  private async draft(request: Extract<WorkflowRequest, { action: "draft" }>) {
    this.form(request.formId, request.revision);
    const previous = this.drafts.get(request.formId);
    previous?.abort.abort();
    await previous?.done.catch(() => {});
    this.form(request.formId, request.revision);
    const abort = new AbortController();
    const generation = this.generation;
    const provider = this.provider;
    const choice = request.repositoryToken
      ? this.choice(request.repositoryToken, request.formId)
      : undefined;
    const operation = async () => {
      if (choice) await this.identity(choice);
      const context = choice ? await workflowContext(choice.path) : null;
      const result = await this.generate(
        JSON.stringify({
          fields: request.fields,
          conversation: request.messages,
          repository: context,
        }),
        abort.signal,
      );
      abort.signal.throwIfAborted();
      if (choice) {
        await this.identity(choice);
        if (this.choices.get(request.repositoryToken ?? "") !== choice)
          throw new Error("Repository changed");
      }
      if (
        generation !== this.generation ||
        provider !== this.provider ||
        this.forms.get(request.formId) !== request.revision
      )
        throw new Error("Workflow draft is stale");
      return workflowDraftReplySchema.parse(result);
    };
    const task = { requestId: request.requestId, abort, done: Promise.resolve<unknown>(null) };
    task.done = operation().finally(() => {
      if (this.drafts.get(request.formId) === task) this.drafts.delete(request.formId);
    });
    this.drafts.set(request.formId, task);
    return task.done;
  }
}
