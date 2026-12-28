import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import type {
  Action,
  ActionResult,
  AgentHandle,
  DesktopRun,
  DiffIdentity,
  DiffRequest,
  PromptTemplates,
  RecoveryActionResult,
  SequencedEvent,
  StartRequest,
} from "../bridge/index.js";
import {
  DEFAULT_PROMPT_TEMPLATES,
  emitLog,
  isChatQueueAction,
  parseDiffIdentity,
  parseDiffRequest,
  parseRunSettings,
} from "../bridge/index.js";
import type { ModeChange } from "../core/index.js";
import {
  ACTIVE_STATUSES,
  buildHandoffPrompt,
  type Config,
  type CoreDeps,
  commandDeps,
  continueByButton,
  type DispatchOrigin,
  discardRun,
  executeDiff,
  listRuns,
  type Orchestrator,
  type PromptSender,
  prepareDiff,
  prepareRecovery,
  prepareRuns,
  type RecoveryResult,
  RefusedError,
  type RunEvent,
  type RunView,
  stopRun,
  type Workspace,
} from "../core/index.js";
import {
  diagnosticMessage,
  flushPrivateWrites,
  privateDirectory,
  readPrivateJson,
  writePrivateJson,
} from "../platform/index.js";
import type { ApplicationAgents as RelayRuntime } from "./application-agents.js";
import { type CodebaseIndexService, composeSessionResources } from "./codebase-service.js";
import type { DesktopDialogs } from "./controller.js";
import { ConversationReplies } from "./conversation-replies.js";
import type { DiffReads as DiffReadsType } from "./diff-reads.js";
import { noteDirectMessage } from "./host-campaigns.js";
import type { HostChatTools } from "./host-chat-tools.js";
import type { HostGit } from "./host-git.js";
import type { HostBatch, ProjectOwner, ProjectState, Projects } from "./host-project-state.js";
import type { HostReviews } from "./host-reviews.js";
import { logProjectId } from "./log-store.js";
import type { McpConnectorRole } from "./mcp-configuration.js";
import type { McpRuntime } from "./mcp-runtime.js";
import type { MemoryService } from "./memory-service.js";
import { MAX_QUEUE_FILE_BYTES, QueueFile, restoreQueue } from "./message-queue.js";
import type { ModelDefaults } from "./model-defaults.js";
import type { ProjectDatabase } from "./projects.js";
import { effectivePrompts } from "./prompt-templates.js";
import { type ProviderFallbackSource, providerFallback } from "./provider-fallback.js";
import type { ScopedPoller } from "./scoped-poller.js";
import type { ApplicationTerminals } from "./terminals.js";
import { type WorkerMailHooks, WorkerMessages } from "./worker-messages.js";

/** What project runs and batches read from the application host that owns them. */
export interface HostRunsPorts {
  deps: CoreDeps;
  env: Readonly<Record<string, string | undefined>>;
  dialogs: DesktopDialogs;
  projects: Projects;
  relay: RelayRuntime;
  memory: MemoryService;
  modelDefaults: ModelDefaults;
  /** The saved provider order a dispatched worker falls back through when it cannot start. */
  fallback: ProviderFallbackSource;
  diffReads: DiffReadsType;
  terminals: Pick<ApplicationTerminals, "closeByRun">;
  poller: Pick<ScopedPoller, "poll" | "context">;
  git: HostGit;
  reviewing: HostReviews;
  chatTools: HostChatTools;
  closing(): boolean;
  forceClosing(): boolean;
  /** True while the current project has a live batch. */
  active(): boolean;
  readonly database: ProjectDatabase | undefined;
  requireDatabase(): ProjectDatabase;
  requireWorkspace(): Workspace;
  requireEnabled(provider: string): void;
  /** Reloads config.json and keeps only enabled providers. */
  enabledConfig(): Promise<Config>;
  orchestrationAutoApproval(): boolean;
  savedPrompts(): Partial<PromptTemplates>;
  revision(): number;
  /** Fresh per-session MCP connector resources for a role. */
  connectorResources(role: McpConnectorRole, root?: string): ReturnType<McpRuntime["factory"]>;
  codebaseSessionResources(
    repositoryPath: string,
  ): ReturnType<CodebaseIndexService["sessionResources"]>;
  /** Serializes with every other lifecycle action. */
  exclusive<T>(operation: () => Promise<T>): Promise<T>;
  /** Publishes a new snapshot for the current project, or the one named. */
  changed(projectId?: string | null): void;
  /** Flushes any queued broadcast immediately instead of waiting for the coalesce window. */
  flushChanged?(): void;
  /** Assigns the next unique origami handle for a project worker. */
  assignHandle(): AgentHandle;
}

type RunMemory = Pick<ProjectState, "events" | "pending" | "replies" | "history">;

