import { createHash, randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ChatUndoResult,
  OrchestrationChatAction,
  OrchestrationChatResult,
  OrchestrationProvider,
  PromptTemplates,
} from "../bridge/index.js";
import {
  BUILTIN_COMMANDS,
  isChatQueueAction,
  isMemoryTool,
  type MemoryTool,
  parseOrchestrationChatAction,
  type SavedChat,
} from "../bridge/index.js";
import type { ModeChange, PromptSender } from "../core/index.js";
import {
  ACTIVE_STATUSES,
  type AgentMcpServer,
  agentActor,
  buildHandoffPrompt,
  type Config,
  type CoreDeps,
  type DescribedText,
  type Orchestrator,
  personActionSender,
  prepareOrchestrationChat,
  type RunEvent,
  type RunView,
  readOrchestrationChat,
  type Workspace,
} from "../core/index.js";
import { diagnosticMessage } from "../platform/index.js";
import type { AgentSetup } from "./agent-setup.js";
import type { ApplicationAgents as RelayRuntime } from "./application-agents.js";
import { ChatCheckpoints } from "./chat-checkpoints.js";
import { ChatMessages, restoreQueue } from "./chat-messages.js";
import { savedChatReferences } from "./chat-reference.js";
import { chatSchedules, isScheduleAction, runScheduleAction } from "./chat-schedule-actions.js";
import { ChatStore } from "./chat-store.js";
import { ChatTitles } from "./chat-titles.js";
import { releaseTranscript, transcriptsToRelease } from "./chat-transcripts.js";
import type { DesktopDialogs } from "./controller.js";
import { type ChatSession, chatMemoryKey } from "./conversation-coordinator.js";
import type { ScheduleHub } from "./conversation-schedules.js";
import type { DiffReads as DiffReadsType } from "./diff-reads.js";
import { FactoryTurns } from "./factory-turns.js";
import type { HelperDirectory } from "./helper-directory.js";
import { hostAgentMessages } from "./host-agent-messages.js";
import type { HostChatChanges } from "./host-chat-changes.js";
import type { HostChatTools } from "./host-chat-tools.js";
import type { HostKnowledge } from "./host-knowledge.js";
import type { HostMailbox } from "./host-mailbox.js";
import { chatContextOf } from "./host-messages.js";
import type { HostPlans } from "./host-plans.js";
import type { ProjectOwner, Projects } from "./host-project-state.js";
import type { HostReviews } from "./host-reviews.js";
import { logProjectId } from "./log-store.js";
import type { McpConnectorRole } from "./mcp-configuration.js";
import { createMcpGateway, recordGatewayCall } from "./mcp-gateway.js";
import type { McpRuntime } from "./mcp-runtime.js";
import type { MemoryService } from "./memory-service.js";
import { MemoryToolHost } from "./memory-tool-host.js";
import type { ModelDefaults } from "./model-defaults.js";
import { PlanStore } from "./plans.js";
import { projectChatRoot } from "./project-search-reader.js";
import type { ProjectDatabase } from "./projects.js";
import { commandIdentity } from "./provider-catalog.js";
import { formatProviderHandoffNote, formatProviderHandoffSummary } from "./provider-handoff.js";
import { hostSpecChats } from "./spec-chat-host.js";
import { taskDelivery } from "./task-context.js";

/** What project chat lifecycle reads from the application host that owns it. */
export interface HostChatsPorts {
  /**
   * Runs an operation with the project a request names loaded and held. A stored ID of a
   * project that is not loaded loads it; any other ID runs the operation as it is.
   */
  withProject<T>(projectId: string, operation: () => Promise<T>): Promise<T>;
  deps: CoreDeps;
  dialogs: DesktopDialogs;
  helpers: HelperDirectory;
  projects: Projects;
  relay: RelayRuntime;
  /** The conversations' lasting mailboxes, where messages between agents are posted. */
  mailbox: Pick<HostMailbox, "post" | "list">;
  /** The schedules each chat owns, by the chat's id. */
  schedules?: ScheduleHub;
  memory: MemoryService;
  agentSetup: AgentSetup;
  modelDefaults: ModelDefaults;
  diffReads: DiffReadsType;
  planning: HostPlans;
  reviewing: HostReviews;
  knowledgeModel: HostKnowledge;
  chatTools: HostChatTools;
  /** Lands chat changes saved apart by earlier builds into the project folder. */
  changes: Pick<HostChatChanges, "landLegacy">;
  closing(): boolean;
  forceClosing(): boolean;
  readonly config: Config | undefined;
  readConfig(): Promise<Config>;
  readonly database: ProjectDatabase | undefined;
  requireDatabase(): ProjectDatabase;
  requireWorkspace(): Workspace;
  requireEnabled(provider: string): void;
  readonly orchestration: OrchestrationProvider;
  orchestrationAutoApproval(): boolean;
  /** True while the Relay view, not a project, is selected. */
  activePrompts(): PromptTemplates;
  revision(): number;
  /** Advances and returns the snapshot revision. */
  nextRevision(): number;
  liveView(id: string): RunView | undefined;
  /** Whether a view shows this project's conversation with this run ID. */
  watchesChat(projectId: string, runId: string): boolean;
  /** Fresh per-session MCP connector resources for a role. */
  connectorResources(role: McpConnectorRole, root?: string): ReturnType<McpRuntime["factory"]>;
  changeHarnessMode(id: string, change: ModeChange, chat: boolean): Promise<void>;
  saveModelDefault(id: string, chat: boolean): Promise<void>;
  /** Serializes with every other lifecycle action. */
  exclusive<T>(operation: () => Promise<T>): Promise<T>;
  /** Publishes a new snapshot for the current project, or the one named. */
  changed(projectId?: string | null): void;
}

/** Project chat sessions: persistence, start, continuation, provider switch, undo and human actions. */
export class HostChats {
  readonly factoryTurns = new FactoryTurns();
  constructor(private readonly ports: HostChatsPorts) {}

  readonly messages = new ChatMessages({
    exclusive: (operation) => this.ports.exclusive(operation),
    conversations: () => this.ports.projects.current.state.conversations,
    session: (id) => this.chatSession(id),
    command: (name) =>
      this.ports.requireDatabase().command(name) ??
      BUILTIN_COMMANDS.find((entry) => entry.name === name),
    references: (references, runId) =>
      savedChatReferences(references, (id) => {
        const store = this.ports.reviewing.reviewStore(this.ports.requireWorkspace().dir);
        if (store.get(id).chatId !== runId)
          throw new Error("The reference belongs to another chat");
        return store;
      }),
    checkpointWorkers: (session) => {
      const conversations = this.ports.projects.current.state.conversations;
      return [...conversations.generationWorkers(session)].map(([runId, worker]) => {
        const view = this.ports.liveView(runId);
        const live = view && (view.status === "running" || view.status === "waiting");
        // A released worker ended after its last saved turn.
        const turns = view?.turns ?? (conversations.workers.has(runId) ? 0 : worker.reportedTurn);
        return { runId, turn: turns + (live ? 0 : 1) };
      });
    },
    workspaceDir: () => this.ports.projects.current.state.workspace?.dir ?? null,
    ensureChatHistory: (session) => this.ensureChatHistory(session),
    chatCheckpoints: (session) => this.chatCheckpoints(session),
    saveChat: (session) => this.saveChat(session),
    persistChatSoon: (session) => this.persistChatSoon(session),
    continueChat: (...args) => this.continueChat(...args),
    pausePlan: (session, reason) => this.ports.planning.pausePlan(session, reason),
    closing: () => this.ports.closing(),
    changed: () => this.ports.changed(),
  });
  /** The project's Work Owners: one per spec, from its writing to its merge. */
  readonly specChats = hostSpecChats(this, () => this.ports);
  readonly agentMessages = hostAgentMessages(this.specChats, () => this.ports);

