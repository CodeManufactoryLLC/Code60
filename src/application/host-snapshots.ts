import { basename } from "node:path";
import type {
  CampaignHomeRequest,
  CodeModeOff,
  Command,
  DetailPayload,
  DetailScope,
  KnownProject,
  LoadedProject,
  OrchestrationChat,
  OrchestrationProvider,
  PluginId,
  ProjectEntry,
  ProjectView,
  PromptTemplates,
  Snapshot,
  WorkerSlotsSnapshot,
} from "../bridge/index.js";
import {
  chatMailAddresses,
  DEFAULT_PROMPT_TEMPLATES,
  MCP_PROTOCOL_VERSION,
  mailboxSummary,
  summarizeReview,
  workerMailAddresses,
} from "../bridge/index.js";
import {
  ACP_PROTOCOL_VERSION,
  ACTIVE_STATUSES,
  CODE60_VERSION,
  type Config,
  RUN_RECORD_FORMAT,
  type RunView,
} from "../core/index.js";
import { hostPlatform } from "../platform/index.js";
import type { AgentSetup } from "./agent-setup.js";
import type { ApplicationAgents as RelayRuntime } from "./application-agents.js";
import { assistantCardView, workOwnerCards } from "./assistant-changes.js";
import { queueView } from "./chat-messages.js";
import type { ChatSession } from "./conversation-coordinator.js";
import type { DetailSubscriptions } from "./detail-subscriptions.js";
import type { ProjectOwner, Projects } from "./host-project-state.js";
import { INFERENCE_VERSIONS } from "./inference-versions.js";
import type { KnowledgeCaller } from "./knowledge.js";
import type { ModelDefaults } from "./model-defaults.js";
import { optionCardView } from "./option-card-actions.js";
import { type ProjectDatabase, SCHEMA } from "./projects.js";
import { promptStates } from "./prompt-templates.js";
import type { RelayFiles } from "./relay-files.js";
import { summarizeRun } from "./run-summary.js";
import type { ScopedPoller } from "./scoped-poller.js";
import {
  batchSlots,
  type GatheredSlotOwner,
  workerSlotsFor,
  workerSlotsForPerson,
} from "./worker-slots.js";

/** What the snapshot read model reads from the application host that owns it. */
export interface HostSnapshotsPorts {
  projects: Projects;
  relay: RelayRuntime;
  relayFiles: RelayFiles;
  details: Pick<DetailSubscriptions, "revisions">;
  poller: Pick<ScopedPoller, "snapshot">;
  agentSetup: AgentSetup;
  modelDefaults: ModelDefaults;
  /** Conversation mailboxes: how many messages wait at each address. */
  mailbox: { waiting(): ReadonlyMap<string, number> };
  /** Providers the person turned Code Mode off for. */
  codeModeOff(): CodeModeOff;
  closing(): boolean;
  /** True while the Relay view, not a project, is selected. */
  /** True while a provider change is being applied. */
  providerMutation(): boolean;
  orchestration(): OrchestrationProvider;
  hasBusyWork(): boolean;
  busyProviders(): string[];
  /** True while the current project has a live batch. */
  active(): boolean;
  liveView(id: string): RunView | undefined;
  revision(): number;
  database(): ProjectDatabase | undefined;
  databaseError(): string | null;
  /** Recent projects of the connected database. */
  /** Every known project, for `knownProjects`. */
  knownProjects(): readonly ProjectEntry[];
  /** Saved chats of a project read without loading it, once read. */
  indexedChats(path: string): import("./chat-index.js").ProjectChats | undefined;
  /** Whether a request loaded this runtime rather than a person opening it. */
  loadedOnDemand(owner: ProjectOwner): boolean;
  /** The plugin host: each plugin's data revision. */
  plugins(): {
    revisions(): Partial<Record<PluginId, number>>;
  };
  /** Agents' opens of the Campaign Home tab that wait for the page. */
  campaignHomeRequests(): CampaignHomeRequest[];
  commands(): Command[];
  config(): Config | undefined;
  savedPrompts(): Partial<PromptTemplates>;
  projectSessionWarnings(): string[];
}

/** The field is absent while no open waits, so an idle summary carries nothing for it. */
const waitingHomeOpens = (requests: CampaignHomeRequest[]) =>
  requests.length ? { campaignHomeRequests: requests } : {};