/** How a run event reached the host: `persisted` is false when its log write failed or was late. */
type Delivery = { readonly persisted: boolean };

/** Live events whose saved copy may be missing: the only copy, so their runs are never released. */
const unsaved = new WeakSet<SequencedEvent>();

/**
 * Drops ended project runs' live events, pending entries and reply summaries. Every reader of
 * the events merges with the run's saved event log, and a restore or handoff publishes the saved
 * events again, so the transcript and search read the same as after a reload. The run list's
 * reply count moves onto the run's history entry, which `replaceHistory` carries over to each
 * newer listing, and a restore or handoff rebuilds a live summary from the saved log.
 */
export function releaseRuns(state: RunMemory, runIds: ReadonlySet<string>): void {
  if (!runIds.size) return;
  state.events = state.events.filter((entry) => !runIds.has(entry.event.runId));
  state.pending = state.pending.filter((entry) => !runIds.has(entry.event.runId));
  for (const run of state.history) {
    const replies = runIds.has(run.record.id) ? state.replies.get(run.record.id) : undefined;
    if (replies) run.replies = replies.snapshot();
  }
  for (const id of runIds) state.replies.delete(id);
}

/**
 * Replaces the run history with a newer listing, keeping the reply count each released run's
 * entry holds: a listing is read from the saved records, which do not store it.
 */
export function replaceHistory(state: Pick<ProjectState, "history">, history: DesktopRun[]): void {
  const counts = new Map(
    state.history.flatMap((run) => (run.replies ? [[run.record.id, run.replies] as const] : [])),
  );
  for (const run of history) {
    const replies = counts.get(run.record.id);
    if (replies && !run.replies) run.replies = replies;
  }
  state.history = history;
}

export function releaseRun(state: RunMemory, runId: string): void {
  releaseRuns(state, new Set([runId]));
}

/**
 * Called after the run history is read. Evicts each inactive batch whose views the history
 * now agrees with (an overlapping read may predate completion, so a terminal view is retained
 * until then), then releases every run that is no longer in a kept batch and whose saved
 * record is terminal. A run with no record yet, still active, or with an event its log may
 * lack keeps its live events.
 */
export function settleHistory(
  state: Pick<ProjectState, "batches" | "history"> & RunMemory,
): ReadonlySet<string> {
  const records = new Map(state.history.map(({ record }) => [record.id, record]));
  for (const [batch, entry] of state.batches) {
    if (
      !entry.active &&
      batch.runs().every((view) => {
        const record = records.get(view.id);
        return (
          record?.status === view.status &&
          record.turns === view.turns &&
          record.reason === view.reason &&
          record.lastStopReason === view.lastStopReason
        );
      })
    )
      state.batches.delete(batch);
  }
  const kept = new Set(
    [...state.batches.keys()].flatMap((batch) => batch.runs().map((view) => view.id)),
  );
  for (const entry of state.events) if (unsaved.has(entry)) kept.add(entry.event.runId);
  const held = new Set<string>();
  for (const entry of state.events) held.add(entry.event.runId);
  for (const entry of state.pending) held.add(entry.event.runId);
  for (const id of state.replies.keys()) held.add(id);
  const released = new Set(
    [...held].filter((id) => {
      const record = records.get(id);
      return !kept.has(id) && record !== undefined && !ACTIVE_STATUSES.has(record.status);
    }),
  );
  releaseRuns(state, released);
  return released;
}

/** Project worker runs: batches, event publication, recovery, handoff, diffs and human run actions. */
export class HostRuns {
  constructor(private readonly ports: HostRunsPorts) {}

  /** Human replies queued while a project worker's turn runs. */
  readonly workerMessages = new WorkerMessages({
    queues: () => this.ports.projects.current.state.workerQueues,
    exclusive: (_runId, operation) => this.ports.exclusive(operation),
    orchestrator: (runId) => this.liveBatch(runId),
    send: (runId, text, button) => this.sendReply(runId, text, button),
    sendMail: (runId, text, sender) => this.sendReply(runId, text, sender),
    mail: () => this.workerMail,
    save: () => this.saveWorkerQueues(),
    changed: () => this.ports.changed(),
    closing: () => this.ports.closing(),
  });
  /** Set by the mailbox wiring: told when a project worker's turn ends or it finishes. */
  workerMail: WorkerMailHooks | undefined;
  private readonly queueFiles = new Map<string, QueueFile>();

  private queueFile(): QueueFile | undefined {
    const store = this.ports.projects.current.state.workspace?.store;
    if (!store) return undefined;
    // Next to the run records, so the queue stays with the runs it belongs to.
    const path = join(dirname(store.dir), "worker-queues.json");
    let file = this.queueFiles.get(path);
    if (!file) {
      file = new QueueFile(path, {
        read: (target) => readPrivateJson(target, MAX_QUEUE_FILE_BYTES),
        write: async (target, value, previous) => {
          await privateDirectory(dirname(target));
          await writePrivateJson(target, value, previous, MAX_QUEUE_FILE_BYTES);
        },
      });
      this.queueFiles.set(path, file);
    }
    return file;
  }