  readonly titles = new ChatTitles({
    agents: () => this.ports.deps.agents,
    titleAgent: () => {
      const name = this.ports.orchestration.provider;
      const agent = name ? this.ports.config?.agents[name] : undefined;
      if (!name || !agent) return undefined;
      return this.ports.helpers.use().then((cwd) => ({ name, command: agent.command, cwd }));
    },
    titlePrompt: () => this.ports.activePrompts()["utility.chat-title"],
    persistChatSoon: (session) => this.persistChatSoon(session),
    closing: () => this.ports.closing(),
    changed: () => this.ports.changed(),
  });

  planTimingFailure = false;

  readonly reportPlanTimingFailure = () => {
    if (this.planTimingFailure) return;
    this.planTimingFailure = true;
    this.ports.changed(null);
  };

  openPlanStore(root: string, chatId: string) {
    return PlanStore.open(root, chatId, false, {
      now: () => this.ports.deps.clock.now().getTime(),
      onTimingError: this.reportPlanTimingFailure,
    });
  }

  /** The Operating Contract, a spec or workflow chat's rules, then project knowledge. */
  private chatPromptContext(session: ChatSession, promptId?: string): DescribedText {
    const contract = this.ports.activePrompts()["contract.operating"];
    if (promptId === "spec.chat-decision")
      return chatContextOf({ spec: session.spec, deciding: true }, contract, "");
    return chatContextOf(session, contract, this.ports.knowledgeModel.knowledgeContext(session));
  }

  async saveChat(
    session: ChatSession,
    override?: { provider: string; commandHash: string },
  ): Promise<void> {
    const run = session.run;
    const provider = override?.provider ?? session.saved?.provider ?? run?.agent;
    const command = provider ? this.ports.config?.agents[provider]?.command : undefined;
    if (!this.ports.projects.current.state.chatStore || !run || !session.chatDirectory || !provider)
      return;
    const saved: SavedChat = {
      format: 1,
      directoryId: basename(session.chatDirectory),
      runId: run.id,
      provider,
      commandHash:
        override?.commandHash ??
        session.saved?.commandHash ??
        createHash("sha256").update(JSON.stringify(command)).digest("hex"),
      ...(session.title === undefined ? {} : { title: session.title }),
      ...(session.title && session.titleSource ? { titleSource: session.titleSource } : {}),
      archived: session.archived,
      selectedAt: session.selectedAt,
      tasks: session.tasks,
      ...(session.taskId ? { taskId: session.taskId } : {}),
      ...(session.retiredWorkers.size
        ? { retiredWorkers: [...session.retiredWorkers].slice(-10_000) }
        : {}),
      ...(session.integration ? { integration: session.integration } : {}),
      ...(session.spec ? { spec: session.spec } : {}),
      ...(session.workflow ? { workflow: session.workflow } : {}),
      ...(session.queue.length ? { queue: session.queue } : {}),
    };
    await this.ports.projects.current.state.chatStore.save(saved);
    session.saved = saved;
  }

  persistChatSoon(session: ChatSession): void {
    void this.ports
      .exclusive(async () => {
        if (
          session.revoked ||
          !this.ports.projects.current.state.conversations.sessions.includes(session)
        )
          return;
        await this.saveChat(session);
      })
      .catch(() => {
        session.chatError =
          "Chat context could not be saved. Inspect the conversation before continuing; do not resend completed work.";
        this.ports.changed();
      });
  }

  async chatHistory(saved: SavedChat, includeEvents = true) {
    const store = this.ports.projects.current.state.chatStore;
    if (!store) throw new Error("Chat storage is unavailable");
    const directory = await store.directory(saved.directoryId);
    const result = await readOrchestrationChat(
      {
        ...this.ports.deps,
        fs: {
          ...this.ports.deps.fs,
          readFile: (path) => store.readHistory(saved.directoryId, saved.runId, path),
        },
      },
      directory,
      saved.runId,
      includeEvents,
    );
    if (result.record.agent !== saved.provider) throw new Error("Saved chat provider mismatch");
    return result;
  }

  /** Loads a restored chat's saved history, failing rather than continuing without it. */
  async ensureChatHistory(session: ChatSession) {
    await this.loadChatHistory(session);
    if (session.restored && session.saved && session.chatDirectory && !session.historyLoaded)
      throw new Error("Saved chat history could not be loaded. Reopen the chat and try again.");
  }

  async loadChatHistory(session: ChatSession) {
    if (!session.restored || session.historyLoaded || !session.saved || !session.chatDirectory)
      return;
    const { events } = await this.chatHistory(session.saved);
    await this.chatCheckpoints(session);
    session.plans = await this.openPlanStore(session.chatDirectory, session.saved.runId);
    await session.openWorkingState(session.chatDirectory, this.ports.deps.clock);
    const released = session.releasedRevision;
    session.chatEvents = events.map((event) => ({
      revision: released ?? this.ports.nextRevision(),
      event,
    }));
    session.releasedRevision = undefined;
    session.replies.reset(
      events.filter(
        (_, index) => session.checkpoints?.visible(session.saved?.runId ?? "", index) !== false,
      ),
    );
    session.chatPending = [...session.chatEvents];
    session.historyLoaded = true;
  }

  async sendTask(
    session: ChatSession,
    text: string,
    origin?: "automatic" | PromptSender,
    taskId: string | null | undefined = session.taskId,
    deliveredText?: string,
  ): Promise<{ dispatched: Promise<boolean> }> {
    const task = session.tasks.find((task) => task.id === taskId);
    if (task && task.project !== (this.ports.projects.current.state.workspace?.dir ?? null))
      throw new Error("Open the originating task's project before delivering its updates");
    const previous = session.taskId;
    const deliveries = task?.deliveries ? [...task.deliveries] : [];
    session.taskId = taskId ?? undefined;
    if (task) task.deliveries = [...deliveries, (session.run?.turns ?? 0) + 1];
    session.deliveryPending = true;
    try {
      await this.saveChat(session);
      return {
        dispatched: this.ports.projects.current.state.conversations.send(
          session,
          text,
          origin,
          deliveredText,
          taskId ?? null,
        ),
      };
    } catch (cause) {
      session.taskId = previous;
      if (task) task.deliveries = deliveries;
      this.persistChatSoon(session);
      throw cause;
    } finally {
      session.deliveryPending = false;
    }
  }