/** Builds application snapshots and scoped detail sources from the owners' live state. */
export class HostSnapshots {
  constructor(private readonly ports: HostSnapshotsPorts) {}

  mcpSessionLabel(runId: string): string | undefined {
    const relayLabel = this.ports.relay.sessionLabel(runId);
    if (relayLabel) return relayLabel;
    for (const owner of this.ports.projects.all()) {
      const projectName = owner.state.workspace ? basename(owner.state.workspace.dir) : undefined;
      const chatIndex = owner.state.conversations.sessions.findIndex(
        (session) => (session.run?.id ?? session.chat?.runs()[0]?.id) === runId,
      );
      if (chatIndex >= 0) {
        const chat = owner.state.conversations.sessions[chatIndex];
        const title = chat?.title?.trim() || `Chat ${chatIndex + 1}`;
        return projectName ? `${projectName}: ${title}` : title;
      }
      const worker = owner.state.conversations.worker(runId);
      let liveAgent: string | undefined;
      for (const batch of owner.state.batches.keys()) {
        const found = batch.runs().find((run) => run.id === runId);
        if (found) {
          liveAgent = found.agent;
          break;
        }
      }
      const historyAgent =
        liveAgent ?? owner.state.history.find((entry) => entry.record.id === runId)?.record.agent;
      if (worker || historyAgent) {
        const name = worker?.label?.trim() || historyAgent;
        if (projectName && name) return `${projectName} worker: ${name}`;
        if (projectName) return `${projectName} worker`;
        if (name) return `Worker: ${name}`;
      }
    }
    return undefined;
  }

  /** Active Relay, Custom Assistant, project chat, and worker agent runs across all open projects. */
  runningAgentCount(): number {
    let count = this.ports.relay.runningAgentCount() ?? 0;
    for (const owner of this.ports.projects.all()) {
      for (const session of owner.state.conversations.sessions) {
        for (const run of session.chat?.runs() ?? []) {
          if (ACTIVE_STATUSES.has(run.status)) count++;
        }
      }
      const activeWorkers = new Set<string>();
      for (const batch of owner.state.batches.keys()) {
        for (const run of batch.runs()) {
          if (ACTIVE_STATUSES.has(run.status)) activeWorkers.add(run.id);
        }
      }
      count += activeWorkers.size;
    }
    return count;
  }

  /** Two open folders can share a Git repository and list the same checkouts. */
  private openWorktreeCount(): number | null {
    const paths = new Set<string>();
    for (const owner of this.ports.projects.all()) {
      if (!owner.state.workspace?.repo || this.ports.loadedOnDemand(owner)) continue;
      if (!owner.state.worktrees) return null;
      for (const tree of owner.state.worktrees.worktrees) paths.add(tree.path);
    }
    return paths.size;
  }

  /**
   * Live workers and listed worktrees across Relay and every loaded project.
   *
   * `busiestOwnerWorkers` is the largest live worker count of any one owner that can be refused
   * a worker. The worker limit (`maxParallel`) is enforced for each such owner on its own: Relay
   * and each Custom Assistant (a campaign's assistants among them) in `ExecutionHost.dispatch`,
   * each project chat (a campaign's Work Owner among them) in
   * `ConversationCoordinator.assertCapacity`. The figure counts the workers those checks count,
   * but leaves out dispatches still being prepared (their reservations), so it can be one lower
   * than the check's own figure for a moment.
   *
   * A batch the person starts directly is no such owner and is left out. Its limit belongs to
   * that one call (`parallel`, or `maxParallel` without it), and the orchestrator's admission
   * keeps the surplus queued: the batch cannot pass its limit and nothing is refused.
   */
  workload(): { liveWorkers: number; busiestOwnerWorkers: number; worktrees: number } {
    let liveWorkers = this.ports.relay.workerSnapshot(true)?.liveIds.length ?? 0;
    let busiestOwnerWorkers = this.ports.relay.busiestWorkerCount() ?? 0;
    let worktrees = 0;
    for (const owner of this.ports.projects.all()) {
      if (!owner.state.workspace) continue;
      const live = new Set<string>();
      for (const batch of owner.state.batches.keys())
        for (const run of batch.runs()) live.add(run.id);
      liveWorkers += live.size;
      for (const session of owner.state.conversations.sessions)
        busiestOwnerWorkers = Math.max(
          busiestOwnerWorkers,
          this.ports.projects.run(owner, () => owner.state.conversations.liveWorkerCount(session)),
        );
      worktrees += owner.state.worktrees?.worktrees.length ?? 0;
    }
    return { liveWorkers, busiestOwnerWorkers, worktrees };
  }