  /** Loads the open project's saved worker queues, all held: nothing sends after a restart. */
  async loadWorkerQueues(): Promise<void> {
    const state = this.ports.projects.current.state;
    try {
      for (const [runId, queue] of (await this.queueFile()?.load()) ?? []) {
        const restored = { queue: [], queueHeld: false, queueDraining: false, interrupting: false };
        restoreQueue(restored, queue);
        state.workerQueues.set(runId, restored);
      }
    } catch (cause) {
      state.warnings.push(`Queued worker replies could not be read: ${diagnosticMessage(cause)}`);
    }
  }

  private saveWorkerQueues(): void {
    const state = this.ports.projects.current.state;
    void this.queueFile()
      ?.save(state.workerQueues)
      .catch((cause: unknown) => {
        state.warnings.push(
          `Queued worker replies could not be saved: ${diagnosticMessage(cause)}`,
        );
        this.ports.changed();
      });
  }

  /** Waits for worker queue saves already started, so shutdown never leaves one writing. */
  async settleQueueWrites(): Promise<void> {
    await Promise.all([...this.queueFiles.values()].map((file) => file.settled()));
  }

  /**
   * The last writes of a clean quit: waits for the worker queue saves and the held worker results
   * being written, then flushes to the drive the durable files written since the last agent turn
   * ended: a chat record saved between turns (a rename, an archive, its waiting messages) or a
   * worker result held between turns. The worker queue files need no flush here: their writer
   * (`writePrivateJson`) flushes each write itself. The flush costs a few milliseconds per file,
   * and nothing when no such file was written. A failure only warns; quitting goes on.
   */
  async settleWritesAtQuit(held: { saved(): Promise<void> }): Promise<void> {
    await Promise.all([this.settleQueueWrites(), held.saved()]);
    const { failures } = await flushPrivateWrites();
    const first = failures[0];
    if (first)
      process.emitWarning(
        `${failures.length} saved file${failures.length === 1 ? "" : "s"} could not be flushed to disk at quit, the first '${first.path}': ${diagnosticMessage(first.error)}`,
      );
  }

  /** A human reply to an idle project worker. Call inside the action queue. */
  private async sendReply(id: string, text: string, sender?: PromptSender): Promise<void> {
    this.ports.requireWorkspace();
    if (!this.ports.projects.current.state.history.some((run) => run.record.id === id))
      throw new Error("Unknown run in this workspace");
    const orchestrator = this.liveBatch(id);
    if (!orchestrator) throw new Error("This run is not controlled by this app");
    await this.ports.git.requireGitRun(id);
    await this.ports.enabledConfig();
    this.ports.requireEnabled(
      this.ports.projects.current.state.history.find((run) => run.record.id === id)?.record.agent ??
        "",
    );
    orchestrator.reply(id, text, sender);
    if (sender) return;
    const { conversations } = this.ports.projects.current.state;
    const worker = conversations.workers.get(id);
    noteDirectMessage(conversations.sessions, worker?.generation, id, text);
  }

  /** Recorded events plus live events not yet written to the event log. */
  async mergedEvents(
    workspace: Workspace,
    runId: string,
    given?: readonly SequencedEvent[],
  ): Promise<RunEvent[]> {
    const disk = await workspace.store.readEvents(runId);
    // Read after the disk read: releasing ended runs replaces the live list meanwhile.
    const live = given ?? this.ports.projects.current.state.events;
    const counts = new Map<string, number>();
    for (const event of disk) {
      const key = JSON.stringify(event);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const entry of live) {
      if (entry.event.runId !== runId) continue;
      const key = JSON.stringify(entry.event);
      const count = counts.get(key) ?? 0;
      if (count > 0) counts.set(key, count - 1);
      else disk.push(entry.event);
    }
    return disk;
  }

  publishEvent(event: RunEvent, delivery?: Delivery): void {
    let replies = this.ports.projects.current.state.replies.get(event.runId);
    if (!replies) {
      replies = new ConversationReplies();
      this.ports.projects.current.state.replies.set(event.runId, replies);
    }
    replies.event(event);
    this.ports.changed();
    const entry = { revision: this.ports.revision(), event };
    if (delivery?.persisted === false) unsaved.add(entry);
    this.ports.projects.current.state.events.push(entry);
    this.ports.projects.current.state.pending.push(entry);
    this.ports.projects.current.state.conversations.trackWorker(event);
    this.workerMessages.event(event.runId, event);
    if (
      event.type === "turnEnd" ||
      (event.type === "status" &&
        ["idle", "failed", "timed_out", "cancelled", "finished", "interrupted"].includes(
          event.status,
        ))
    ) {
      for (const review of this.ports.projects.current.state.reviews?.list() ?? [])
        if (review.workers.some((worker) => worker.runId === event.runId))
          this.ports.reviewing.scheduleReviewCapture(review.id);
    }
  }