  async chatCheckpoints(session: ChatSession): Promise<ChatCheckpoints> {
    if (!session.chatDirectory) throw new Error("This chat cannot create a safe file checkpoint");
    session.checkpoints ??= await ChatCheckpoints.open(
      join(session.chatDirectory, "checkpoints"),
      this.ports.deps.git.tasks,
    );
    return session.checkpoints;
  }

  private memoryTools: MemoryToolHost | undefined;

  /**
   * The explicit memory tools for a project chat, scoped to that chat's own memory conversation
   * (`SEC-1.3.10`). Routed here rather than from `HostChatTools` because this facade already owns
   * the memory service and the confirmation dialogs the write tools gate on, and attaches every
   * chat under the same `chatMemoryKey`.
   */
  private callMemoryTool(name: MemoryTool, args: unknown, session: ChatSession): Promise<unknown> {
    this.ports.projects.current.state.conversations.assertCurrent(session);
    if (!session.chatDirectory) throw new Error("This chat's memory is unavailable.");
    this.memoryTools ??= new MemoryToolHost(this.ports.memory, (presentation, detail) =>
      this.ports.dialogs.confirm(presentation, detail),
    );
    return this.memoryTools.call(
      name,
      args,
      `project:${chatMemoryKey(session.chatDirectory, session.checkpoints?.revision)}`,
    );
  }

  private async mcpAgentServer(session: ChatSession): Promise<AgentMcpServer[]> {
    if (!session.mcpGateway) {
      const owner = this.ports.projects.current;
      session.mcpGateway = await createMcpGateway(
        (name, args, signal) =>
          this.ports.projects.run(owner, async () => {
            this.ports.projects.assertCurrent(owner);
            if (this.ports.closing()) throw new Error("Code60 is shutting down");
            if (session.revoked) throw new Error("This orchestration chat is no longer current");
            const result = isMemoryTool(name)
              ? await this.callMemoryTool(name, args, session)
              : await this.ports.chatTools.callChatTool(name, args, session, signal);
            this.ports.projects.assertCurrent(owner);
            return result;
          }),
        (call) => recordGatewayCall(session.chat, call),
      );
    }
    return [
      {
        name: "code60",
        command: process.execPath,
        args: [fileURLToPath(new URL("./mcp-server.js", import.meta.url))],
        env: [
          { name: "CODE60_MCP_GATEWAY_URL", value: session.mcpGateway.url },
          { name: "CODE60_MCP_GATEWAY_TOKEN", value: session.mcpGateway.token },
        ],
      },
    ];
  }

  async closeMcpGateway(session: ChatSession): Promise<void> {
    session.browserTurn = undefined;
    session.activity.invalidate();
    const gateway = session.mcpGateway;
    const browser = session.browser;
    const results = await Promise.allSettled([gateway?.close(), browser?.shutdown()]);
    if (results.some((result) => result.status === "rejected"))
      throw new Error("This chat's browser or tool connection could not be stopped.");
    if (session.browser === browser) {
      session.browser = undefined;
      session.browserChat = undefined;
    }
    if (session.mcpGateway === gateway) session.mcpGateway = undefined;
  }

  /** Provider/database changes replace all chats; switching projects leaves them alive. */
  async syncOrchestrationChat(restart = false): Promise<void> {
    await this.ports.memory.syncProvider();
    await this.ports.relay.sync(
      this.ports.agentSetup.complete ? (this.ports.orchestration.provider ?? undefined) : undefined,
      this.ports.config
        ? {
            ...this.ports.config,
            agents: Object.fromEntries(
              Object.entries(this.ports.config.agents).filter(([id]) =>
                this.ports.agentSetup.enabled.includes(id),
              ),
            ),
          }
        : undefined,
    );
    // Application-wide: every open project's chat is synchronized, and a restart applies to
    // the caller's project only; outside a scope no chat restarts.
    const current = this.ports.projects.scope;
    // A window loads a chat's history when it opens the chat.
    for (const owner of this.ports.projects.all())
      await this.ports.projects.run(owner, () =>
        this.syncProjectChat(restart && owner === current, false),
      );
  }

  async syncProjectChat(restart: boolean, loadHistory = true): Promise<void> {
    const workspace = this.ports.projects.current.state.workspace;
    if (!workspace) return;
    const provider = this.ports.orchestration.provider;
    const agent = provider ? this.ports.config?.agents[provider] : undefined;
    const key = JSON.stringify([
      this.ports.database?.path,
      provider,
      agent?.command,
      this.ports.agentSetup.complete,
    ]);
    if (!restart && key === this.ports.projects.current.state.chatKey) return;
    const root = this.ports.database
      ? projectChatRoot(this.ports.database.path, workspace.dir)
      : undefined;
    // Without a restart the saved chats are read again, so a fixed registry recovers.
    if (!restart || this.ports.projects.current.state.chatStore?.root !== root)
      this.ports.projects.current.state.chatRegistryLoaded = false;
    const loadSaved = !restart && !!root && !this.ports.projects.current.state.chatRegistryLoaded;
    if (restart) {
      const previous = this.ports.projects.current.state.conversations.current;
      await this.disposeChat(previous);
      this.ports.projects.current.state.conversations.replace(previous, workspace.dir);
    } else {
      await Promise.all(
        this.ports.projects.current.state.conversations.sessions.map((session) =>
          this.disposeChat(session),
        ),
      );
      this.ports.projects.current.state.conversations.replace();
    }
    this.ports.projects.current.state.chatKey = key;
    if (this.ports.projects.current.state.chatStore?.root !== root)
      this.ports.projects.current.state.chatStore = root ? new ChatStore(root) : undefined;
    if (
      loadSaved &&
      this.ports.projects.current.state.chatStore &&
      provider &&
      this.ports.agentSetup.complete
    ) {
      const { chats, errors } = await this.ports.projects.current.state.chatStore
        .load()
        .catch(() => ({
          chats: [],
          errors: [
            "Saved chats could not be opened safely. Their files were preserved; repair the private chat storage or start a new chat.",
          ],
        }));
      this.ports.projects.current.state.chatRegistryLoaded = true;
      this.ports.projects.current.state.warnings.push(...errors);
      if (chats.length) {
        this.ports.projects.current.state.conversations.sessions = [];
        for (const saved of chats) {
          const session = this.ports.projects.current.state.conversations.create();
          session.saved = saved;
          session.title = saved.title;
          // A title saved before sources were recorded may be a person's rename, so protect it.
          session.titleSource = saved.titleSource ?? (saved.title ? "person" : undefined);
          session.archived = saved.archived;
          // Drop what chats saved with a tactic still carry.
          session.tasks = saved.tasks.map(
            ({ tactic: _tactic, cleared: _cleared, ...task }) => task,
          );
          for (const id of saved.retiredWorkers ?? []) session.retiredWorkers.add(id);
          session.taskId = saved.taskId;
          session.spec = saved.spec;
          session.workflow = saved.workflow;
          session.integration = saved.integration;
          session.selectedAt = saved.selectedAt;
          session.restored = true;
          session.updatesPaused = true;
          restoreQueue(session, saved.queue);
          try {
            session.chatDirectory = await this.ports.projects.current.state.chatStore.directory(
              saved.directoryId,
            );
            this.bindSchedules(session);
            const { record } = await this.chatHistory(saved, false);
            session.historyRun = {
              id: record.id,
              agent: record.agent,
              status: record.status,
              turns: record.turns,
              branch: record.branch,
              worktree: record.worktree,
              pending: [],
              modeChanging: false,
              stopping: false,
              ...(record.reason === undefined ? {} : { reason: record.reason }),
              ...(record.sessionState ? { sessionState: record.sessionState } : {}),
            };
          } catch {
            session.historyRun = {
              id: saved.runId,
              agent: saved.provider,
              status: "interrupted",
              turns: 0,
              branch: null,
              worktree: session.chatDirectory ?? "",
              pending: [],
              modeChanging: false,
              stopping: false,
            };
            session.chatError =
              "Saved chat history is missing or unsafe. Its files were preserved. Start a new chat, or repair the saved files before continuing.";
          }
        }
        // Chats saved by builds that kept their changes apart hand them to the project once.
        const legacy = this.ports.projects.current.state.conversations.sessions.filter(
          (session) => session.integration,
        );
        void legacy.reduce(
          (previous, session) => previous.then(() => this.ports.changes.landLegacy(session)),
          Promise.resolve(),
        );
        const available = this.ports.projects.current.state.conversations.sessions
          .filter((session) => !session.archived)
          .sort((a, b) => b.selectedAt - a.selectedAt);
        const selected = available[0];
        if (selected) {
          this.ports.projects.current.state.conversations.current = selected;
          if (loadHistory)
            await this.loadChatHistory(selected).catch(() => {
              selected.chatError =
                "Saved chat history or plans could not be read safely. Files were preserved; repair them or start a new chat.";
            });
          this.ports.changed();
          return;
        }
        this.ports.projects.current.state.conversations.create();
      } else if (errors.length) {
        this.ports.projects.current.state.conversations.current.chatError =
          errors[0] ?? "Saved chats are unavailable.";
        this.ports.changed();
        return;
      }
    }
    // Project chats start only on explicit creation or restart.
    if (restart) await this.startChat(this.ports.projects.current.state.conversations.current);
  }