  /**
   * How Code60 throttles workers right now (issue #923), for `code60_get_worker_slots`: each
   * owner's slot use read from the same state its admission check reads (`ExecutionHost.slots`,
   * `ConversationCoordinator.slots`, a direct batch's run statuses), never counted another way.
   * `lowDisk` is Heartbeat's low-disk pause of scheduled jobs.
   */
  workerSlots(caller: KnowledgeCaller, lowDisk: boolean, now = Date.now()): WorkerSlotsSnapshot {
    // HostKnowledge validates the conversation. Resolve its project and database epoch here.
    // Loaded projects contribute to totals, but assistants have no project binding.
    const visible = new Set<string>();
    if (caller.kind === "project") visible.add(this.ports.projects.resolve(caller).id);
    const { owners, liveWorkers } = this.slotOwners(now);
    return workerSlotsFor(caller, owners, visible, { liveWorkers, lowDisk }, now);
  }

  /** The desktop's Sessions page has no agent caller or project restriction. */
  workerSlotsForPerson(lowDisk: boolean, now = Date.now()): WorkerSlotsSnapshot {
    const { owners, liveWorkers } = this.slotOwners(now);
    return workerSlotsForPerson(owners, { liveWorkers, lowDisk }, now);
  }

  private slotOwners(now: number) {
    const owners: GatheredSlotOwner[] = this.ports.relay.workerSlots().map((entry) => ({
      kind: entry.kind,
      name: entry.name,
      campaign: entry.campaign,
      project: null,
      conversationId: entry.conversationId,
      used: entry.slots.used,
      limit: entry.limit,
      holders: entry.slots.holders,
      lastRefusal: entry.slots.lastRefusal,
    }));
    const limit = this.ports.config()?.maxParallel;
    for (const owner of this.ports.projects.all()) {
      const state = owner.state;
      const workspace = state.workspace;
      // A failed initial config read can leave a workspace open. Neither a project chat
      // nor a batch can launch before the host publishes its first valid config.
      if (!workspace || limit === undefined) continue;
      const project = { id: owner.id, name: basename(workspace.dir) };
      const handles = new Map(
        state.history.map((run) => [run.record.id, run.record.handle?.name] as const),
      );
      const handle = (id: string) => handles.get(id) ?? undefined;
      for (const session of state.conversations.sessions) {
        // The coordinator reads live views from its own project's batches, even for Relay.
        const slots = this.ports.projects.run(owner, () =>
          state.conversations.slots(session, handle, now),
        );
        owners.push({
          kind: "project_chat",
          name: session.title ?? "Chat",
          campaign: null,
          project,
          conversationId: null,
          used: slots.used,
          limit,
          holders: slots.holders,
          lastRefusal: slots.lastRefusal,
        });
      }
      // Recovery can leave an older batch for the same run in history. As in
      // projectSnapshot, only the latest view of each run in this project counts.
      const batches = Array.from(state.batches, ([batch, entry]) => ({
        views: batch.runs(),
        entry,
      }));
      const latest = new Map<string, number>();
      for (const [index, { views }] of batches.entries())
        for (const run of views) latest.set(run.id, index);
      for (const [index, { views, entry }] of batches.entries()) {
        const runs = views.filter(
          (run) =>
            latest.get(run.id) === index && !state.conversations.workerOwner(run.id, workspace.dir),
        );
        if (!runs.length) continue;
        const slots = batchSlots(runs, entry.limit ?? limit, entry.startedAt, handle);
        owners.push({
          kind: "batch",
          name: "Batch",
          campaign: null,
          project,
          conversationId: null,
          used: slots.used,
          limit: entry.limit ?? limit,
          holders: slots.holders,
          lastRefusal: null,
        });
      }
    }
    // Chat workers already have an owner above and are excluded from direct batches.
    // A reservation uses capacity before launch. Only direct batches hold slots on pause.
    let liveWorkers = 0;
    for (const { holders } of owners)
      for (const holder of holders)
        if (holder.holdsSlot && holder.status !== "preparing") liveWorkers++;
    return { owners, liveWorkers };
  }