  publishPriorEvents(runId: string, events: readonly RunEvent[]): void {
    const existing = new Map<string, number>();
    for (const entry of this.ports.projects.current.state.events) {
      if (entry.event.runId !== runId) continue;
      const key = JSON.stringify(entry.event);
      existing.set(key, (existing.get(key) ?? 0) + 1);
    }
    // A released run has no live summary; publishing the saved log here rebuilds it from scratch.
    if (!existing.size) this.ports.projects.current.state.replies.get(runId)?.reset();
    for (const event of events) {
      const key = JSON.stringify(event);
      const count = existing.get(key) ?? 0;
      if (count > 0) existing.set(key, count - 1);
      else this.publishEvent(event);
    }
  }

  activateBatch(orchestrator: Orchestrator, workspace: Workspace, limit?: number): void {
    const batch: HostBatch = {
      active: true,
      startedAt: Date.now(),
      ...(limit === undefined ? {} : { limit }),
      disposers: [
        orchestrator.onEvent(
          this.ports.projects.bind((event, delivery) => {
            this.publishEvent(event, delivery);
          }),
        ),
        orchestrator.onChange(this.ports.projects.bind(() => this.ports.changed())),
        orchestrator.onWarning(
          this.ports.projects.bind((warning) => {
            this.ports.projects.current.state.warnings.push(warning);
            this.ports.changed();
          }),
        ),
      ],
    };
    this.ports.projects.current.state.batches.set(orchestrator, batch);
    this.ports.poller.context(this.ports.active());
    this.ports.changed();
    void orchestrator.done.then(() => {
      batch.active = false;
      this.ports.poller.context(this.ports.active());
      for (const dispose of batch.disposers) dispose();
      batch.disposers = [];
      this.ports.changed();
      if (!this.ports.closing() && this.ports.projects.current.state.workspace === workspace)
        void this.ports.poller.poll("history", "change").catch((error: unknown) => {
          this.ports.projects.current.state.warnings.push(diagnosticMessage(error));
          this.ports.changed();
        });
    });
  }

  async recoverableRun(workspace: Workspace, id: string): Promise<DesktopRun> {
    if (!this.ports.projects.current.state.history.some((run) => run.record.id === id))
      throw new Error("Unknown run in this workspace");
    const batch = this.liveBatch(id);
    const view = batch?.runs().find((run) => run.id === id);
    if (view && !ACTIVE_STATUSES.has(view.status)) await batch?.settled(id);
    replaceHistory(
      this.ports.projects.current.state,
      await listRuns(commandDeps(this.ports.deps, workspace)),
    );
    const run = this.ports.projects.current.state.history.find((entry) => entry.record.id === id);
    if (!run) throw new Error("Unknown run in this workspace");
    if (ACTIVE_STATUSES.has(run.record.status))
      throw new Error(`run ${id} is ${run.record.status}; active runs cannot be recovered`);
    if (run.agentAlive) {
      throw new Error(
        `the leftover agent for run ${id} is still alive (process group ${run.record.agentPid}); stop it before retrying`,
      );
    }
    return run;
  }

  /** Restores the run's ACP session and sends the message, or hands off to a fresh session. */
  async continueRun(
    workspace: Workspace,
    id: string,
    text: string,
    sender?: PromptSender,
  ): Promise<RecoveryActionResult> {
    await this.ports.git.requireGitRun(id);
    // A released chat worker is registered again first, so the restored or handed-off run's
    // events reach its chat. It stays pinned until the run has started.
    const conversations = this.ports.projects.current.state.conversations;
    const worker = conversations.worker(id);
    if (worker) conversations.reinstate(id, worker);
    try {
      const restored = await this.resumeRun(workspace, id);
      if (restored.type === "handoff-required")
        return await this.handoffRun(workspace, id, text, restored.reason, sender);
      restored.orchestrator.reply(id, text, sender);
      this.ports.changed();
      return { type: "restored" };
    } finally {
      if (worker) conversations.resumed(id);
    }
  }