  /** Frees transcripts nobody is reading from chats with no live session (#677). */
  releaseChats(): void {
    const { sessions, current } = this.ports.projects.current.state.conversations;
    for (const session of transcriptsToRelease(sessions, current, (session) =>
      this.releasable(session),
    ))
      releaseTranscript(session);
  }

  /** Whether the chat's transcript is loaded, saved in full and unused by any session or view. */
  private releasable(session: ChatSession): boolean {
    const conversations = this.ports.projects.current.state.conversations;
    const run = session.run;
    return (
      session.historyLoaded &&
      !session.chat &&
      !!session.saved &&
      !!session.chatDirectory &&
      !!this.ports.projects.current.state.chatStore &&
      !session.revoked &&
      !session.rewinding &&
      !conversations.hasPendingDelivery(session) &&
      ![...conversations.workers].some(
        ([id, worker]) =>
          worker.generation === session.chatGeneration &&
          ACTIVE_STATUSES.has(this.ports.liveView(id)?.status ?? "finished"),
      ) &&
      !!run &&
      !this.ports.watchesChat(this.ports.projects.current.id, run.id)
    );
  }

  async disposeChat(session: ChatSession): Promise<void> {
    // Revoke capabilities before awaiting any background process cleanup.
    this.ports.projects.current.state.conversations.revoke(session);
    session.titleTask?.abort.abort();
    await session.titleTask?.done;
    await this.closeMcpGateway(session);
    await session.chat?.shutdown(this.ports.forceClosing());
    for (const dispose of session.chatDisposers) dispose();
    session.chatDisposers = [];
  }

  async startChat(session: ChatSession): Promise<void> {
    const launchEpoch = this.ports.projects.current.state.launchEpoch;
    const provider = this.ports.orchestration.provider;
    const config = this.ports.config;
    if (
      !this.ports.database ||
      !provider ||
      !config ||
      !this.ports.agentSetup.complete ||
      !this.ports.agentSetup.enabled.includes(provider)
    ) {
      this.ports.changed();
      return;
    }
    if (!Object.hasOwn(config.agents, provider)) {
      session.chatError = `Unavailable orchestration provider: ${provider}`;
      this.ports.changed();
      return;
    }
    // Paths are generated by the main process, never accepted from the renderer or agent.
    const directory = join(
      this.ports.projects.current.state.chatStore?.root ??
        join(dirname(this.ports.database.path), ".code60_workspace"),
      randomUUID(),
    );
    session.chatDirectory = directory;
    this.bindSchedules(session);
    try {
      await session.openWorkingState(directory, this.ports.deps.clock);
      const mcpServers = await this.mcpAgentServer(session);
      const chat = await prepareOrchestrationChat(
        this.ports.memory.attach(
          this.ports.deps,
          "project",
          this.ports.projects.current.state.workspace?.dir ?? null,
          chatMemoryKey(directory),
        ),
        directory,
        provider,
        config,
        {
          mcpServers,
          sessionResources: this.ports.connectorResources(
            "project-chat",
            this.ports.projects.current.state.workspace?.dir,
          ),
          orchestrationAutoApproval: this.ports.orchestrationAutoApproval,
          initialSettings: this.ports.modelDefaults.selections(provider, "orchestrator"),
          promptContext: (id) => this.chatPromptContext(session, id),
          identity: agentActor("chat"),
          trace: () => ({ traceId: basename(directory), chatId: basename(directory) }),
          usageAttribution: {
            surface: "project-chat",
            conversationId: basename(directory),
            ...(this.ports.projects.current.state.workspace?.dir
              ? { projectId: logProjectId(this.ports.projects.current.state.workspace.dir) }
              : {}),
          },
        },
      );
      this.attachChat(session, chat);
      if (this.ports.closing() || launchEpoch !== this.ports.projects.current.state.launchEpoch) {
        await chat.shutdown(this.ports.forceClosing());
        await this.closeMcpGateway(session);
        return;
      }
      session.selectedAt = Date.now();
      await this.saveChat(session);
      chat.start();
    } catch (error) {
      await session.chat?.shutdown();
      await this.closeMcpGateway(session);
      session.chatError = diagnosticMessage(error);
    }
    this.ports.changed();
  }