  /** Currently executing (`status === "running"`) Relay, Custom Assistant, project chat, and worker agents. */
  workingAgentCount(): number {
    let count = this.ports.relay.workingAgentCount() ?? 0;
    for (const owner of this.ports.projects.all()) {
      for (const session of owner.state.conversations.sessions) {
        for (const run of session.chat?.runs() ?? []) {
          if (run.status === "running") count++;
        }
      }
      const workingWorkers = new Set<string>();
      for (const batch of owner.state.batches.keys()) {
        for (const run of batch.runs()) {
          if (run.status === "running") workingWorkers.add(run.id);
        }
      }
      count += workingWorkers.size;
    }
    return count;
  }

  detailSource(
    scope: DetailScope,
    subscriptionId: string,
  ): {
    valid(): void;
    read(allEvents: boolean): DetailPayload;
    version(): string | number;
  } {
    const relay =
      scope.kind === "project" ? undefined : this.ports.relay.owner(scope.conversationId);
    const relayAddress = () => {
      if (this.ports.closing() || !relay || scope.kind === "project")
        throw new Error("This Relay detail generation is no longer available");
      return relay.fileRoot(scope);
    };
    if (scope.kind === "target") {
      const target = relayAddress();
      if (!relay) throw new Error("Relay target details are unavailable");
      return {
        version: () =>
          `${relay.detailVersion(scope.targetId)}:${this.ports.relayFiles.version(subscriptionId)}`,
        valid: () => {
          relayAddress();
        },
        read: () => {
          const snapshot = relay.workerSnapshot(false, scope.targetId);
          const runs = snapshot.runs.filter((run) => run.relay?.targetId === scope.targetId);
          const ids = new Set(runs.map((run) => run.record.id));
          return {
            kind: "target",
            targetId: scope.targetId,
            cwd: target.cwd,
            runs,
            events: snapshot.events.filter((entry) => ids.has(entry.event.runId)),
            ...this.ports.relayFiles.snapshot(subscriptionId),
          };
        },
      };
    }
    if (
      scope.kind === "conversation" &&
      relay?.snapshot(true).conversationId === scope.conversationId
    ) {
      if (scope.projectId !== undefined)
        throw new Error("Relay details cannot inherit a project identity");
      return {
        version: () => `${relay.detailVersion()}:${this.ports.relayFiles.version(subscriptionId)}`,
        valid: () => {
          relayAddress();
        },
        read: () => ({
          kind: "conversation",
          chat: relay.snapshot(),
          ...this.ports.relayFiles.snapshot(subscriptionId),
        }),
      };
    }
    if (!scope.projectId) throw new Error("Project details need the originating project identity");
    const owner = this.ports.projects.byId(scope.projectId);
    const session =
      scope.kind === "conversation"
        ? owner.state.conversations.sessions.find(
            (session) => session.run?.id === scope.conversationId,
          )
        : undefined;
    const valid = () => {
      this.ports.projects.assertCurrent(owner);
      if (this.ports.closing() || owner.epoch !== scope.databaseEpoch)
        throw new Error("This detail database instance is no longer open");
      if (
        scope.kind === "conversation" &&
        (!session ||
          !owner.state.conversations.sessions.includes(session) ||
          session.run?.id !== scope.conversationId ||
          session.chatGeneration !== scope.generation)
      )
        throw new Error("This conversation detail generation is no longer available");
    };
    return {
      valid,
      version: () => owner.state.detailRevision,
      read: (allEvents) =>
        this.ports.projects.run(owner, () => {
          if (scope.kind === "conversation") {
            if (!session) throw new Error("This conversation is no longer available");
            return { kind: "conversation", chat: this.chatSnapshot(session, allEvents) };
          }
          return {
            kind: "project",
            projectId: owner.id,
            databaseEpoch: owner.epoch,
            ...this.projectSnapshot(allEvents),
            ...(owner.state.gitState ? { gitReadiness: owner.state.gitState } : {}),
          };
        }),
    };
  }

