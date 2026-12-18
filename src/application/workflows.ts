import { randomUUID } from "node:crypto";
import { lstat, mkdir, realpath, statfs } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import {
  branchNameSchema,
  completeStagedTasks,
  isStagedWorkflow,
  parseWorkflowRequest,
  planExtension,
  type WorkflowActor,
  type WorkflowDraft,
  type WorkflowDraftDefinition,
  type WorkflowDraftRecord,
  type WorkflowDraftReply,
  type WorkflowList,
  type WorkflowOrigin,
  type WorkflowProviderOption,
  type WorkflowRead,
  type WorkflowRecord,
  type WorkflowRequest,
  type WorkflowRoleSettings,
  type WorkflowSnapshot,
  workflowActions,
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
  type DeliveryOffer,
  type OwnFile,
  type SessionResourceFactory,
  traced,
  type WorkflowChatCoordinator,
  type WorkflowChatDecision,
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
import { WorkflowDraftRevisionError, WorkflowDraftStore } from "./workflow-drafts.js";
import { WorkflowTemplateStore } from "./workflow-templates.js";

const maximum = 16 * 1024 * 1024;
const WORKFLOW_HISTORY_LIMIT = 1000;
/** Forms tracked at once; past this the least recently used idle form is evicted. */
const WORKFLOW_FORM_LIMIT = 32;
/** Evicted form ids remembered so their late requests are refused; the oldest are forgotten first. */
const EVICTED_FORM_MEMORY = 1024;
/** Hands one decision of a Factory build to the chat of the spec it builds. */
export type SpecCoordinator = (
  target: { repository: string; specId: string; workflowId: string },
  decision: WorkflowChatDecision,
) => Promise<unknown>;

const recordSchema = z.strictObject({
  stopPending: z.boolean().optional(),
  id: z.uuid(),
  name: z.string().max(160),
  repository: z.string().max(32_768),
  worktree: z.string().max(32_768),
  // A workflow's own branch, or the branch of the task a Factory builds.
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
/** The registry file around its records; each record is then checked on its own. */
const registryEnvelopeSchema = z.strictObject({
  format: z.literal(2),
  entries: z.array(z.unknown()).max(WORKFLOW_HISTORY_LIMIT),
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

/** The issue reported for a saved record that still fails its check when the registry loads. */
const unreadableRecordIssue = (issue: string) => `the saved record cannot be read (${issue})`;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A raw saved record with a missing id or lane filled in on its staged tasks, as older versions
 * wrote a repair task with a stage only. Anything else comes back as it was.
 */
const completeSavedRecord = (raw: unknown): unknown => {
  if (!isObject(raw) || !isObject(raw.definition)) return raw;
  const tasks = raw.definition.tasks;
  if (!Array.isArray(tasks) || !tasks.every(isObject)) return raw;
  try {
    return { ...raw, definition: { ...raw.definition, tasks: completeStagedTasks(tasks) } };
  } catch {
    return raw;
  }
};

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

/** The project a `projectRepository` request names: a known project's stored ID. */
export type WorkflowProjectRequest = Omit<
  Extract<WorkflowRequest, { action: "projectRepository" }>,
  "action" | "formId"
>;

export class WorkflowCheckoutBusyError extends Error {
  constructor() {
    super("A workflow is already active or uncertain for this checkout");
    this.name = "WorkflowCheckoutBusyError";
  }
}

/** A chat's change to a draft: create one without `draftId`, or replace one at its revision. */
export interface WorkflowDraftSave {
  draftId?: string;
  revision?: number;
  definition: WorkflowDraftDefinition;
  baseBranch?: string;
}

/** What a chat may do to a started Workflow, as the player's controls do. */
export type WorkflowControlRequest =
  | { action: "pause"; at?: "now" | "turnEnd" }
  | { action: "resume" }
  | { action: "stop" }
  | { action: "steer"; message: string; task?: number }
  | { action: "answer"; questionId: string; answer: string; choice?: string };

/** Free disk space a workflow needs before it starts: its worktree, then its agents' work. */
export const WORKFLOW_FREE_BYTES = 2n * 1024n * 1024n * 1024n;

/** Free bytes on the disk that holds `path`; undefined when the disk cannot say. */
const freeDiskBytes = (path: string): Promise<bigint | undefined> =>
  statfs(path, { bigint: true }).then(
    (disk) => disk.bavail * disk.bsize,
    () => undefined,
  );

/** At most this many Factory builds of one repository may be live at once. */
const WORKFLOW_REPOSITORY_LIMIT = 5;

/** Refused because the Workflow or draft is in another project; nothing was changed. */
const OTHER_PROJECT = "This Workflow belongs to another project.";

export interface ScheduledWorkflowStartInput {
  workflowId: string;
  name: string;
  repository: string;
  baseBranch: string;
  /** The branch the workflow works on; `code60/workflow-<id>` when absent. */
  branch?: string;
  /**
   * The exact commit to start from, in place of the local `baseBranch`: the Factory's fetch of
   * GitHub's base branch, made immediately before (SEC-4.5.17). A full hash already in the
   * project's objects; only backend callers set it.
   */
  baseCommit?: string;
  /** Minutes of running time for the whole workflow; absent for no limit. */
  workflowTimeoutMinutes?: number;
  provider: string;
  tasks: WorkflowDraft["tasks"];
  repairs: number;
  retries: number;
  autoApprove: boolean;
  /** Ask the person at every reached limit instead of letting the run decide. */
  askAtLimits?: boolean;
  /** Minutes one agent turn may run; absent for no limit. */
  turnTimeoutMinutes?: number;
  /** Who verifies and coordinates, and how many tasks run at once, as saved with the job. */
  roles?: WorkflowRoleSettings;
  /** The template the scheduled job's tasks were filled in from, as saved with the job. */
  template?: WorkflowDraft["template"];
  origin: WorkflowOrigin;
  /**
   * Factory builds only: how many Factory workflows of this repository may be live at once,
   * this one included. Any other live workflow of the repository still refuses the start, and
   * every other start keeps a repository to one live workflow.
   */
  concurrent?: number;
  /**
   * Factory builds only: the Factory workflows of this repository that still take one of its
   * `concurrent` places, as the Factory counts them: those of specs it builds, reviews or repairs.
   * A spec past them, such as one at its merge or deploy waiting on a question, takes none, though
   * its workflow is still live. Absent, every live Factory workflow of the repository counts.
   */
  holding?: readonly string[];
  /**
   * Check commands a person saved (the Factory's check command), which the engine runs itself
   * after a verifier accepts. Only backend callers set this, never from a plan or an agent; the
   * engine keeps it in its run record.
   */
  trustedChecks?: readonly string[];
}

/** Human-approved ordered workflows running natively in-process through Code60's ACP agents. */
export class DesktopWorkflows {
  readonly root: string;
  private engine: WorkflowEngine | undefined;
  /** Trusted check commands of starts not yet confirmed by the engine, by workflow ID. */
  private readonly trustedChecks = new Map<string, readonly string[]>();
  private unwatchEngine: (() => void) | undefined;
  private readonly workflowObservers = new Map<string, Set<(snapshot: WorkflowSnapshot) => void>>();
  private readonly globalObservers = new Set<
    (recordId: string, snapshot: WorkflowSnapshot) => void
  >();
  private choices = new Map<string, Choice>();
  private approvals = new Map<string, Approval>();
  /** Open forms and their revisions, least recently used first. */
  private forms = new Map<string, number>();
  /** Forms evicted to make room, oldest first, so a late request is refused rather than reopened. */
  private evictedForms = new Set<string>();
  /** Forms whose repository is a project's, fixed for the life of the form (a spec's plan). */
  private pinnedForms = new Set<string>();
  private drafts = new Map<
    string,
    { requestId: string; abort: AbortController; done: Promise<unknown> }
  >();
  private entries: WorkflowRecord[] = [];
  /** The last written copy of each record, by workflow id. */
  private saved = new Map<string, WorkflowRecord>();
  /** Records that failed their check on save and are held at their saved copy. */
  private problems = new Map<string, WorkflowRecordProblem>();
  /**
   * Saved records that failed their check on load. They are never run or changed, and each is
   * written back as it was found, at the place it was found.
   */
  private unreadable: { id: string; index: number; raw: unknown; issue: string }[] = [];
  /** How many save passes have started, and the pass in which each record last failed. */
  private passes = 0;
  private refused = new Map<string, { pass: number; issue: string }>();
  private readonly problemObservers = new Set<
    (workflowId: string, problem: WorkflowRecordProblem | null) => void
  >();
  private previous: unknown;
  private loading: Promise<void> | undefined;
  private release: (() => Promise<void>) | undefined;
  /** Records whose run's state was refused or unreadable, with why; see `lost`. */
  private readonly outOfSync = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  private saveChain: Promise<unknown> = Promise.resolve();
  private queuedActions = 0;
  private pendingDrafts = 0;
  private generation = 0;
  private closed = false;
  private startup = new AbortController();
  private provider = "";
  private readonly templates: WorkflowTemplateStore;
  private readonly draftStore: WorkflowDraftStore;
  /** Hands a Factory build's decision to its spec's chat; absent until the host attaches it. */
  private specCoordinator: SpecCoordinator | undefined;

  constructor(
    private readonly env: Readonly<NodeJS.ProcessEnv>,
    private readonly deps: CoreDeps,
    private readonly pick: () => Promise<string | null>,
    private readonly generate: (
      input: string,
      signal: AbortSignal,
      repository?: string,
    ) => Promise<WorkflowDraftReply>,
    private readonly providers: WorkflowProviderPorts,
    private readonly codebaseTools?: {
      sessionResources(repository: string): SessionResourceFactory | undefined;
      trackRepository?(repository: string): void;
    },
    /** Asks the person to confirm deleting the named template. */
    private readonly confirmTemplateDelete?: (name: string) => Promise<boolean>,
    /** The canonical folder of the project a request names, checked by the application host. */
    private readonly projectFolder?: (project: WorkflowProjectRequest) => string,
    /** Asks the person to confirm deleting the named draft. */
    private readonly confirmDraftDelete?: (name: string) => Promise<boolean>,
    /** Free bytes on the disk that holds a folder; undefined when unknown. */
    private readonly freeBytes: (path: string) => Promise<bigint | undefined> = freeDiskBytes,
  ) {
    this.root = code60Paths(env).workflows;
    this.templates = new WorkflowTemplateStore(join(this.root, "templates.json"));
    this.draftStore = new WorkflowDraftStore(join(this.root, "drafts.json"));
  }

  /**
   * Checked before a workflow gets a record or a worktree: a start the disk cannot hold is
   * refused while nothing is lost. A disk that cannot say how full it is does not block a start.
   */
  private async preflight(repository: string, live = 0): Promise<void> {
    const free = await this.freeBytes(repository);
    // Each live workflow of the repository is still growing into the same disk.
    const needed = WORKFLOW_FREE_BYTES * BigInt(live + 1);
    if (free !== undefined && free < needed)
      throw new Error(
        `Less than ${2 * (live + 1)} GB of disk space is free where this workflow would work${
          live > 0
            ? `, with ${live} other ${live === 1 ? "workflow" : "workflows"} of it running`
            : ""
        }. Free some space, then start it again.`,
      );
  }

  /**
   * The live workflows of a repository a start or repair must count, or undefined when they
   * refuse it: a repository runs one workflow at a time, except Factory builds, which run side
   * by side up to `concurrent` while no other kind of workflow is live there. Of the live Factory
   * workflows only those in `holding`, when given, take a place: the Factory decides which of its
   * specs still build. Every live one is returned, since each still takes room on disk.
   */
  private repositoryRoom(
    identity: string,
    factory: boolean,
    concurrent: number | undefined,
    except?: WorkflowRecord,
    holding?: readonly string[],
  ): WorkflowRecord[] | undefined {
    const live = this.entries.filter(
      (record) => record !== except && record.repositoryIdentity === identity && !ended(record),
    );
    if (live.some((record) => record.origin?.kind !== "factory")) return undefined;
    const limit = factory
      ? Math.min(Math.max(Math.trunc(concurrent ?? 1), 1), WORKFLOW_REPOSITORY_LIMIT)
      : 1;
    const taken = factory && holding ? live.filter((record) => holding.includes(record.id)) : live;
    if (taken.length >= limit) return undefined;
    return live;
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
          env: this.env,
          git: this.deps.git,
          ...(this.deps.workflowChecks ? { runCheck: this.deps.workflowChecks } : {}),
          coordinatorChat: (runId) => this.coordinatorChat(runId),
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

  /**
   * The host's spec chats, which coordinate Factory builds in place of the engine's own
   * coordinator session (SEC-2.3.3).
   */
  attachSpecCoordinator(coordinator: SpecCoordinator): void {
    this.specCoordinator = coordinator;
  }

  /** A Factory build's coordinator: its spec's chat, once the host has attached the spec chats. */
  private coordinatorChat(runId: string): WorkflowChatCoordinator | undefined {
    const coordinator = this.specCoordinator;
    const record = this.entries.find((entry) => entry.snapshot?.runId === runId);
    if (!coordinator || record?.origin?.kind !== "factory") return undefined;
    const target = {
      repository: record.repository,
      specId: record.origin.specId,
      workflowId: record.id,
    };
    return (decision) => coordinator(target, decision);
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

  /**
   * Remembers that the record of `record` no longer follows its run: the engine's state was
   * refused or could not be read. The record keeps what it last held, which may say "running"
   * for a run that waits on a person, so this is never silent: it is reported once, and
   * `readScheduledHealth` tells the Factory, which stops a build it cannot follow.
   */
  private lost(record: WorkflowRecord, error: unknown) {
    if (this.outOfSync.has(record.id)) return;
    const reason = error instanceof Error ? error.message : String(error);
    this.outOfSync.set(record.id, reason);
    process.emitWarning(
      `Workflow ${record.id} no longer follows its run: ${reason.slice(0, 300)}`,
      { code: "CODE60_WORKFLOWS" },
    );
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
    } catch (error) {
      // The record keeps what it held; the refusal is reported and remembered.
      this.lost(record, error);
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
      // A start the last process left unconfirmed is sent again under its own key, so the
      // engine answers with the same run when it did start. A refusal leaves it for Recover.
      for (const record of this.entries)
        if (!record.snapshot && ["starting", "uncertain"].includes(record.state))
          await this.submit(record).catch(() => {});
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
    const record = this.entries.find((entry) => entry.id === recordId);
    if (record) return record.name;
    const raw = this.unreadable.find((entry) => entry.id === recordId)?.raw;
    return isObject(raw) && typeof raw.name === "string" && raw.name
      ? raw.name.slice(0, 160)
      : undefined;
  }

  workflowIds(): string[] {
    return this.entries.map((entry) => entry.id);
  }

  /** What started a workflow (a schedule, the Factory, a chat), when that was recorded. */
  workflowOrigin(recordId: string): WorkflowOrigin | undefined {
    return this.entries.find((entry) => entry.id === recordId)?.origin;
  }

  /** The last snapshot saved for a workflow, or undefined when it has none or is gone. */
  workflowSnapshot(recordId: string): WorkflowSnapshot | undefined {
    return this.entries.find((entry) => entry.id === recordId)?.snapshot;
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
      if (this.entries.length + this.unreadable.length >= WORKFLOW_HISTORY_LIMIT)
        throw new Error("Workflow history limit reached");
      const path = await realpath(input.repository);
      const repo = await this.deps.git.repoInfo(path);
      if (repo.topLevel !== path) throw new Error("Choose the repository root");
      const repoIdentity = await workflowDirectoryIdentity(path);
      const gitIdentity = await workflowDirectoryIdentity(repo.commonDir);
      const live = this.repositoryRoom(
        repoIdentity,
        input.origin.kind === "factory",
        input.concurrent,
        undefined,
        input.holding,
      );
      if (!live) throw new WorkflowCheckoutBusyError();
      await this.preflight(path, live.length);
      const baseline = await this.scheduledBaseline(path, input.baseBranch, input.baseCommit);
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
        ...(input.askAtLimits ? { askAtLimits: true } : {}),
        ...(input.turnTimeoutMinutes ? { turnTimeoutMinutes: input.turnTimeoutMinutes } : {}),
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
      if (input.trustedChecks?.length) this.trustedChecks.set(record.id, [...input.trustedChecks]);
      try {
        const submitted = await this.submit(record);
        if (submitted.snapshot) this.notifyWorkflowObservers(submitted.id, submitted.snapshot);
        return submitted;
      } finally {
        // Once the engine holds the run, its record keeps the list.
        this.trustedChecks.delete(record.id);
      }
    });
  }

  /** The commit a scheduled workflow starts from: see `ScheduledWorkflowStartInput`. */
  private async scheduledBaseline(
    path: string,
    baseBranch: string,
    commit?: string,
  ): Promise<string> {
    if (commit === undefined) return this.deps.git.resolveCommit(path, `refs/heads/${baseBranch}`);
    if (!/^[a-f0-9]{40,64}$/.test(commit)) throw new Error("The base commit is not a full hash.");
    const found = await this.deps.git.resolveCommit(path, commit).catch(() => undefined);
    if (found !== commit) throw new Error("The base commit is not in this repository.");
    return commit;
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
        } catch (error) {
          // The record keeps what it last saved; the failure is reported and remembered.
          this.lost(record, error);
        }
      }
      return structuredClone(record);
    });
  }

  /**
   * Factory: whether the record of `workflowId` still follows its run, and since when nothing
   * about it changed. Reads the run first, as `readScheduledState` does. Null for no record.
   */
  async readScheduledHealth(
    workflowId: string,
  ): Promise<{ quietSince: string; outOfSync: boolean } | null> {
    const record = await this.readScheduledState(workflowId);
    if (!record) return null;
    return {
      quietSince: record.updatedAt ?? record.createdAt,
      outOfSync: this.outOfSync.has(record.id),
    };
  }

  /** Factory: each recorded workflow a Factory started, with the spec it builds. Never throws. */
  async factorySpecWorkflows(): Promise<{ workflowId: string; specId: string }[]> {
    if (this.closed) return [];
    return this.queueAction(async () => {
      if (this.closed) return [];
      await this.load(false);
      return this.entries.flatMap((entry) =>
        entry.origin?.kind === "factory"
          ? [{ workflowId: entry.id, specId: entry.origin.specId }]
          : [],
      );
    }).catch(() => []);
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
   * Factory: gives a completed build more tasks, worked on in the same run and worktree: the
   * repair of what a review found. Refused while another kind of workflow uses the repository, or
   * `concurrent` other Factory builds of it already take a place (`holding`, as for a start).
   */
  async extendScheduled(
    workflowId: string,
    tasks: WorkflowDraft["tasks"],
    concurrent?: number,
    holding?: readonly string[],
  ): Promise<WorkflowRecord> {
    return this.queueAction(async () => {
      await this.load();
      const record = this.entries.find((entry) => entry.id === workflowId);
      if (!record?.snapshot || record.snapshot.status !== "completed")
        throw new Error("The workflow has not completed");
      if (
        !this.repositoryRoom(
          record.repositoryIdentity,
          record.origin?.kind === "factory",
          concurrent,
          record,
          holding,
        )
      )
        throw new WorkflowCheckoutBusyError();
      await this.target(record);
      const runId = record.snapshot.runId;
      const engine = await this.loadedEngine();
      // Placed once, so the record and the run hold the same ids, stages and lanes.
      const placed = planExtension(record.definition.tasks, tasks);
      const previous = record.definition.tasks;
      const extended = recordSchema.safeParse({
        ...record,
        definition: { ...record.definition, tasks: [...previous, ...placed] },
      });
      if (!extended.success) throw new Error(workflowRecordProblemNote(firstIssue(extended.error)));
      // Saved before the run is given the tasks: a repair never runs without a record of it.
      // Changed in place, because the engine listener holds this record.
      record.definition.tasks = [...previous, ...placed];
      try {
        await this.save(record.id);
      } catch (error) {
        record.definition.tasks = previous;
        throw error;
      }
      let next: WorkflowSnapshot;
      try {
        next = engine.extend(runId, placed);
      } catch (error) {
        // The run refused the tasks: no saved record may describe a repair that is not running.
        // The run's own refusal is what the caller hears, also when this save fails too.
        record.definition.tasks = previous;
        await this.save(record.id).catch(() => {});
        throw error;
      }
      this.snapshot(record, next);
      await this.save();
      this.notifyWorkflowObservers(record.id, next);
      return structuredClone(record);
    });
  }

  /** Factory: records a step taken with a build's finished work on its workflow. */
  async reportScheduled(workflowId: string, stage: string, note: string): Promise<void> {
    await this.queueAction(async () => {
      await this.load();
      const record = this.entries.find((entry) => entry.id === workflowId);
      if (!record?.snapshot) return;
      const next = (await this.loadedEngine()).deliveryReport(record.snapshot.runId, stage, note);
      this.snapshot(record, next);
      await this.save();
      this.notifyWorkflowObservers(record.id, next);
    });
  }

  /**
   * Factory: a step taken with a completed build's work stopped. The run decides whether it is
   * taken again (`continue`) or waits with a question for the person (`asked`); `unavailable`
   * when there is no completed run to decide.
   */
  async stoppedScheduled(
    workflowId: string,
    stage: string,
    reason: string,
    offer?: DeliveryOffer,
  ): Promise<"continue" | "asked" | "unavailable"> {
    const runId = await this.queueAction(async () => {
      await this.load();
      const record = this.entries.find((entry) => entry.id === workflowId);
      const status = record?.snapshot?.status;
      // A run that already waits with this question is asked again, and says so.
      return record?.snapshot && (status === "completed" || status === "paused")
        ? record.snapshot.runId
        : undefined;
    });
    if (runId === undefined) return "unavailable";
    let decided: "continue" | "asked";
    try {
      // Outside the queue: the run may ask its coordinator, which takes a turn of a model.
      decided = await (await this.loadedEngine()).deliveryStopped(runId, stage, reason, offer);
    } catch {
      return "unavailable";
    }
    await this.queueAction(async () => {
      const record = this.entries.find((entry) => entry.id === workflowId);
      if (!record?.snapshot) return;
      const next = (await this.loadedEngine()).status(runId);
      this.snapshot(record, next);
      await this.save();
      this.notifyWorkflowObservers(record.id, next);
    });
    return decided;
  }

  /**
   * Factory: what a person answered to the build's last question about a stopped step, its
   * choice and note; undefined while it waits, before any answer, or without a record. Rejects
   * when the engine cannot read the run just now.
   */
  async deliveryAnswerScheduled(
    workflowId: string,
  ): Promise<{ choice?: string; note?: string } | undefined> {
    await this.load();
    const runId = this.entries.find((entry) => entry.id === workflowId)?.snapshot?.runId;
    if (runId === undefined) return undefined;
    return (await this.loadedEngine()).deliveryAnswer(runId);
  }

  /**
   * Factory: commits what an ended workflow left in its worktree, without hooks or
   * signing, and returns the tip of its branch. A plain workflow does not commit by itself.
   * `file` is written first, in place of whatever the workflow left at its path.
   */
  async commitScheduled(workflowId: string, message: string, file?: OwnFile): Promise<string> {
    await this.load();
    const record = this.entries.find((entry) => entry.id === workflowId);
    if (!record || !ended(record)) throw new Error("The workflow has not ended");
    await this.target(record);
    if (!this.deps.git.commitWorktree) throw new Error("This build of Code60 cannot commit");
    return this.deps.git.commitWorktree(
      record.worktree,
      record.branch,
      traced(message, record.id),
      file,
    );
  }

  /** Factory: whether Git's ignore rules in `repository` keep `path` out of a build's commit. */
  async ignoredScheduled(repository: string, path: string): Promise<boolean> {
    return (await this.deps.git.ignored?.(repository, path)) ?? false;
  }

  /**
   * Factory: merges the commit `base` of the base branch into a completed build's branch, in its
   * worktree, after committing what the build left there (SEC-4.5.17). Files Git could not
   * combine are committed with their conflicts and listed, for a repair to resolve. `file` is
   * Code60's own: it is written again and committed after the merge, so it is never listed.
   */
  async mergeScheduledBase(
    workflowId: string,
    base: string,
    file?: OwnFile,
  ): Promise<{ commit: string; merged: boolean; conflicts: string[] }> {
    await this.load();
    const record = this.entries.find((entry) => entry.id === workflowId);
    if (!record || record.snapshot?.status !== "completed")
      throw new Error("The workflow has not completed");
    await this.target(record);
    const { commitWorktree, mergeFactoryBase } = this.deps.git;
    if (!commitWorktree || !mergeFactoryBase) throw new Error("This build of Code60 cannot merge");
    await commitWorktree(record.worktree, record.branch, "Work left before the base update");
    const merged = await mergeFactoryBase(record.worktree, record.branch, base);
    if (!file) return merged;
    const commit = await commitWorktree(
      record.worktree,
      record.branch,
      traced("Write the spec file again after the base update", record.id),
      file,
    );
    return { ...merged, commit, conflicts: merged.conflicts.filter((path) => path !== file.path) };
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
    base?: string,
    exclude?: readonly string[],
    /** Unchanged lines to show around each change, given up when the diff passes `limit` with them. */
    context?: number,
  ): Promise<{ text: string; truncated: boolean; head: string; branch: string }> {
    await this.load();
    const record = this.entries.find((entry) => entry.id === workflowId);
    const first = this.entries.find((entry) => entry.id === from);
    if (!record || !first) throw new Error("Unknown workflow");
    await this.target(record);
    // After a base update the branch holds the base branch too: compare against what was merged.
    const read = (lines?: number) =>
      this.deps.git.diff(record.worktree, base ?? first.baseline, undefined, exclude, lines);
    let text = await read(context);
    if (context !== undefined && text.length > limit) text = await read();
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
    base?: string,
  ): Promise<string[]> {
    await this.load();
    const record = this.entries.find((entry) => entry.id === workflowId);
    const first = this.entries.find((entry) => entry.id === from);
    if (!record || !first) throw new Error("Unknown workflow");
    await this.target(record);
    if (!this.deps.git.changedPaths) throw new Error("This Git cannot list changed paths");
    return this.deps.git.changedPaths(
      record.worktree,
      await this.deps.git.resolveCommit(record.worktree, base ?? first.baseline),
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
    this.evictedForms.clear();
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
          const entries: WorkflowRecord[] = [];
          const unreadable: typeof this.unreadable = [];
          registryEnvelopeSchema.parse(raw).entries.forEach((saved, index) => {
            // Older versions saved a repair task with a stage but no id or lane.
            const parsed = recordSchema.safeParse(completeSavedRecord(saved));
            if (parsed.success) {
              entries.push(structuredClone(parsed.data) as WorkflowRecord);
              return;
            }
            unreadable.push({ id: "", index, raw: saved, issue: firstIssue(parsed.error) });
          });
          const ids = new Set(entries.map((entry) => entry.id));
          if (ids.size !== entries.length)
            throw new Error("Duplicate workflow registry identities");
          for (const entry of unreadable) {
            // Reported under its own id when it has one that no other record uses.
            const own = isObject(entry.raw) ? z.uuid().safeParse(entry.raw.id) : undefined;
            entry.id = own?.success && !ids.has(own.data) ? own.data : randomUUID();
            ids.add(entry.id);
          }
          this.entries = entries;
          this.unreadable = unreadable;
          this.saved = new Map(entries.map((entry) => [entry.id, structuredClone(entry)]));
          this.previous = raw;
          // One record that cannot be read is reported like one that cannot be saved; the
          // others load and run as usual.
          for (const { id, issue } of unreadable) {
            const problem = { workflowId: id, issue: unreadableRecordIssue(issue) };
            this.problems.set(id, problem);
            this.notifyProblemObservers(id, problem);
          }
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
      // A record that could not be read on load goes back as it was found.
      for (const { index, raw } of this.unreadable)
        written.splice(Math.min(index, written.length), 0, raw as WorkflowRecord);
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
    this.refuseEvicted(formId);
    const current = this.forms.get(formId);
    if (current === undefined && this.forms.size >= WORKFLOW_FORM_LIMIT) this.evictForm();
    if ((current ?? -1) > revision) throw new Error("Workflow form changed");
    // Re-inserting keeps the map in least recently used order.
    this.forms.delete(formId);
    this.forms.set(formId, revision);
  }

  /** A form that was evicted lost its choices and approvals; its page must reload it. */
  private refuseEvicted(formId: string) {
    if (this.evictedForms.has(formId)) throw new Error("Workflow form changed");
  }

  /** Make room by dropping the least recently used form that is not pinned and has no draft running. */
  private evictForm() {
    for (const formId of this.forms.keys()) {
      if (this.pinnedForms.has(formId) || this.drafts.has(formId)) continue;
      this.releaseForm(formId);
      this.evictedForms.add(formId);
      for (const oldest of this.evictedForms) {
        if (this.evictedForms.size <= EVICTED_FORM_MEMORY) break;
        this.evictedForms.delete(oldest);
      }
      return;
    }
    throw new Error("Too many open workflow forms");
  }

  /** Forget a form with its pin, choices and approvals, and abort its draft. */
  private releaseForm(formId: string) {
    const draft = this.drafts.get(formId);
    draft?.abort.abort();
    this.forms.delete(formId);
    this.pinnedForms.delete(formId);
    for (const [key, choice] of this.choices)
      if (choice.formId === formId) this.choices.delete(key);
    for (const [key, approval] of this.approvals)
      if (approval.formId === formId) this.approvals.delete(key);
    return draft;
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

  /** Verify that a folder is a Git repository root with a commit, then offer it to the form. */
  private async offerFolder(formId: string, folder: string, notRoot: string) {
    const path = await realpath(folder);
    const repo = await this.deps.git.repoInfo(path);
    if (repo.topLevel !== path) throw new Error(notRoot);
    await this.deps.git.resolveCommit(path, "HEAD");
    const identity = await workflowDirectoryIdentity(path);
    const gitIdentity = await workflowDirectoryIdentity(repo.commonDir);
    return this.offer(formId, path, identity, gitIdentity);
  }

  /** Offer a verified repository to one form as an opaque, expiring choice. */
  private offer(formId: string, path: string, identity: string, gitIdentity: string) {
    this.refuseEvicted(formId);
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
    if (!record) {
      const held = this.unreadable.find((entry) => entry.id === id);
      if (held) throw new Error(`This workflow's record cannot be read: ${held.issue}`);
      throw new Error("Unknown workflow");
    }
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
      // A read that finds nothing new leaves `updatedAt` alone: it is when the run last moved.
      const moved =
        !record.snapshot ||
        snapshot.eventCursor > record.snapshot.eventCursor ||
        snapshot.status !== record.snapshot.status;
      record.snapshot = snapshot;
      if (moved) record.updatedAt = new Date().toISOString();
      record.state = "submitted";
    }
    this.outOfSync.delete(record.id);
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
      const result = await this.ensureEngine().start(
        {
          repository: record.worktree,
          provider: providerId,
          tasks: record.definition.tasks,
          confirmed: true,
          idempotencyKey: record.key,
          repairs: record.definition.repairs,
          retries: record.definition.retries,
          autoApprove: record.definition.autoApprove,
          ...(record.definition.askAtLimits ? { askAtLimits: true } : {}),
          // No person watches a Factory build: an ask it may not allow is denied (SEC-2.3.3).
          ...(record.origin?.kind === "factory" ? { unattended: true } : {}),
          turnTimeoutMinutes: record.definition.turnTimeoutMinutes ?? 0,
          workflowTimeoutMinutes: record.definition.workflowTimeoutMinutes ?? 0,
          // A plan with stages merges its lanes into the workflow's own branch.
          // A coordinating agent takes part in it, in that branch's checkout (section 2.6),
          // unless the person turned it off.
          ...(staged ? { integrationBranch: record.branch } : {}),
          ...(roles.coordinator ? { coordinator: true } : {}),
          ...(roles.agents ? { agents: roles.agents } : {}),
          ...(roles.maxParallel === undefined ? {} : { maxParallel: roles.maxParallel }),
        },
        {
          ...(record.origin ? { origin: record.origin } : {}),
          trustedChecks: this.trustedChecks.get(record.id) ?? [],
        },
      );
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

  /**
   * The checks the New workflow wizard's review runs (size, providers and the roles a plan has),
   * returning the definition with its provider and roles settled. Chat drafts use it too, so the
   * rules and limits stay identical (REQ-3.1).
   */
  private prepareDefinition<T extends WorkflowDraftDefinition>(draft: T, path: string): T {
    if (JSON.stringify(draft).length > 1_000_000)
      throw new Error("Workflow definition exceeds its limit");
    const providerId = draft.provider ?? this.providers.list().defaultProvider;
    if (!providerId) throw new Error("Connect a verified provider first");
    this.providers.resolve(providerId, path);
    // Keep only the role settings that apply to this plan, and check every provider they name.
    const { agents: _agents, coordinator: _coordinator, maxParallel: _limit, ...rest } = draft;
    const staged = isStagedWorkflow(draft.tasks);
    const roles = workflowRoleSettings(staged, providerId, draft);
    for (const role of workflowRoleProviders(workflowRolePlan(staged, providerId, roles)))
      this.providers.resolve(role, path);
    return { ...rest, provider: providerId, ...roles } as T;
  }

  /** Drops a draft once a Workflow started from it exists; its loss never fails the start. */
  private async removeStartedDraft(draftId: string, identity: string): Promise<void> {
    try {
      await this.draftStore.load();
      const draft = this.draftStore.get(draftId);
      if (draft && draft.repositoryIdentity === identity)
        await this.draftStore.remove(draftId, draft.revision);
    } catch {
      /* The Workflow started; a draft left behind can be deleted on the page. */
    }
  }

  /** The canonical folder and identity of a project folder, as Workflow records name it. */
  async projectIdentity(projectDir: string): Promise<{ path: string; identity: string }> {
    const path = await realpath(projectDir);
    return { path, identity: await workflowDirectoryIdentity(path) };
  }

  /** A chat's view of one project: its Workflows oldest first and its drafts newest first. */
  async projectWorkflows(
    identity: string,
  ): Promise<{ entries: WorkflowRecord[]; drafts: WorkflowDraftRecord[] }> {
    if (this.closed) throw new Error("Workflows is closing");
    return this.queueAction(async () => {
      await this.load();
      await this.syncActiveFromEngine();
      await this.draftStore.load();
      return {
        entries: structuredClone(
          this.entries.filter((record) => record.repositoryIdentity === identity),
        ),
        drafts: this.draftStore.list().filter((draft) => draft.repositoryIdentity === identity),
      };
    });
  }

  /** One Workflow of the project, with its latest state; refuses another project's. */
  async projectWorkflow(identity: string, id: string): Promise<WorkflowRecord> {
    const record = await this.readScheduledState(id);
    if (!record) throw new Error(await this.unknownId(id));
    if (record.repositoryIdentity !== identity) throw new Error(OTHER_PROJECT);
    return record;
  }

  /** One draft of the project; refuses another project's. */
  async projectDraft(identity: string, draftId: string): Promise<WorkflowDraftRecord> {
    if (this.closed) throw new Error("Workflows is closing");
    return this.queueAction(async () => {
      await this.load();
      return this.ownDraft(identity, draftId);
    });
  }

  /** A page of a project Workflow's activity after `after`, shortened as the player shows it. */
  async projectEvents(identity: string, id: string, after: number) {
    if (this.closed) throw new Error("Workflows is closing");
    return this.queueAction(async () => {
      await this.load();
      const record = this.entries.find((entry) => entry.id === id);
      if (!record) throw new Error(await this.unknownId(id));
      if (record.repositoryIdentity !== identity) throw new Error(OTHER_PROJECT);
      if (!record.snapshot) return { events: [] };
      await this.target(record);
      return this.eventPage(record.snapshot.runId, after);
    });
  }

  /** Up to 100 events after `after`, each detail over 32 KiB cut to an excerpt. */
  private async eventPage(runId: string, after: number) {
    const page = workflowEventsSchema.parse({
      events: await (await this.loadedEngine()).events(runId, after),
    });
    let sequence = after;
    for (const event of page.events) {
      if (event.sequence <= sequence) throw new Error("Invalid workflow event ordering");
      sequence = event.sequence;
      const detail = JSON.stringify(event.detail);
      if (detail.length > 32_768)
        event.detail = { excerpt: detail.slice(0, 32_000), incomplete: true };
    }
    return page;
  }

  /** Why an id names nothing the chat can change: a started Workflow, or nothing at all. */
  private async unknownId(id: string): Promise<string> {
    await this.draftStore.load().catch(() => {});
    return this.draftStore.get(id)
      ? "That id is a draft. Read it with draftId."
      : "Unknown Workflow or draft";
  }

  private ownDraft(identity: string, draftId: string): WorkflowDraftRecord {
    if (this.entries.some((record) => record.id === draftId))
      throw new Error("That Workflow has started. Read it with workflowId.");
    const draft = this.draftStore.get(draftId);
    if (!draft) throw new Error("Unknown Workflow draft");
    if (draft.repositoryIdentity !== identity) throw new Error(OTHER_PROJECT);
    return draft;
  }

  /**
   * A chat creates a draft in its project, or replaces one at its current revision, after the
   * wizard's own checks (REQ-3.1 to REQ-3.5). The base branch is the project folder's branch
   * unless the chat names one.
   */
  async saveDraft(
    projectDir: string,
    input: WorkflowDraftSave,
    actor: WorkflowActor,
  ): Promise<WorkflowDraftRecord> {
    if (this.closed) throw new Error("Workflows is closing");
    return this.queueAction(async () => {
      if (this.closed) throw new Error("Workflows is closing");
      await this.load();
      await this.draftStore.load();
      const { path, identity } = await this.projectIdentity(projectDir);
      if (input.draftId && this.entries.some((record) => record.id === input.draftId))
        throw new Error("Started Workflows can't be edited; steer it instead.");
      if (input.draftId) this.ownDraft(identity, input.draftId);
      const repo = await this.deps.git.repoInfo(path);
      if (repo.topLevel !== path)
        throw new Error("The project folder is not the root of a Git repository");
      const definition = this.prepareDefinition(input.definition, path);
      if (input.baseBranch)
        await this.deps.git.resolveCommit(path, `refs/heads/${input.baseBranch}`).catch(() => {
          throw new Error(`The branch ${input.baseBranch} does not exist in this project.`);
        });
      if (input.draftId)
        return this.draftStore.replace(
          input.draftId,
          input.revision ?? 0,
          { definition, ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}) },
          actor,
        );
      const baseBranch = input.baseBranch ?? (await this.currentBranch(path));
      return this.draftStore.create(
        { repository: path, repositoryIdentity: identity, definition, baseBranch },
        actor,
      );
    });
  }

  /** The branch a project folder has checked out, which a chat's Workflow starts from (REQ-3.3). */
  private async currentBranch(path: string): Promise<string> {
    const worktrees = await this.deps.git.listWorktrees(path, { sizes: false });
    const branch = worktrees.find((worktree) => worktree.path === path)?.branch;
    if (!branch)
      throw new Error("The project folder is not on a branch. Name the base branch to start from.");
    return branch.replace(/^refs\/heads\//, "");
  }

  /** A chat deletes an unstarted draft; a started Workflow is never deleted (REQ-5.1, REQ-5.2). */
  async deleteDraft(projectDir: string, draftId: string, revision: number): Promise<void> {
    if (this.closed) throw new Error("Workflows is closing");
    await this.queueAction(async () => {
      await this.load();
      await this.draftStore.load();
      if (this.entries.some((record) => record.id === draftId))
        throw new Error("Started Workflows can't be deleted.");
      const { identity } = await this.projectIdentity(projectDir);
      this.ownDraft(identity, draftId);
      await this.draftStore.remove(draftId, revision);
    });
  }

  /**
   * A chat starts a draft at its current revision: the wizard's checks run again, then the
   * Workflow starts through the same path Scheduled Jobs use, so one active Workflow per checkout
   * still holds (REQ-4.1, REQ-4.3). The draft is removed only once the Workflow started.
   */
  async startDraft(
    projectDir: string,
    draftId: string,
    revision: number,
    origin: Extract<WorkflowOrigin, { kind: "chat" }>,
  ): Promise<WorkflowRecord> {
    if (this.closed) throw new Error("Workflows is closing");
    const draft = await this.queueAction(async () => {
      await this.load();
      await this.draftStore.load();
      if (this.entries.some((record) => record.id === draftId))
        throw new Error("That Workflow has already started.");
      const { identity } = await this.projectIdentity(projectDir);
      const own = this.ownDraft(identity, draftId);
      if (own.revision !== revision) throw new WorkflowDraftRevisionError(own.revision);
      return own;
    });
    // Providers may have changed since the draft was saved.
    const definition = this.prepareDefinition(draft.definition, draft.repository);
    if (!definition.provider) throw new Error("Connect a verified provider first");
    const { agents, coordinator, maxParallel } = definition;
    const record = await this.startScheduled({
      workflowId: randomUUID(),
      name: definition.name,
      repository: draft.repository,
      baseBranch: draft.baseBranch ?? (await this.currentBranch(draft.repository)),
      provider: definition.provider,
      tasks: definition.tasks,
      repairs: definition.repairs,
      retries: definition.retries,
      autoApprove: definition.autoApprove,
      ...(definition.askAtLimits ? { askAtLimits: true } : {}),
      ...(definition.turnTimeoutMinutes
        ? { turnTimeoutMinutes: definition.turnTimeoutMinutes }
        : {}),
      ...(definition.workflowTimeoutMinutes
        ? { workflowTimeoutMinutes: definition.workflowTimeoutMinutes }
        : {}),
      roles: {
        ...(agents ? { agents } : {}),
        ...(coordinator === undefined ? {} : { coordinator }),
        ...(maxParallel === undefined ? {} : { maxParallel }),
      },
      origin,
    });
    await this.queueAction(async () => {
      await this.draftStore.load();
      const current = this.draftStore.get(draftId);
      if (current) await this.draftStore.remove(draftId, current.revision);
    }).catch(() => {
      /* The Workflow started; a draft left behind can be deleted on the page. */
    });
    return record;
  }

  /**
   * A chat pauses, resumes, stops, steers or answers a project Workflow, as the player's controls
   * do but without the page's view generation, so a page refresh cannot fail it. An action the
   * Workflow's state does not allow is refused before the engine is asked (REQ-4.4, REQ-4.6).
   */
  async control(
    identity: string,
    id: string,
    request: WorkflowControlRequest,
    actor: WorkflowActor,
  ): Promise<WorkflowRecord> {
    if (this.closed) throw new Error("Workflows is closing");
    return this.queueAction(async () => {
      if (this.closed) throw new Error("Workflows is closing");
      await this.load();
      const record = this.entries.find((entry) => entry.id === id);
      if (!record) throw new Error(await this.unknownId(id));
      if (record.repositoryIdentity !== identity) throw new Error(OTHER_PROJECT);
      if (record.snapshot && !ended(record)) {
        try {
          await this.target(record);
          this.snapshot(record, (await this.loadedEngine()).status(record.snapshot.runId));
        } catch {
          /* Decide on the last saved state; the engine call below reports a real problem. */
        }
      }
      const status = record.stopPending
        ? "stopping"
        : (record.snapshot?.status ?? record.state).replaceAll("_", " ");
      if (request.action === "answer") {
        const decision = record.snapshot?.decisions?.find((item) => item.id === request.questionId);
        // An older record does not say which kind a question is; treat it as a permission.
        // A stop question's choices are not a permission: assistants answer it (REQ-1.7).
        if (decision && decision.kind !== "question" && decision.kind !== "choice")
          throw new Error("Permission requests are answered by the person on the Workflows page.");
        if (!decision && !ended(record)) throw new Error("This question is no longer open.");
      }
      const allowed = workflowActions(record);
      if (!allowed.includes(request.action))
        throw new Error(`Can't ${request.action}: the Workflow is ${status}.`);
      if (!record.snapshot) throw new Error("Recover the workflow start first");
      await this.target(record);
      const engine = await this.loadedEngine();
      const runId = record.snapshot.runId;
      if (request.action === "stop" && !record.stopPending) {
        record.stopPending = true;
        await this.save();
      }
      let next: unknown;
      switch (request.action) {
        case "pause":
          if (request.at === "turnEnd") {
            // The pause lands when the running turn ends; the queue does not wait for it.
            void engine.pause(runId, { at: "turnEnd", actor }).catch(() => {});
            next = engine.status(runId);
          } else next = await engine.pause(runId, { at: "now", actor });
          break;
        case "resume":
          next = engine.resume(runId, actor);
          break;
        case "stop":
          next = await engine.cancel(runId, actor);
          break;
        case "steer":
          next = engine.message(runId, request.message, request.task, actor);
          break;
        case "answer":
          next = engine.answer(runId, request.questionId, request.answer, actor, request.choice);
          break;
      }
      this.snapshot(record, next);
      if (
        request.action === "stop" &&
        ["cancelled", "completed", "failed"].includes(record.snapshot.status)
      )
        delete record.stopPending;
      await this.save();
      this.notifyWorkflowObservers(record.id, record.snapshot);
      return structuredClone(record);
    });
  }

  async request(value: unknown): Promise<unknown> {
    const request = parseWorkflowRequest(value);
    if (this.closed) throw new Error("Workflows is closing");
    if (request.action === "disposeForm") {
      const draft = this.releaseForm(request.formId);
      this.evictedForms.delete(request.formId);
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
      // A damaged drafts file must not hide the Workflows that ran.
      const drafts = await this.draftStore
        .load()
        .then(() => this.draftStore.list())
        .catch(() => []);
      const response: WorkflowList = {
        entries: structuredClone(this.entries),
        drafts,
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
    if (
      request.action === "pickRepository" ||
      request.action === "projectRepository" ||
      request.action === "draftRepository" ||
      request.action === "start"
    )
      this.refuseEvicted(request.formId);
    if (request.action === "pickRepository") {
      if (this.pinnedForms.has(request.formId))
        throw new Error("This workflow runs in its spec's project");
      const selected = await this.pick();
      if (generation !== this.generation) throw new Error("Workflow view changed");
      if (!selected) return null;
      return this.offerFolder(request.formId, selected, "Choose the repository root");
    }
    if (request.action === "projectRepository") {
      const { action: _action, formId, ...project } = request;
      if (!this.projectFolder) throw new Error("Projects are unavailable");
      const folder = this.projectFolder(project);
      // Pin before the checks so a failed offer still refuses the chooser for this form.
      this.pinnedForms.add(formId);
      const choice = await this.offerFolder(
        formId,
        folder,
        "The project folder is not the root of a Git repository",
      );
      if (generation !== this.generation) throw new Error("Workflow view changed");
      return choice;
    }
    if (request.action === "review") {
      this.form(request.formId, request.revision);
      if (JSON.stringify(request.draft).length > 1_000_000)
        throw new Error("Workflow definition exceeds its limit");
      const choice = this.choice(request.draft.repositoryToken, request.formId);
      await this.identity(choice);
      const normalizedDraft: WorkflowDraft = this.prepareDefinition(request.draft, choice.path);
      if (normalizedDraft.template) {
        // Provenance is evidence: an unreadable template store only marks it unverified.
        const claimed = normalizedDraft.template;
        normalizedDraft.template = await this.templates
          .load()
          .then(() => this.templates.verify(claimed, normalizedDraft.tasks))
          .catch(() => ({ ...claimed, modified: true }));
      }
      // The form may have been evicted while its repository was checked.
      this.refuseEvicted(request.formId);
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
      if (this.entries.length + this.unreadable.length >= WORKFLOW_HISTORY_LIMIT)
        throw new Error("Workflow history limit reached");
      if (
        this.entries.some(
          (record) => record.repositoryIdentity === approval.choice.identity && !ended(record),
        )
      )
        throw new Error("A workflow is already active or uncertain for this checkout");
      await this.preflight(approval.choice.path);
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
      if (request.draftId) await this.removeStartedDraft(request.draftId, approval.choice.identity);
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
    if (request.action === "draftRepository") {
      await this.draftStore.load();
      const draft = this.draftStore.get(request.draftId);
      if (!draft) throw new Error("This draft was started or deleted");
      this.pinnedForms.add(request.formId);
      const offered = await this.offerFolder(
        request.formId,
        draft.repository,
        "The draft's project folder is no longer the root of a Git repository",
      );
      if (generation !== this.generation) throw new Error("Workflow view changed");
      if (this.choices.get(offered.token)?.identity !== draft.repositoryIdentity)
        throw new Error("The draft's project folder changed");
      return offered;
    }
    if (request.action === "deleteDraft") {
      await this.draftStore.load();
      const draft = this.draftStore.get(request.draftId);
      if (!draft) throw new Error("This draft was started or deleted");
      if (!this.confirmDraftDelete) throw new Error("Confirmation is unavailable");
      const confirmed = await this.confirmDraftDelete(draft.definition.name);
      if (generation !== this.generation || this.closed) throw new Error("Workflow view changed");
      if (!confirmed) return false;
      await this.draftStore.remove(request.draftId, request.revision);
      return true;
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
    if (request.action === "events") return this.eventPage(runId, request.after);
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
        nextSnapshot = await engine.pause(runId, request.at ? { at: request.at } : {});
        break;
      case "resume":
        nextSnapshot = engine.resume(runId);
        break;
      case "cancel":
        nextSnapshot = await engine.cancel(runId);
        break;
      case "answer":
        nextSnapshot = engine.answer(
          runId,
          request.questionId,
          request.answer,
          undefined,
          request.choice,
        );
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
        choice?.path,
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