  private attachChat(session: ChatSession, chat: Orchestrator): void {
    session.chat = chat;
    const gateway = session.mcpGateway;
    void chat.done
      .finally(() => this.factoryTurns.close(chat))
      .then(async () => {
        const browser = session.browserChat === chat ? session.browser : undefined;
        await Promise.all([gateway?.close(), browser?.shutdown()]);
        if (session.browserChat === chat && session.browser === browser) {
          session.browser = undefined;
          session.browserChat = undefined;
          session.browserTurn = undefined;
        }
        if (session.mcpGateway === gateway) session.mcpGateway = undefined;
      })
      .catch(() => {});
    session.chatDisposers = [
      chat.onEvent(
        this.ports.projects.bind((event) => {
          if (session.chat === chat) {
            this.factoryTurns.observe(event, chat, session.spec?.id);
            if (event.type === "prompt") session.browserTurn = event.turn;
            if (
              event.type === "turnEnd" ||
              (event.type === "status" && !ACTIVE_STATUSES.has(event.status))
            ) {
              session.browserTurn = undefined;
              if (event.type !== "turnEnd" || event.stopReason !== "end_turn")
                void session.browser?.cancel().catch(() => {
                  session.chatError = "Browser cleanup requires retry.";
                  this.ports.changed();
                });
            }
          }
          session.activity.event(event);
          session.replies.event(event);
          if (
            session.plans?.active() &&
            ((event.type === "status" &&
              ["failed", "timed_out", "cancelled", "interrupted"].includes(event.status)) ||
              (event.type === "turnEnd" && event.stopReason !== "end_turn"))
          ) {
            this.ports.projects.current.state.conversations.pause(session);
            void this.ports
              .exclusive(async () => {
                await this.ports.planning.pausePlan(
                  session,
                  "The plan conversation stopped or failed.",
                );
                this.ports.changed();
              })
              .catch((cause: unknown) => {
                session.chatError = diagnosticMessage(cause);
                this.ports.changed();
              });
          }
          this.ports.changed();
          const entry = { revision: this.ports.revision(), event };
          session.chatEvents.push(entry);
          session.chatPending.push(entry);
          if (event.type === "sessionState" && event.state.info?.title)
            this.titles.applyAgentTitle(session, event.state.info.title);
          if (event.type === "turnEnd" && event.stopReason === "end_turn")
            this.titles.titleChat(session);
          if (
            event.type === "turnEnd" ||
            (event.type === "status" && !ACTIVE_STATUSES.has(event.status))
          )
            this.persistChatSoon(session);
          if (event.type === "status" && event.status === "idle") {
            // First, so queued human messages take the free turn before plans and feedback.
            this.ports.projects.current.state.conversations.scheduleUpdates();
            this.ports.planning.schedulePlans();
            this.ports.reviewing.scheduleFeedback();
          }
        }),
      ),
      chat.onChange(
        this.ports.projects.bind(() => {
          if (chat.runs()[0]?.stopping) session.activity.invalidate();
          this.ports.changed();
        }),
      ),
      chat.onWarning(
        this.ports.projects.bind((warning) => {
          session.chatError = warning;
          session.activity.invalidate();
          this.ports.changed();
        }),
      ),
    ];
  }

  async continueChat(
    session: ChatSession,
    text: string,
    origin: "automatic" | PromptSender | undefined,
    deliveredText: string | undefined,
    taskId: string,
  ): Promise<void> {
    if (
      !this.ports.projects.current.state.chatStore ||
      !session.saved ||
      !session.chatDirectory ||
      !this.ports.config
    )
      throw new Error("Saved chat context is unavailable");
    const saved = session.saved;
    this.ports.requireEnabled(saved.provider);
    const command = this.ports.config.agents[saved.provider]?.command;
    if (
      !command ||
      createHash("sha256").update(JSON.stringify(command)).digest("hex") !== saved.commandHash
    )
      throw new Error(
        "This chat's provider command changed. Restore its verified provider or start a new chat.",
      );
    const directory = await this.ports.projects.current.state.chatStore.directory(
      saved.directoryId,
    );
    const { record, events, agentAlive } = await this.chatHistory(saved);
    if (ACTIVE_STATUSES.has(record.status) || agentAlive)
      throw new Error(
        "The saved chat still has a live owning or agent process. Stop it before continuing.",
      );
    const task = session.tasks.find((task) => task.id === taskId);
    if (!task || task.project !== (this.ports.projects.current.state.workspace?.dir ?? null))
      throw new Error("Open the originating task's project before continuing");
    if (session.restored) {
      await this.loadChatHistory(session);
      session.plans = await this.openPlanStore(directory, record.id);
    }
    const previousTask = session.taskId;
    session.taskId = taskId;
    const deliveries = task.deliveries ? [...task.deliveries] : [];
    task.deliveries = [...deliveries, record.turns + 1];
    try {
      await this.saveChat(session);
    } catch (cause) {
      session.taskId = previousTask;
      task.deliveries = deliveries;
      throw cause;
    }
    let chat: Orchestrator | undefined;
    try {
      for (const dispose of session.chatDisposers) dispose();
      session.chatDisposers = [];
      await this.closeMcpGateway(session);
      chat = await prepareOrchestrationChat(
        this.ports.memory.attach(
          this.ports.deps,
          "project",
          this.ports.projects.current.state.workspace?.dir ?? null,
          chatMemoryKey(directory, session.checkpoints?.revision),
        ),
        directory,
        saved.provider,
        this.ports.config,
        {
          recovery: record,
          orchestrationAutoApproval: this.ports.orchestrationAutoApproval,
          initialSettings: this.ports.modelDefaults.selections(saved.provider, "orchestrator"),
          mcpServers: await this.mcpAgentServer(session),
          sessionResources: this.ports.connectorResources(
            "project-chat",
            this.ports.projects.current.state.workspace?.dir,
          ),
          promptContext: (id) => this.chatPromptContext(session, id),
          identity: agentActor("chat"),
          trace: () => ({ traceId: basename(directory), chatId: basename(directory) }),
          usageAttribution: {
            surface: "project-chat",
            conversationId: basename(directory),
            ...(this.ports.projects.current.state.workspace?.dir
              ? { projectId: logProjectId(this.ports.projects.current.state.workspace.dir) }
              : {}),
          },
        },
      );
      this.attachChat(session, chat);
      session.reviewTask = {
        title: task.title,
        turn: task.turn,
        ...(task.reviewId ? { reviewId: task.reviewId } : {}),
      };
      const recovery = session.checkpoints?.rewound
        ? { type: "handoff-required" as const, reason: "The conversation was rewound" }
        : await chat.restore(record.id);
      if (recovery.type === "handoff-required") {
        const summary = buildHandoffPrompt(
          session.checkpoints?.rewound
            ? {
                ...record,
                firstPrompt: "",
                reason: "",
                turns: events.filter(
                  (event, index) =>
                    event.type === "prompt" && session.checkpoints?.visible(record.id, index),
                ).length,
              }
            : record,
          events.filter((_, index) => session.checkpoints?.visible(record.id, index) !== false),
          this.ports.activePrompts()["handoff.summary"],
        );
        await chat.handoff(
          record.id,
          summary,
          text,
          recovery.reason,
          taskDelivery(task, deliveredText ?? text),
          origin,
        );
      } else
        this.ports.projects.current.state.conversations.send(
          session,
          text,
          origin,
          deliveredText,
          taskId,
        );
      session.restored = false;
      if (session.checkpoints?.rewound) await session.checkpoints.continued();
      session.chatError = null;
      session.historyRun = undefined;
      // Recovery does not authorize saved plans, feedback, or historical workers.
      if (origin === undefined) {
        session.updatesPaused = false;
        if (chat.runs()[0]?.status === "idle") this.titles.titleChat(session);
      }
    } catch (cause) {
      // An unstarted recovery retains its historical final status. It has no
      // process to stop and its live-run completion promise has never started.
      if (chat?.runs().some((run) => ACTIVE_STATUSES.has(run.status))) await chat.shutdown();
      for (const dispose of session.chatDisposers) dispose();
      session.chatDisposers = [];
      session.chat = undefined;
      await this.closeMcpGateway(session);
      session.restored = true;
      session.taskId = previousTask;
      task.deliveries = deliveries;
      this.persistChatSoon(session);
      throw cause;
    }
  }