  async resumeRun(
    workspace: Workspace,
    id: string,
  ): Promise<
    | { type: "restored"; orchestrator: Orchestrator }
    | Extract<RecoveryResult, { type: "handoff-required" }>
  > {
    const run = await this.recoverableRun(workspace, id);
    const enabledConfig = await this.ports.enabledConfig();
    this.ports.requireEnabled(run.record.agent);
    if (!run.record.acpSessionId) {
      return {
        type: "handoff-required",
        reason: "This run has no saved ACP session ID to restore.",
      };
    }
    let prepared: Awaited<ReturnType<typeof prepareRecovery>>;
    try {
      prepared = await prepareRecovery(
        this.ports.memory.attach(this.ports.deps, "worker", workspace.dir),
        workspace,
        run.record,
        this.ports.env,
        {},
        this.ports.chatTools.workerOverrides(id),
        enabledConfig,
        this.ports.modelDefaults.selections(run.record.agent, "worker"),
        composeSessionResources(
          this.ports.connectorResources("worker", workspace.dir),
          this.ports.codebaseSessionResources(workspace.dir),
          this.ports.chatTools.workerHomeResources(),
        ),
        this.ports.chatTools.workerCampaignRules(id),
      );
    } catch (error) {
      if (
        error instanceof RefusedError &&
        (error.message.includes("still alive") || error.message.includes("only ended"))
      )
        throw error;
      return { type: "handoff-required", reason: diagnosticMessage(error) };
    }
    const priorEvents = await workspace.store.readEvents(id);
    const emitted: [RunEvent, Delivery][] = [];
    const off = prepared.orchestrator.onEvent((event, delivery) => emitted.push([event, delivery]));
    let result: RecoveryResult;
    try {
      result = await prepared.orchestrator.restore(id);
    } catch (error) {
      off();
      throw error;
    }
    off();
    if (result.type === "handoff-required") return result;
    if (this.ports.closing()) {
      await prepared.orchestrator.shutdown(this.ports.forceClosing());
      throw new Error("The app is stopping");
    }
    this.publishPriorEvents(id, priorEvents);
    for (const [event, delivery] of emitted) {
      this.publishEvent(event, delivery);
    }
    this.activateBatch(prepared.orchestrator, workspace);
    try {
      replaceHistory(
        this.ports.projects.current.state,
        await listRuns(commandDeps(this.ports.deps, workspace)),
      );
    } catch (error) {
      this.ports.projects.current.state.warnings.push(diagnosticMessage(error));
    }
    this.ports.changed();
    return { type: "restored", orchestrator: prepared.orchestrator };
  }

  async handoffRun(
    workspace: Workspace,
    id: string,
    text: string,
    reason: string,
    sender?: PromptSender,
  ): Promise<RecoveryActionResult> {
    const run = await this.recoverableRun(workspace, id);
    const enabledConfig = await this.ports.enabledConfig();
    this.ports.requireEnabled(run.record.agent);
    const priorEvents = await workspace.store.readEvents(id);
    const saved = { ...this.ports.savedPrompts() };
    const prepared = await prepareRecovery(
      this.ports.memory.attach(this.ports.deps, "worker", workspace.dir),
      workspace,
      run.record,
      this.ports.env,
      saved,
      this.ports.chatTools.workerOverrides(id),
      enabledConfig,
      this.ports.modelDefaults.selections(run.record.agent, "worker"),
      composeSessionResources(
        this.ports.connectorResources("worker", workspace.dir),
        this.ports.codebaseSessionResources(workspace.dir),
        this.ports.chatTools.workerHomeResources(),
      ),
      this.ports.chatTools.workerCampaignRules(id),
    );
    const summary = buildHandoffPrompt(
      run.record,
      priorEvents,
      effectivePrompts(prepared.config.prompts, saved)["handoff.summary"],
    );
    const emitted: [RunEvent, Delivery][] = [];
    const off = prepared.orchestrator.onEvent((event, delivery) => emitted.push([event, delivery]));
    try {
      await prepared.orchestrator.handoff(id, summary, text, reason, undefined, sender);
    } catch (error) {
      off();
      throw error;
    }
    off();
    if (this.ports.closing()) {
      await prepared.orchestrator.shutdown(this.ports.forceClosing());
      throw new Error("The app is stopping");
    }
    this.publishPriorEvents(id, priorEvents);
    for (const [event, delivery] of emitted) {
      this.publishEvent(event, delivery);
    }
    this.activateBatch(prepared.orchestrator, workspace);
    try {
      replaceHistory(
        this.ports.projects.current.state,
        await listRuns(commandDeps(this.ports.deps, workspace)),
      );
    } catch (error) {
      this.ports.projects.current.state.warnings.push(diagnosticMessage(error));
    }
    this.ports.changed();
    return { type: "handoff-started" };
  }

  /** Returns only the new run IDs, or an empty list when confirmation is declined. */
  async start(request: StartRequest): Promise<string[]> {
    const owner =
      request.projectId === undefined
        ? this.ports.projects.callerScope()
        : this.ports.projects.byId(request.projectId);
    if (request.projectId !== undefined && request.databaseEpoch !== owner.epoch)
      throw new Error("The launch database changed.");
    if (owner !== this.ports.projects.scope)
      return this.ports.projects.run(owner, () => this.start(request));
    const epoch = this.ports.projects.current.state.launchEpoch;
    return this.ports.exclusive(() => {
      if (epoch !== this.ports.projects.current.state.launchEpoch)
        throw new Error("Project launch was cancelled.");
      return this.startBatch(request);
    });
  }