  /**
   * Every known project, each loaded one with its runtime's live summary. A loaded project the
   * database could not save comes last, marked `unsaved`.
   */
  private knownProjectEntries(known: readonly ProjectEntry[]): KnownProject[] {
    const loaded = this.ports.projects.all().filter((owner) => owner.key && owner.state.workspace);
    const summary = (owner: ProjectOwner): LoadedProject => ({
      ...(this.ports.loadedOnDemand(owner) ? { onDemand: true as const } : {}),
      active: [...owner.state.batches.values()].some((batch) => batch.active),
      chatIds: owner.state.conversations.sessions.flatMap((session) =>
        session.run ? [session.run.id] : [],
      ),
      workerIds: owner.state.history.map((run) => run.record.id),
      workerSummaries: this.ports.projects.run(owner, () => this.projectSnapshot(false, true).runs),
    });
    const entries: KnownProject[] = known.map((entry) => {
      const owner = loaded.find((candidate) => candidate.state.workspace?.dir === entry.path);
      if (owner) return { ...entry, instanceId: owner.id, loaded: summary(owner) };
      const indexed = this.ports.indexedChats(entry.path);
      return {
        ...entry,
        ...(indexed ? { chats: structuredClone(indexed.chats) } : {}),
        ...(indexed?.unreadable ? { chatsUnreadable: true as const } : {}),
        ...(indexed?.notLoaded ? { chatsNotLoaded: true as const } : {}),
      };
    });
    for (const owner of loaded) {
      const dir = owner.state.workspace?.dir as string;
      if (known.some((entry) => entry.path === dir)) continue;
      entries.push({
        id: owner.id,
        path: dir,
        openedAt: "",
        instanceId: owner.id,
        loaded: summary(owner),
        unsaved: true,
      });
    }
    return entries;
  }

  snapshot(allEvents = true, summaries = false): Snapshot {
    return this.ports.projects.run(this.ports.projects.fallback, () =>
      this.currentSnapshot(allEvents, summaries),
    );
  }

  chatOwner(id: string) {
    return this.ports.projects
      .all()
      .find((owner) =>
        owner.state.conversations.sessions.some((session) => session.run?.id === id),
      );
  }

  chatSnapshot(session: ChatSession, allEvents: boolean, summary = false): OrchestrationChat {
    const owned = [
      ...this.ports.projects.current.state.conversations.dispatchedWorkers(
        session,
        this.ports.projects.current.state.workspace?.dir,
      ),
    ];
    return {
      rewindRevision: session.checkpoints?.revision ?? 0,
      ...(!session.imageDelivery && session.checkpoints?.undoTarget
        ? {
            checkpoint: {
              id: session.checkpoints.undoTarget.id,
              turn: session.checkpoints.undoTarget.turn,
              phase:
                session.checkpoints.undoTarget.phase === "undoing" ||
                session.checkpoints.pendingRewind
                  ? ("undoing" as const)
                  : ("active" as const),
            },
          }
        : {}),
      generation: session.chatGeneration,
      replies: session.replies.snapshot(),
      restored: session.restored,
      ...(session.taskId ? { taskId: session.taskId } : {}),
      ...(session.campaign ? { campaign: { ...session.campaign } } : {}),
      ...(session.title === undefined ? {} : { title: session.title }),
      ...(session.handle ? { handle: session.handle } : {}),
      ...(this.ports.projects.current.state.workspace
        ? {
            kind: "project" as const,
            projectId: this.ports.projects.current.id,
          }
        : {}),
      archived: session.archived,
      ...(session.selectedAt ? { selectedAt: session.selectedAt } : {}),
      workers: owned.map(([id]) => id),
      ...(session.retiredWorkers.size ? { retiredWorkers: [...session.retiredWorkers] } : {}),
      workerLabels: Object.fromEntries(
        owned.flatMap(([id, label]) => (label ? [[id, label]] : [])),
      ),
      run: session.run ?? null,
      directory: session.chatDirectory,
      error: session.chatError,
      events: summary
        ? []
        : (allEvents ? session.chatEvents : session.chatPending).filter(
            (_, index) =>
              session.checkpoints?.visible(
                session.run?.id ?? "",
                (allEvents ? 0 : session.chatEvents.length - session.chatPending.length) + index,
              ) !== false,
          ),
      updates: {
        paused: session.updatesPaused,
        pending: this.ports.projects.current.state.conversations.waitingUpdates(session),
      },
      ...mailboxSummary(
        this.ports.mailbox.waiting(),
        chatMailAddresses({ run: session.run ?? null }),
      ),
      ...queueView(session, summary),
      ...(session.schedules?.list.length ? { schedules: session.schedules.list } : {}),
      ...optionCardView(session.workingState, session.queue),
      ...assistantCardView(workOwnerCards(session, this.ports.relay.changes)),
      activity: session.activity.snapshot(
        session.chat?.runs()[0] ?? null,
        session.chatError,
        [...this.ports.projects.current.state.conversations.workers].filter(
          ([id, worker]) =>
            worker.generation === session.chatGeneration &&
            worker.directory === this.ports.projects.current.state.workspace?.dir &&
            ["queued", "running", "waiting"].includes(this.ports.liveView(id)?.status ?? ""),
        ).length,
      ),
    };
  }