  private async switchChatProvider(session: ChatSession, targetProvider: string): Promise<void> {
    if (!this.ports.database || !this.ports.config) throw new Error("Connect to a database first");
    this.ports.requireEnabled(targetProvider);
    const targetAgent = Object.hasOwn(this.ports.config.agents, targetProvider)
      ? this.ports.config.agents[targetProvider]
      : undefined;
    if (!targetAgent) throw new Error(`Unavailable orchestration provider: ${targetProvider}`);
    const run = session.run;
    if (!run) throw new Error("This orchestration chat is no longer current");
    const previousProvider = run.agent;
    if (
      previousProvider === targetProvider &&
      !session.restored &&
      session.chat &&
      run.status === "idle"
    )
      return;
    if (
      !session.restored &&
      (run.status === "queued" ||
        run.status === "running" ||
        run.status === "waiting" ||
        run.stopping ||
        run.modeChanging)
    ) {
      throw new Error("Wait for the current turn to finish before switching providers.");
    }
    if (session.restored && !session.historyLoaded) {
      await this.loadChatHistory(session);
    }
    const visibleEvents = session.chatEvents
      .filter((_, index) => session.checkpoints?.visible(run.id, index) !== false)
      .map((entry) => entry.event);
    const activeWorkers = [...this.ports.projects.current.state.conversations.workers]
      .filter(([, worker]) => worker.generation === session.chatGeneration)
      .flatMap(([id, worker]) => {
        const status = this.ports.liveView(id)?.status;
        if (!status || !ACTIVE_STATUSES.has(status)) return [];
        return [
          {
            id,
            provider: worker.provider,
            ...(worker.label ? { label: worker.label } : {}),
            status,
            target: basename(worker.directory),
          },
        ];
      });
    const hasPriorTurns =
      run.turns > 0 ||
      visibleEvents.some((event) => event.type === "prompt" || event.type === "message") ||
      activeWorkers.length > 0;
    let handoffSummary: string | undefined;
    if (hasPriorTurns) {
      handoffSummary = formatProviderHandoffSummary(
        (room) =>
          buildHandoffPrompt(
            {
              id: run.id,
              agent: previousProvider,
              status: run.status,
              firstPrompt: "",
              turns: run.turns,
              base: run.branch === null ? null : "",
              branch: run.branch,
              worktree: run.worktree,
              ownerPid: process.pid,
              startedAt: this.ports.deps.clock.now().toISOString(),
              ...(run.reason ? { reason: run.reason } : {}),
            },
            visibleEvents,
            this.ports.activePrompts()["handoff.summary"],
            room,
          ),
        activeWorkers,
      );
    }
    const noteText = formatProviderHandoffNote(previousProvider, targetProvider, hasPriorTurns);
    const initialSettings = this.ports.modelDefaults.selections(targetProvider, "orchestrator");

    if (!session.restored && session.chat && run.status === "idle") {
      await session.chat.switchProvider(run.id, {
        provider: targetProvider,
        command: targetAgent.command,
        initialSettings,
        ...(handoffSummary ? { handoffSummary } : {}),
        noteText,
        ...(handoffSummary ? { noteDetail: handoffSummary } : {}),
      });
      session.chatError = null;
      await this.saveChat(session, {
        provider: targetProvider,
        commandHash: commandIdentity(targetAgent.command),
      });
      this.ports.projects.current.state.conversations.scheduleUpdates();
      this.ports.changed();
      return;
    }

    // Restored or ended project chat: verify the new provider session before replacing the chat.
    if (!this.ports.projects.current.state.chatStore || !session.saved || !session.chatDirectory)
      throw new Error("Saved chat context is unavailable");
    const directory = await this.ports.projects.current.state.chatStore.directory(
      session.saved.directoryId,
    );
    const { record, agentAlive } = await this.chatHistory(session.saved, false);
    if (ACTIVE_STATUSES.has(record.status) || agentAlive)
      throw new Error(
        "The saved chat still has a live owning or agent process. Stop it before switching providers.",
      );
    if (session.restored && !session.plans) {
      session.plans = await this.openPlanStore(directory, record.id);
    }
    if (!session.workingState) await session.openWorkingState(directory, this.ports.deps.clock);
    const hadGateway = Boolean(session.mcpGateway);
    let nextChat: Orchestrator | undefined;
    const buffered: RunEvent[] = [];
    let stopBuffering: (() => void) | undefined;
    try {
      const mcpServers = await this.mcpAgentServer(session);
      nextChat = await prepareOrchestrationChat(
        this.ports.memory.attach(
          this.ports.deps,
          "project",
          this.ports.projects.current.state.workspace?.dir ?? null,
          chatMemoryKey(directory, session.checkpoints?.revision),
        ),
        directory,
        targetProvider,
        this.ports.config,
        {
          recovery: { ...record, agent: targetProvider },
          orchestrationAutoApproval: this.ports.orchestrationAutoApproval,
          initialSettings,
          mcpServers,
          sessionResources: this.ports.connectorResources(
            "project-chat",
            this.ports.projects.current.state.workspace?.dir,
          ),
          promptContext: (id) => this.chatPromptContext(session, id),
          identity: agentActor("chat"),
          trace: () => ({ traceId: basename(directory), chatId: basename(directory) }),
          usageAttribution: {
            surface: "project-chat",
            conversationId: basename(directory),
            ...(this.ports.projects.current.state.workspace?.dir
              ? { projectId: logProjectId(this.ports.projects.current.state.workspace.dir) }
              : {}),
          },
        },
      );
      stopBuffering = nextChat.onEvent((event) => buffered.push(event));
      await nextChat.switchProvider(record.id, {
        provider: targetProvider,
        command: targetAgent.command,
        initialSettings,
        ...(handoffSummary ? { handoffSummary } : {}),
        noteText,
        ...(handoffSummary ? { noteDetail: handoffSummary } : {}),
      });
      stopBuffering();
    } catch (cause) {
      stopBuffering?.();
      if (nextChat?.runs().some((entry) => ACTIVE_STATUSES.has(entry.status)))
        await nextChat.shutdown(true).catch(() => {});
      if (!hadGateway) await this.closeMcpGateway(session).catch(() => {});
      throw cause;
    }
    for (const dispose of session.chatDisposers) dispose();
    session.chatDisposers = [];
    this.attachChat(session, nextChat);
    for (const event of buffered) {
      session.activity.event(event);
      session.replies.event(event);
      this.ports.changed();
      const entry = { revision: this.ports.revision(), event };
      session.chatEvents.push(entry);
      session.chatPending.push(entry);
    }
    session.restored = false;
    session.historyRun = undefined;
    session.chatError = null;
    session.updatesPaused = false;
    await this.saveChat(session, {
      provider: targetProvider,
      commandHash: commandIdentity(targetAgent.command),
    });
    this.ports.projects.current.state.conversations.scheduleUpdates();
    this.ports.changed();
  }