  /** `registerWorkers` sees the new run IDs before any of them starts. */
  async startBatch(
    request: StartRequest,
    registerWorkers?: (ids: string[], workspace: Workspace) => void,
    origin?: DispatchOrigin,
  ): Promise<string[]> {
    const launchEpoch = this.ports.projects.current.state.launchEpoch;
    await this.ports.git.requireGitRun();
    if (launchEpoch !== this.ports.projects.current.state.launchEpoch)
      throw new Error("Project launch was cancelled.");
    const workspace = this.ports.requireWorkspace();
    const {
      prompt: _prompt,
      projectId: _projectId,
      databaseEpoch: _databaseEpoch,
      ...options
    } = request;
    // Checks the run settings (providers, counts, timeout) before anything is prepared.
    parseRunSettings(options);
    const enabledConfig = await this.ports.enabledConfig();
    const prepared = await prepareRuns(
      this.ports.memory.attach(this.ports.deps, "worker", workspace.dir),
      {
        ...request,
        ...origin,
        cwd: workspace.dir,
        env: this.ports.env,
        mode: "interactive",
        requireIsolation: true,
        sessionResources: composeSessionResources(
          this.ports.connectorResources("worker", workspace.dir),
          this.ports.codebaseSessionResources(workspace.dir),
          this.ports.chatTools.workerHomeResources(),
        )!,
        ...(registerWorkers
          ? {
              orchestrationAutoApproval: this.ports.orchestrationAutoApproval,
              // A dispatched worker that cannot start goes to the next provider; once it runs it
              // never changes provider. A person's own batch keeps the providers they chose.
              providerFallback: providerFallback(
                this.ports.fallback,
                "worker",
                this.ports.projects.bind((_from: string, to: string, runId: string) =>
                  this.ports.projects.current.state.conversations.providerChanged(runId, to),
                ),
              ),
            }
          : {}),
        initialSettings: (provider) => this.ports.modelDefaults.selections(provider, "worker"),
        assignHandle: () => this.ports.assignHandle(),
      },
      enabledConfig,
    );
    const orchestrator = prepared.orchestrator;
    // Shutdown may have begun while preparation or the native confirmation was pending.
    if (this.ports.closing() || launchEpoch !== this.ports.projects.current.state.launchEpoch) {
      await orchestrator.shutdown(this.ports.forceClosing());
      throw new Error(
        this.ports.closing() ? "The app is stopping" : "Project launch was cancelled.",
      );
    }
    let history: DesktopRun[];
    try {
      history = await listRuns(commandDeps(this.ports.deps, workspace));
    } catch (error) {
      await orchestrator.shutdown(this.ports.forceClosing());
      throw error;
    }
    if (this.ports.closing() || launchEpoch !== this.ports.projects.current.state.launchEpoch) {
      await orchestrator.shutdown(this.ports.forceClosing());
      throw new Error(
        this.ports.closing() ? "The app is stopping" : "Project launch was cancelled.",
      );
    }

    replaceHistory(this.ports.projects.current.state, history);
    this.activateBatch(
      orchestrator,
      workspace,
      registerWorkers
        ? undefined
        : request.parallel === undefined
          ? enabledConfig.maxParallel
          : Number(request.parallel),
    );
    registerWorkers?.(
      orchestrator.runs().map((run) => run.id),
      workspace,
    );
    orchestrator.start();
    const ids = orchestrator.runs().map((run) => run.id);
    return ids;
  }

  changeHarnessMode(id: string, change: ModeChange, chat: boolean): Promise<void> {
    return this.ports.projects.run(this.ports.projects.current, () =>
      this.changeProjectHarnessMode(id, change, chat),
    );
  }

  modelDefault(value: unknown): Promise<void> {
    return this.ports.modelDefaults.clear(value);
  }

  saveModelDefault(id: string, chat: boolean): Promise<void> {
    return this.ports.exclusive(async () => {
      const owner = chat
        ? this.ports.projects.current.state.conversations.sessions.find(
            (session) => session.chat?.runs()[0]?.id === id,
          )?.chat
        : [...this.ports.projects.current.state.batches.keys()].find((batch) =>
            batch.runs().some((run) => run.id === id),
          );
      const run = owner?.runs().find((run) => run.id === id);
      if (!run) throw new Error("This session is no longer controlled by this app");
      await this.ports.modelDefaults.save(run, chat ? "orchestrator" : "worker");
    });
  }