  /** The current project's own view, as its detail stream sends it. */
  projectSnapshot(allEvents: boolean, summary = false): ProjectView {
    const views = new Map(
      [...this.ports.projects.current.state.batches.keys()].flatMap((batch) =>
        batch.runs().map((view) => [view.id, view] as const),
      ),
    );
    const waiting = this.ports.mailbox.waiting();
    return {
      directory: this.ports.projects.current.state.workspace?.dir ?? null,
      runs: this.ports.projects.current.state.history.map((run) => {
        const view = views.get(run.record.id);
        const current =
          view === undefined
            ? run
            : {
                ...run,
                record: {
                  ...run.record,
                  status: view.status,
                  turns: view.turns,
                  ...(view.reason === undefined ? {} : { reason: view.reason }),
                },
                view,
              };
        const replies = this.ports.projects.current.state.replies.get(run.record.id)?.snapshot();
        const result = {
          ...current,
          projectId: this.ports.projects.current.id,
          ...(replies ? { replies } : {}),
          ...mailboxSummary(waiting, workerMailAddresses(run.record.id)),
          ...queueView(this.ports.projects.current.state.workerQueues.get(run.record.id), summary),
        };
        return summary ? summarizeRun(result) : result;
      }),
      liveIds: [...views.keys()],
      // Only live runs' events: a finished run's transcript is read from its saved log, and the
      // project keeps every event since it loaded, which soon outgrows one response (#615).
      events: summary
        ? []
        : (allEvents
            ? this.ports.projects.current.state.events
            : this.ports.projects.current.state.pending
          ).filter((entry) => views.has(entry.event.runId)),
      files: summary ? null : this.ports.projects.current.state.files,
      worktrees: summary ? null : structuredClone(this.ports.projects.current.state.worktrees),
      reviews:
        (summary ? undefined : this.ports.projects.current.state.reviews)?.list().map((review) => {
          const view = summarizeReview(review);
          const checkpoints = this.ports.projects.current.state.conversations.sessions.find(
            (session) => session.run?.id === review.chatId,
          )?.checkpoints;
          return {
            ...view,
            revisions: view.revisions
              .filter((revision) => !checkpoints?.hidden.has(revision.id))
              .map((revision) => ({
                ...revision,
                request: checkpoints?.requestForSource(revision.id),
              })),
            projectId: this.ports.projects.current.id,
            databaseEpoch: this.ports.projects.current.epoch,
          };
        }) ?? [],
    };
  }