  private async undoChatRequest(
    session: ChatSession,
    request: Extract<OrchestrationChatAction, { type: "undo-request" }>,
  ): Promise<ChatUndoResult | undefined> {
    // Undo hides events up to the current history length and rewinds plans, so both must be
    // the real saved ones rather than the empty placeholders of a chat that was never opened.
    await this.ensureChatHistory(session);
    const checkpoints = await this.chatCheckpoints(session);
    const checkpoint = checkpoints.undoTarget;
    if (!checkpoint || checkpoint.id !== request.checkpointId)
      throw new Error("This request is no longer the latest checkpoint");
    const targets = [
      ...new Set([
        ...checkpoint.operations.map((entry) => entry.project),
        ...[
          ...this.ports.projects.current.state.conversations.generationWorkers(session).values(),
        ].map((worker) => worker.directory),
      ]),
    ];
    if (
      !(await this.ports.dialogs.confirm(
        "undo-request",
        `Rewind to before “${checkpoint.text.slice(0, 240)}” and restore this conversation's changes.\n${targets.join("\n") || "No recorded file changes."}${request.replacesDraft ? "\nYour unsent composer draft will be replaced with the original request." : ""}`,
      ))
    )
      return;
    session.rewinding = true;
    session.titleTask?.abort.abort();
    session.workerScope = randomUUID();
    this.ports.projects.current.state.conversations.pause(session);
    try {
      await this.closeMcpGateway(session);
      // Queued dispatches run behind this action and will reject their retired scope.
      const workers = new Set(
        this.ports.projects.current.state.conversations.generationWorkers(session).keys(),
      );
      await checkpoints.retainWorkers(checkpoint.id, [...workers]);
      await Promise.all([
        session.chat?.shutdown(),
        ...[...this.ports.projects.current.state.batches.keys()].flatMap((batch) =>
          batch
            .runs()
            .filter((run) => workers.has(run.id))
            .map((run) => batch.stop(run.id)),
        ),
      ]);
      for (const task of session.tasks)
        if (task.reviewId) await this.ports.diffReads.cancel(undefined, `capture:${task.reviewId}`);
      session.restored = true;
      this.ports.memory.cancelConversation(session.run?.id ?? "");
      const restored = await checkpoints.restore(checkpoint.id, session.chatEvents.length);
      const dispatched = [
        ...workers,
        ...this.ports.projects.current.state.conversations
          .dispatchedWorkers(session, this.ports.projects.current.state.workspace?.dir)
          .keys(),
      ];
      session.tasks = session.tasks.slice(0, restored.taskCount);
      session.taskId = session.tasks.at(-1)?.id;
      // Schedules set by the rewound tasks go with them.
      void session.schedules?.retain(session.tasks.map((task) => task.id));
      session.reviewTask = undefined;
      this.ports.projects.current.state.conversations.forgetWorkers(session);
      // Workers of the rewound tasks no longer belong to this chat; keep them out of the chat list.
      this.ports.projects.current.state.conversations.retire(
        session,
        dispatched,
        this.ports.projects.current.state.workspace?.dir,
      );
      await session.titleTask?.done;
      session.title = restored.title ?? undefined;
      session.titleSource = restored.titleSource ?? (restored.title ? "person" : undefined);
      session.titleAttempted = restored.title != null;
      await session.plans?.rewind(restored.plans);
      await session.workingState?.rewind(checkpoint.id);
      await this.ports.memory.rewind(
        `project:${restored.continuityKey ?? session.chatDirectory}`,
        restored.turn,
      );
      for (const worker of restored.workers)
        await this.ports.memory.rewind(`worker:${worker.runId}`, worker.turn);
      session.activity.invalidate();
      session.replies.reset(
        session.chatEvents
          .filter((_, index) => checkpoints.visible(restored.runId, index))
          .map((entry) => entry.event),
      );
      await this.saveChat(session);
      await checkpoints.complete(checkpoint.id);
      this.ports.changed();
      return {
        type: "rewound",
        checkpointId: checkpoint.id,
        text: restored.text,
        ...(restored.references.length ? { references: restored.references } : {}),
        ...(restored.files.length ? { files: restored.files } : {}),
      };
    } finally {
      session.rewinding = false;
      this.ports.changed();
    }
  }

  async customAgent(value: unknown) {
    const response = await this.ports.relay.manage(value);
    this.ports.changed();
    return response;
  }

  /** Gives a chat the schedules it owns, by its folder's id (`SEC-1.3.11`). */
  private bindSchedules(session: ChatSession): void {
    const schedules = chatSchedules(this.ports.schedules, session.chatDirectory);
    if (schedules)
      this.ports.projects.current.state.conversations.bindSchedules(session, schedules);
  }

  private chatSession(id: string | null): ChatSession {
    const conversations = this.ports.projects.current.state.conversations;
    const session =
      id === null
        ? conversations.current
        : conversations.sessions.find((entry) => entry.run?.id === id);
    if (!session || id !== (session.run?.id ?? null))
      throw new Error("This orchestration chat is no longer current");
    return session;
  }

  orchestrationChatAction(value: OrchestrationChatAction): Promise<OrchestrationChatResult> {
    let request: OrchestrationChatAction;
    try {
      request = parseOrchestrationChatAction(value);
    } catch (cause) {
      return Promise.reject(cause);
    }
    const projectId = "projectId" in request ? request.projectId : undefined;
    return projectId
      ? this.ports.withProject(projectId, () => this.chatAction(request))
      : this.chatAction(request);
  }