  async changeProjectHarnessMode(id: string, change: ModeChange, chat: boolean): Promise<void> {
    // Reserve the session under the controller lock, but never hold the lock across
    // the RPC: Stop all, shutdown and other conversations must remain responsive.
    const { completion } = await this.ports.exclusive(async () => {
      let owner: Orchestrator | undefined;
      if (chat) {
        owner = this.ports.projects.current.state.conversations.sessions.find(
          (session) => session.chat?.runs()[0]?.id === id,
        )?.chat;
      } else {
        this.ports.requireWorkspace();
        if (!this.ports.projects.current.state.history.some((run) => run.record.id === id))
          throw new Error("Unknown run in this workspace");
        owner = [...this.ports.projects.current.state.batches.keys()].find((batch) =>
          batch.runs().some((run) => run.id === id),
        );
      }
      if (!owner) throw new Error("This session is no longer controlled by this app");
      const completion = owner.setMode(id, change);
      // Attach a handler before releasing the controller queue.
      void completion.catch(() => {});
      return { completion };
    });
    try {
      await completion;
    } finally {
      this.ports.projects.current.state.conversations.scheduleUpdates();
      this.ports.reviewing.scheduleFeedback();
      this.ports.changed();
    }
  }

  readDiff(value: DiffRequest): Promise<string> {
    const request = parseDiffRequest(value);
    const owner = this.ports.projects
      .all()
      .find((owner) => owner.state.history.some((run) => run.record.id === request.id));
    try {
      return this.ports.projects.run(
        owner ?? this.ports.projects.callerScope("The diff workspace is no longer current"),
        () => this.readProjectDiff(request),
      );
    } catch (cause) {
      return Promise.reject(cause);
    }
  }

  readProjectDiff(request: DiffRequest): Promise<string> {
    const runtime = this.ports.projects.current;
    const workspace = this.ports.projects.current.state.workspace;
    const database = this.ports.database;
    const current = () => {
      this.ports.projects.assertCurrent(runtime);
      if (
        this.ports.closing() ||
        workspace !== this.ports.projects.current.state.workspace ||
        database !== this.ports.database
      )
        throw new Error("The diff workspace is no longer current");
    };
    return this.ports.diffReads.read(
      request,
      (signal) =>
        this.ports.exclusive(async () => {
          signal.throwIfAborted();
          current();
          if (!workspace) throw new Error("Choose a folder first");
          if (
            !this.ports.projects.current.state.history.some((run) => run.record.id === request.id)
          )
            throw new Error("Unknown run in this workspace");
          const target = await prepareDiff(commandDeps(this.ports.deps, workspace), request.id);
          signal.throwIfAborted();
          current();
          return target;
        }),
      async (target, signal) => {
        current();
        const result = await executeDiff(this.ports.deps.git, target, signal);
        current();
        return result;
      },
      runtime.id,
    );
  }

  cancelDiff(value: DiffIdentity): Promise<void> {
    return this.ports.diffReads.cancel(parseDiffIdentity(value).requestId);
  }

  async cancelDiffReads(): Promise<void> {
    await Promise.allSettled([this.ports.diffReads.cancel(), this.ports.relay.cancelReviewReads()]);
  }

  /**
   * The owner of a run action, never the project shown: the project the action names, the
   * caller's own scope when it holds the run, Relay for its workers, or the one open project
   * that holds the run. Historical ids can repeat across projects; an ambiguous id must name
   * its project.
   */
  private actionOwner(action: Action): ProjectOwner | "relay" {
    if (action.projectId !== undefined) return this.ports.projects.byId(action.projectId);
    const holds = (owner: ProjectOwner) =>
      action.type === "permission"
        ? [...owner.state.batches.keys()].some((batch) =>
            batch.runs().some((run) => run.pending.some((pending) => pending.id === action.id)),
          )
        : owner.state.history.some((run) => run.record.id === action.id);
    const scope = this.ports.projects.scope;
    if (scope && holds(scope)) return scope;
    if (this.ports.relay.handlesWorkerAction(action)) return "relay";
    const holders = this.ports.projects.all().filter(holds);
    if (holders.length > 1)
      throw new Error(
        "This session ID is used in more than one open project. Choose it from its project.",
      );
    return (
      holders[0] ??
      this.ports.projects.callerScope(
        action.type === "permission"
          ? "This approval request is no longer pending"
          : "This session is no longer open",
      )
    );
  }

  cancelProjectDiffReads(): Promise<void> {
    return this.ports.diffReads.cancel(undefined, undefined, this.ports.projects.current.id);
  }

  action(action: Action): Promise<ActionResult> {
    return this.executeAction(action).then((result) => {
      this.ports.flushChanged?.();
      return result;
    });
  }