  currentSnapshot(allEvents = true, summaries = false): Snapshot {
    const relayWorkers = this.ports.relay.workerSnapshot(summaries);
    const waiting = this.ports.mailbox.waiting();
    const relayRuns = (relayWorkers?.runs ?? []).map((run) => ({
      ...run,
      ...mailboxSummary(waiting, workerMailAddresses(run.record.id)),
    }));
    const known = this.ports.knownProjects();
    const chatSnapshot = (current: ChatSession) => this.chatSnapshot(current, allEvents, summaries);
    return {
      customAgents: this.ports.relay.summaries() ?? [],
      customAgentError: this.ports.relay.error,
      ...(summaries
        ? { summaryOnly: true as const, detailRevisions: this.ports.details.revisions() }
        : {}),
      versions: {
        ...INFERENCE_VERSIONS,
        code60: CODE60_VERSION,
        databaseSchema: SCHEMA,
        runRecordFormat: RUN_RECORD_FORMAT,
        acpProtocol: ACP_PROTOCOL_VERSION,
        mcpProtocol: MCP_PROTOCOL_VERSION,
        electron: process.versions.electron ?? null,
        chromium: process.versions.chrome ?? null,
        node: process.versions.node,
      },
      openWith: hostPlatform().openWith !== null,
      chats: [
        // Relay and each Custom Assistant.
        ...this.ports.relay
          .snapshots(summaries)
          .map((chat) => ({ ...chat, ...mailboxSummary(waiting, chatMailAddresses(chat)) })),
        ...this.ports.projects
          .all()
          .filter((owner) => owner.state.workspace)
          .flatMap((owner) =>
            this.ports.projects.run(owner, () =>
              this.ports.projects.current.state.conversations.sessions
                .filter((session) => session.run)
                .map(chatSnapshot),
            ),
          ),
      ],
      workers: [
        ...this.ports.projects.all().flatMap((owner) => [
          ...new Set([
            // Registrations of replaced chats too, plus each chat's released workers.
            ...owner.state.conversations.workers.keys(),
            ...owner.state.conversations.sessions.flatMap((session) => [
              ...owner.state.conversations.generationWorkers(session).keys(),
            ]),
          ]),
        ]),
        ...(relayWorkers?.runs.map((run) => run.record.id) ?? []),
      ],
      orchestration: { ...this.ports.orchestration() },
      agentSetup: {
        ...this.ports.agentSetup.snapshot(),
        management: {
          blockedReason: this.ports.providerMutation()
            ? "Wait for the provider change to finish"
            : this.ports.agentSetup.snapshot().session
              ? "Finish or cancel provider setup first"
              : null,
          primaryBlockedReason:
            this.ports.agentSetup.enabled.length === 1 && this.ports.hasBusyWork()
              ? "Finish or stop active agent work before disconnecting the only provider"
              : null,
          busyProviders: this.ports.busyProviders(),
        },
      },
      modelDefaults: this.ports.modelDefaults.snapshot(),
      codeModeOff: this.ports.codeModeOff(),
      revision: this.ports.revision(),
      database: this.ports.database()?.path ?? null,
      databaseError: this.ports.databaseError(),
      databaseEpoch: this.ports.projects.databaseEpoch,
      knownProjects: this.knownProjectEntries(known),
      openWorktreeCount: this.openWorktreeCount(),
      commands: this.ports.database() ? structuredClone(this.ports.commands()) : [],
      ...(this.ports.database() ? { pluginRevisions: this.ports.plugins().revisions() } : {}),
      ...waitingHomeOpens(this.ports.campaignHomeRequests()),
      agents: this.ports.agentSetup.complete ? this.ports.agentSetup.enabled : [],
      defaultAgent: this.ports.agentSetup.record?.primary ?? "",
      maxParallel: this.ports.config()?.maxParallel ?? 4,
      turnTimeout: this.ports.config()?.turnTimeout ?? "30m",
      runs: relayRuns,
      liveIds: relayWorkers?.liveIds ?? [],
      active: this.ports.active(),
      warnings: [
        ...this.ports.projects.current.state.warnings,
        // Every open project's own warnings, each named by its project: none is selected.
        ...this.ports.projects.all().flatMap((owner) => {
          const dir = owner.state.workspace?.dir;
          return owner === this.ports.projects.current
            ? []
            : owner.state.warnings.map((warning) =>
                dir ? `${basename(dir)}: ${warning}` : warning,
              );
        }),
        ...this.ports.projectSessionWarnings(),
      ],
      events: relayWorkers?.events ?? [],
      polling: this.ports.poller.snapshot(),
      prompts: promptStates(
        this.ports.config()?.prompts ?? DEFAULT_PROMPT_TEMPLATES,
        this.ports.savedPrompts(),
      ),
    };
  }
}