  private chatAction(request: OrchestrationChatAction): Promise<OrchestrationChatResult> {
    const id = "id" in request && request.id ? request.id : undefined;
    // A chat belongs to the open project that holds its session, whichever project is shown.
    const holder = id
      ? this.ports.projects
          .all()
          .find((owner) =>
            owner.state.conversations.sessions.some((session) => session.run?.id === id),
          )
      : undefined;

    // Relay's chats, and a request without a chat ID that names no project: that means Relay's
    // own chat before it has an ID, never a chat of the project shown.
    if (
      !holder &&
      request.type !== "new" &&
      !("projectId" in request && request.projectId) &&
      (request.id === null || this.ports.relay.owns(request.id))
    ) {
      if (request.type === "switch-provider") {
        try {
          this.ports.requireEnabled(request.provider);
        } catch (cause) {
          return Promise.reject(cause);
        }
      }
      return this.ports.relay.action(request).then((result) => {
        this.ports.changed();
        return result;
      });
    }
    if (request.type === "history")
      return Promise.reject(new Error("History paging is Relay-only"));
    // The chat's holder, the project the request names, or the caller's scope: never the
    // selected project.
    let owner: ProjectOwner | undefined;
    try {
      owner =
        "projectId" in request && request.projectId
          ? this.ports.projects.byId(request.projectId)
          : id
            ? holder
            : this.ports.projects.callerScope(
                this.ports.projects.all().some((entry) => entry.state.workspace)
                  ? "This request needs the current project identity"
                  : "Open a project to create or use a project chat.",
              );
    } catch (cause) {
      return Promise.reject(cause);
    }
    if (!owner) return Promise.reject(new Error("This orchestration chat is no longer current"));
    if (owner !== this.ports.projects.scope)
      return this.ports.projects.run(owner, () => this.chatAction(request));
    if (!owner.state.workspace)
      return Promise.reject(new Error("Open a project to create or use a project chat."));
    // A provider operation inside exclusive() may itself be waiting for this decision.
    if (request.type === "permission") {
      if (this.ports.closing()) return Promise.reject(new Error("The app is stopping"));
      const session = this.ports.projects.current.state.conversations.sessions.find(
        (entry) => entry.run?.id === request.id,
      );
      return session?.chat?.answerPermission(request.permissionId, request.answer)
        ? Promise.resolve(undefined)
        : Promise.reject(new Error("This approval request is no longer pending"));
    }
    if (request.type === "set-mode")
      return this.ports.changeHarnessMode(request.id, request.change, true).then(() => undefined);
    if (request.type === "save-model-default")
      return this.ports.saveModelDefault(request.id, true).then(() => undefined);
    if (isScheduleAction(request))
      return Promise.resolve()
        .then(() => runScheduleAction(this.chatSession(request.id).schedules, request))
        .then(() => void this.ports.changed());
    if (this.ports.orchestration.provider)
      this.ports.requireEnabled(this.ports.orchestration.provider);
    if (isChatQueueAction(request)) return this.messages.queueAction(request);
    if (request.type === "send" && request.delivery === "interrupt")
      return this.messages.interrupt(request.id, undefined, request).then(() => undefined);
    const target = this.ports.projects.current;
    const action = this.ports.exclusive(async () => {
      if (request.type === "new") {
        if (!this.ports.database) throw new Error("Connect to a database first");
        const provider = this.ports.orchestration.provider;
        if (!provider || !Object.hasOwn(this.ports.config?.agents ?? {}, provider))
          throw new Error("Select an available orchestration provider");
        // A spec has one chat: asking for a new one opens the one it has.
        const own = request.spec?.id && (await this.specChats.reopen(request.spec.id));
        if (own) return own.opened(target.id);
        const session = this.ports.projects.current.state.conversations.create();
        if (request.spec) session.spec = { ...request.spec };
        if (request.workflow) session.workflow = { ...request.workflow };
        await this.startChat(session);
        // A chat that could not start is reported here: it has no run, so no list shows it.
        if (!session.run && session.chatError) throw new Error(session.chatError);
        return session.opened(target.id);
      }
      const session = this.chatSession(request.id);
      const run = session.run;
      if (request.type === "undo-request") return this.undoChatRequest(session, request);
      if (request.type === "switch-provider") {
        await this.switchChatProvider(session, request.provider);
        return;
      }
      if (request.type === "open") {
        // An archived chat stays read-only history until it is restored.
        if (session.archived && !run?.pending.length) throw new Error("This chat is archived");
        await this.loadChatHistory(session).catch(() => {
          session.chatError =
            "Saved chat history or plans could not be read safely. Files were preserved; repair them or start a new chat.";
        });
        session.selectedAt = Date.now();
        await this.saveChat(session);
        this.releaseChats();
      } else if (request.type === "rename") {
        session.title = request.title.trim();
        session.titleSource = "person";
        session.titleTask?.abort.abort();
        await this.saveChat(session);
      } else if (request.type === "archive") {
        const archived = session.archived;
        session.archived = true;
        try {
          await this.saveChat(session);
        } catch (cause) {
          session.archived = archived;
          throw cause;
        }
        if (this.ports.projects.current.state.conversations.current === session) {
          const next = this.ports.projects.current.state.conversations.sessions.find(
            (entry) => !entry.archived,
          );
          if (next) {
            this.ports.projects.current.state.conversations.current = next;
            await this.loadChatHistory(next).catch(() => {
              next.chatError =
                "Saved chat history or plans could not be read safely. Files were preserved; repair them or start a new chat.";
            });
          }
        }
        this.releaseChats();
      } else if (request.type === "resume-updates") {
        if (session.restored || !session.chat)
          throw new Error("Continue the stopped chat explicitly first");
        this.ports.projects.current.state.conversations.resume(session);
        this.ports.planning.schedulePlans();
        this.ports.reviewing.scheduleFeedback();
      } else if (request.type === "restart") {
        if (!this.ports.database) throw new Error("Connect to a database first");
        if (!this.ports.orchestration.provider) throw new Error("Select an orchestration provider");
        this.ports.projects.current.state.conversations.current = session;
        await this.syncOrchestrationChat(true);
        this.ports.changed();
        return this.ports.projects.current.state.conversations.current.opened(target.id);
      } else if (request.type === "continue-task") {
        const task = session.tasks.find((task) => task.id === request.taskId);
        if (!task || task.project !== (this.ports.projects.current.state.workspace?.dir ?? null))
          throw new Error("Open this task's project before continuing");
        const prompt = this.ports.activePrompts()["task.continue"];
        const sender = personActionSender("task.continue", prompt);
        if (!session.restored && session.chat && run?.status === "idle")
          await this.sendTask(session, prompt, sender, task.id);
        else await this.continueChat(session, prompt, sender, undefined, task.id);
      } else if (request.type === "send") {
        await this.messages.send(session, request);
      } else if (!session.chat || !run) throw new Error("No orchestration session is available");
      else if (request.type === "cancel") {
        this.messages.hold(session);
        session.browserTurn = undefined;
        if (!session.chat.cancelTurn(run.id)) throw new Error("No turn is in progress");
        this.ports.projects.current.state.conversations.pause(session);
        await session.browser?.cancel();
        await this.ports.planning.pausePlan(
          session,
          "Stopped. Inspect previous work before resuming.",
        );
      } else {
        this.messages.hold(session);
        session.browserTurn = undefined;
        this.ports.projects.current.state.conversations.pause(session);
        await this.ports.planning.pausePlan(session, "Conversation stopped.");
        const results = await Promise.allSettled([
          this.closeMcpGateway(session),
          session.chat.shutdown(),
        ]);
        if (results.some((result) => result.status === "rejected"))
          throw new Error("Some conversation processes could not be stopped. Retry cleanup.");
      }
      this.ports.changed();
    });
    return action;
  }

  requireScope(scope: string, session: ChatSession): Workspace {
    this.ports.projects.current.state.conversations.requireScope(scope, session);
    return this.ports.requireWorkspace();
  }

  async assertCapacity(session: ChatSession, ownReservation = 0): Promise<void> {
    const config = this.ports.config ?? (await this.ports.readConfig());
    this.ports.projects.current.state.conversations.assertCapacity(
      session,
      config.maxParallel,
      ownReservation,
    );
  }

  /** Runs one worker tool for the current chat. Every change is serialized and scope-checked. */
  chatExclusive<T>(session: ChatSession, operation: () => Promise<T>): Promise<T> {
    return this.ports.exclusive(async () => {
      this.ports.projects.current.state.conversations.assertCurrent(session);
      return operation();
    });
  }
}