  private executeAction(action: Action): Promise<ActionResult> {
    let owner: ProjectOwner;
    try {
      const target = this.actionOwner(action);
      if (target === "relay") return this.ports.relay.workerAction(action);
      owner = target;
    } catch (cause) {
      return Promise.reject(cause);
    }
    if (owner !== this.ports.projects.scope)
      return this.ports.projects.run(owner, () => this.executeAction(action));
    if (isChatQueueAction(action)) return this.workerMessages.queueAction(action);
    if (action.type === "reply") {
      // Continue after a limit: Code60 writes the words and sends them for the person, so the
      // chat that owns this worker is not told the person wrote to it.
      const button = action.continueAfter
        ? continueByButton(action.continueAfter, {
            ...DEFAULT_PROMPT_TEMPLATES,
            ...this.ports.savedPrompts(),
          })
        : undefined;
      return this.workerMessages
        .reply(action.id, button?.text ?? action.text, action.delivery, button?.sender)
        .then(() => undefined);
    }
    if (action.type === "permission") {
      if (this.ports.closing()) return Promise.reject(new Error("The app is stopping"));
      const answered = [...this.ports.projects.current.state.batches].some(
        ([batch, state]) => state.active && batch.answerPermission(action.id, action.answer),
      );
      return answered
        ? Promise.resolve(undefined)
        : Promise.reject(new Error("This approval request is no longer pending"));
    }
    if (action.type === "diff") return this.readDiff({ requestId: randomUUID(), id: action.id });
    if (action.type === "set-mode")
      return this.changeHarnessMode(action.id, action.change, false).then(() => undefined);
    if (action.type === "save-model-default")
      return this.saveModelDefault(action.id, false).then(() => undefined);
    return this.ports.exclusive(async () => {
      const workspace = this.ports.requireWorkspace();
      const cmd = commandDeps(this.ports.deps, workspace);
      const orchestrator = [...this.ports.projects.current.state.batches.entries()]
        .reverse()
        .find(
          ([batch, state]) => state.active && batch.runs().some((run) => run.id === action.id),
        )?.[0];
      if (!this.ports.projects.current.state.history.some((run) => run.record.id === action.id))
        throw new Error("Unknown run in this workspace");
      if (action.type === "continue") return this.continueRun(workspace, action.id, action.text);
      switch (action.type) {
        case "events":
          return workspace.store.readEvents(action.id);
        case "discard": {
          if (this.ports.projects.current.state.taskOperation)
            throw new Error("Wait for the task operation to finish");
          await this.ports.terminals.closeByRun(action.id);
          await this.cancelProjectDiffReads();
          const operationId = randomUUID();
          const began = Date.now();
          const result = await discardRun(
            cmd,
            workspace.repo?.topLevel ?? workspace.dir,
            action.id,
            async (files, record) =>
              this.ports.dialogs.confirm(
                "discard-worktree",
                `This permanently removes ${record.worktree} and ${record.branch}.\n\nFiles that will be lost:\n${files.map((file) => `${file.status} ${file.path}`).join("\n") || "(no changed files)"}`,
              ),
          ).catch((error: unknown) => {
            emitLog(this.ports.deps.log, {
              event: "worktree.remove",
              operationId,
              runId: action.id,
              projectId: logProjectId(workspace.dir),
              outcome: "failed",
              durationMs: Date.now() - began,
            });
            throw error;
          });
          emitLog(this.ports.deps.log, {
            event: "worktree.remove",
            operationId,
            runId: action.id,
            projectId: logProjectId(workspace.dir),
            outcome: result.discarded ? "succeeded" : "cancelled",
            durationMs: Date.now() - began,
          });
          if (result.discarded && this.ports.projects.current.state.workerQueues.delete(action.id))
            this.saveWorkerQueues();
          replaceHistory(this.ports.projects.current.state, await listRuns(cmd));
          break;
        }
        case "stop":
          this.workerMessages.hold(action.id);
          await stopRun(cmd, action.id);
          replaceHistory(this.ports.projects.current.state, await listRuns(cmd));
          break;
        default:
          if (!orchestrator?.runs().some((run) => run.id === action.id))
            throw new Error("This run is not controlled by this app");
          if (action.type === "finish") orchestrator.finish(action.id);
          else {
            this.workerMessages.hold(action.id);
            if (!orchestrator.cancelTurn(action.id)) throw new Error("No turn is in progress");
          }
      }
      this.ports.changed();
    });
  }

  liveBatch(id: string): Orchestrator | undefined {
    return [...this.ports.projects.current.state.batches.entries()]
      .reverse()
      .find(([batch, state]) => state.active && batch.runs().some((run) => run.id === id))?.[0];
  }

  liveView(id: string): RunView | undefined {
    for (const batch of [...this.ports.projects.current.state.batches.keys()].reverse()) {
      const view = batch.runs().find((run) => run.id === id);
      if (view) return view;
    }
    return undefined;
  }
}
