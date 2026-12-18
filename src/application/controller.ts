import { createHash, randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  Command,
  ConfirmationId,
  DesktopRun,
  DetailFrame,
  DetailRequest,
  FileContext,
  FileSnapshot,
  OpenRouterKeyAction,
  OpenRouterKeyState,
  OrchestrationProvider,
  ProjectEntry,
  PromptTemplates,
  SequencedEvent,
  Snapshot,
  SpecChatBuildQuestion,
  StartRequest,
  WorktreeListing,
} from "../bridge/index.js";
import {
  DEFAULT_PROMPT_TEMPLATES,
  emitLog,
  type GitReadiness,
  type ProjectAction,
  type ProjectRequestIdentity,
  parseDetailIdentity,
  parseDetailRequest,
  parseProjectAction,
  parseRelayFileContext,
  parseRelayMessageRead,
  parseRelayReview,
  parseTerminalOpen,
  renderPrompt,
  type TerminalSessionInfo,
} from "../bridge/index.js";
import {
  type Config,
  type CoreDeps,
  commandDeps,
  listRuns,
  loadConfig,
  type Orchestrator,
  openWorkspace,
  type WorkflowChatDecision,
  WorkflowProviderError,
  type Workspace,
} from "../core/index.js";
import {
  type CredentialStorePort,
  code60Paths,
  diagnosticMessage,
  guardedFetch,
  samePath,
  setEnvironmentPath,
} from "../platform/index.js";
import { probeAgent } from "./agent-connection.js";
import { AgentSetup } from "./agent-setup.js";
import { ApplicationAgents, type BriefArguments } from "./application-agents.js";
import { ChatIndex } from "./chat-index.js";
import {
  code60SetupPolicy,
  type OpenRouterKeyStore,
  openRouterKeyStore,
} from "./code60-provider.js";
import { CodebaseIndexService, type CodebaseWorkerClient } from "./codebase-service.js";
import { createCodexProvider } from "./codex-provider.js";
import { ConversationCoordinator } from "./conversation-coordinator.js";
import { ScheduleHub } from "./conversation-schedules.js";
import { DetailSubscriptions } from "./detail-subscriptions.js";
import { DiffReads } from "./diff-reads.js";
import { desktopPath } from "./environment.js";
import type { GitSetup } from "./git-setup.js";
import { GithubService } from "./github.js";
import { HelperDirectory } from "./helper-directory.js";
import { HostChatChanges } from "./host-chat-changes.js";
import { HostChatTools } from "./host-chat-tools.js";
import { HostChats } from "./host-chats.js";
import { HostGit } from "./host-git.js";
import { HostGithub } from "./host-github.js";
import { HostHealth } from "./host-health.js";
import { HostHeartbeat } from "./host-heartbeat.js";
import { HostKnowledge } from "./host-knowledge.js";
import { HostLibrary } from "./host-library.js";
import { deliveredTextOf, keepingHelperTurns } from "./host-messages.js";
import { HostOnDemand } from "./host-on-demand.js";
import { HostPlans } from "./host-plans.js";
import { HostPolling } from "./host-polling.js";
import type { HostBatch, ProjectOwner, ProjectState, Projects } from "./host-project-state.js";
import { HostProviders } from "./host-providers.js";
import { HostReviews, reviewNeedsWorker } from "./host-reviews.js";
import { HostRuns } from "./host-runs.js";
import { HostSearch } from "./host-search.js";
import { HostSnapshots } from "./host-snapshots.js";
import { McpAuthentication, type McpAuthenticationPorts } from "./mcp-authentication.js";
import type { McpConnectorRole } from "./mcp-configuration.js";
import { formatWorkerUpdate } from "./mcp-control.js";
import { McpManagement } from "./mcp-management.js";
import { McpOperations } from "./mcp-operations.js";
import {
  connectorEnvironment,
  createCodeMode,
  McpRuntime,
  type McpRuntimePorts,
} from "./mcp-runtime.js";
import { MemoryService } from "./memory-service.js";
import { ModelDefaults } from "./model-defaults.js";
import { HostPlugins, type PluginProjectIdentity, readProjectText } from "./plugins/index.js";
import type { DesktopPreferences } from "./preferences.js";
import { ProjectHost, projectActionConfirmation } from "./project-host.js";
import { ProjectSessionStore } from "./project-session.js";
import type { OpenProjectDatabase, ProjectDatabase } from "./projects.js";
import { effectivePrompts } from "./prompt-templates.js";
import { detectProvider, PROVIDERS } from "./provider-catalog.js";
import { createProviderRuntime, providerAgents } from "./provider-runtime.js";
import { RelayFiles } from "./relay-files.js";
import { ReviewStore } from "./reviews.js";
import { ScopedPoller } from "./scoped-poller.js";
import { inspectSetupDatabase, prepareSetupDatabase } from "./setup-database.js";
import type { SpecChats } from "./spec-chats.js";
import { ApplicationTerminals } from "./terminals.js";

export interface DesktopDialogs {
  confirm(presentation: ConfirmationId, detail: string): Promise<boolean>;
}

export interface DesktopStorage {
  mcpRuntime?: McpRuntimePorts;
  mcpAuthentication?: McpAuthenticationPorts;
  /** OS keychain for the built-in Code60 Agent's OpenRouter key. Omit to disable in-app key entry. */
  providerCredentials?: CredentialStorePort;
  /** OpenRouter key taken from the backend environment at startup; read-only and never stored. */
  openRouterEnvironmentKey?: string | null;
  /** Network boundary of the GitHub integration; defaults to the guarded fetch (SEC-4.5.3). */
  githubFetch?: typeof fetch;
  /**
   * The backend runs in a Code60 container (the image's gateway or the development container),
   * so a GitHub sign-in the keychain cannot keep may, with consent, be kept in the container's
   * private storage (SEC-4.5.1).
   */
  githubContainerStorage?: boolean;
  ragModelRoot?: string;
  codebaseWorker?: CodebaseWorkerClient;
  /** Enable the application-owned memory integration for this desktop host. */
  memory?: boolean;
  openDatabase: OpenProjectDatabase;
  preferences: DesktopPreferences;
  detectAgent?: typeof detectProvider;
  providerFetch?: typeof fetch;
  providerDownload?: typeof import("./provider-archive.js").downloadProviderArtifact;
  refreshPath?: (signal: AbortSignal) => Promise<void>;
}

const message = diagnosticMessage;

/** Project warnings kept in memory and shown, newest last. */
export const MAX_PROJECT_WARNINGS = 100;

/** Owns one workspace and independent batches. All history mutations are serialized. */
export class ApplicationHost {
  readonly mcp: McpManagement;
  readonly terminals: ApplicationTerminals;
  readonly codebase: CodebaseIndexService;
  private readonly connectors: McpRuntime;
  private readonly authentication: McpAuthentication | undefined;
  private readonly openRouterKeys: OpenRouterKeyStore | undefined;
  private readonly githubService: GithubService;
  /** Settings → MCP Servers human operations, validated and serialized with lifecycle actions. */
  readonly mcpOperations: McpOperations;
  codebaseSessionResources = (repositoryPath: string) =>
    this.codebase.sessionResources(repositoryPath, this.storage.mcpRuntime?.expose);
  private connectorResources(role: McpConnectorRole, root?: string) {
    const owner = this.projectHost.current;
    let projectPin: string | undefined;
    return this.connectors.factory(
      async () => {
        this.projectHost.assertCurrent(owner);
        const snapshot = await this.mcp.runtimeSnapshot(
          role === "project-chat" && !root ? "relay" : role,
          root,
          projectPin,
        );
        this.projectHost.assertCurrent(owner);
        projectPin ??= snapshot.project?.projectId;
        return snapshot;
      },
      (warning) => {
        owner.state.warnings.push(warning);
        this.changed();
      },
    );
  }
  private readonly projectHost: Projects = new ProjectHost(
    () => this.makeProjectState(),
    (id) => this.knownProjects.find((entry) => entry.id === id)?.path,
  );
  private makeProjectState(): ProjectState {
    return {
      workspace: undefined,
      batches: new Map(),
      workerQueues: new Map(),
      history: [],
      events: [],
      pending: [],
      replies: new Map(),
      warnings: [],
      worktrees: null,
      fileContext: null,
      files: null,
      chatKey: "",
      chatStore: undefined,
      chatRegistryLoaded: false,
      reviews: undefined,
      tasks: undefined,
      taskOperation: undefined,
      gitState: undefined,
      gitSetup: undefined,
      gitOperation: false,
      gitSetupEpoch: 0,
      feedbackScheduled: false,
      feedbackChanged: false,
      planDeliveryScheduled: false,
      planDeliveryChanged: false,
      reviewCaptures: new Map(),
      conversations: this.createConversations(),
      launchEpoch: 0,
      detailRevision: 0,
    };
  }
  private get projectState() {
    return this.projectHost.current.state;
  }
  private get conversations() {
    return this.projectState.conversations;
  }
  private readonly relay: ApplicationAgents;
  /** Every timed thing a conversation asked for, routed to and from the scheduler. */
  readonly schedules = new ScheduleHub();
  private projectSession: ProjectSessionStore | undefined;
  private projectSessionPaths: string[] = [];
  private projectSessionWarnings: string[] = [];
  private readonly helpers = new HelperDirectory();
  readonly memory: MemoryService;
  readonly modelDefaults: ModelDefaults;
  private readonly agentSetup: AgentSetup;
  /** Read-only host facts and provider checks for the Health Check service. */
  readonly health: HostHealth;
  /** Host inspection and bounded self-healing for the Heartbeat service. */
  readonly heartbeat: HostHeartbeat;
  /** The Supervisor's link to Relay: its incident tools and its system lane (also line gates'). */
  readonly escalation = {
    attach: (tools: Parameters<ApplicationAgents["attachIncidents"]>[0]): void => {
      this.relay.attachIncidents(tools);
      this.chatTools.attachIncidents(tools);
    },
    ready: (): boolean => !this.closing && this.relay.incidentRelayReady(),
    busy: (): boolean => !this.closing && this.relay.incidentRelayBusy(),
    brief: async (...a: BriefArguments) => !this.closing && this.relay.briefRelay(...a),
  };
  /** Human-only per-project tasks in the connected database. */
  readonly plugins: HostPlugins;
  /** Repeated external reads and file contexts. */
  readonly polling: HostPolling;
  /** Project worker runs, batches, diffs and human run actions. */
  readonly runs: HostRuns;
  /** Project chat sessions and their human actions. */
  readonly chats: HostChats;
  /** Worker dispatch and control tools of project chats. */
  readonly chatTools: HostChatTools;
  /** Application snapshots and scoped detail sources. */
  readonly snapshots: HostSnapshots;
  /** Derived, read-only application knowledge. */
  readonly knowledgeModel: HostKnowledge;
  /** Git readiness checks and guided Git setup. */
  readonly git: HostGit;
  /** Plan reads, human plan actions and queued plan delivery. */
  readonly planning: HostPlans;
  /** Task acceptance, structured review capture and review feedback delivery. */
  readonly reviewing: HostReviews;
  /** The project folder's change journals, which every project chat merges into. */
  readonly changes: HostChatChanges;
  /** Commands and prompt template edits saved in the database. */
  readonly library: HostLibrary;
  /** The GitHub page's connection, repository switcher and overview reads. */
  readonly githubPage: HostGithub;
  /** Provider setup, primary selection and the orchestration connection test. */
  readonly providers: HostProviders;
  /** Database-wide Search and its provider overview. */
  readonly search: HostSearch;
  private readonly diffReads = new DiffReads();
  private get workspace(): Workspace | undefined {
    return this.projectState.workspace;
  }
  private set workspace(value: Workspace | undefined) {
    this.projectState.workspace = value;
  }
  private get batches(): Map<Orchestrator, HostBatch> {
    return this.projectState.batches;
  }
  private set batches(value: Map<Orchestrator, HostBatch>) {
    this.projectState.batches = value;
  }
  private get history(): DesktopRun[] {
    return this.projectState.history;
  }
  private set history(value: DesktopRun[]) {
    this.projectState.history = value;
  }
  private config: Config | undefined;
  private revision = 0;
  private publishedRevision = 0;
  private get events(): SequencedEvent[] {
    return this.projectState.events;
  }
  private set events(value: SequencedEvent[]) {
    this.projectState.events = value;
  }
  private get pending(): SequencedEvent[] {
    return this.projectState.pending;
  }
  private set pending(value: SequencedEvent[]) {
    this.projectState.pending = value;
  }
  private get warnings(): string[] {
    return this.projectState.warnings;
  }
  private set warnings(value: string[]) {
    this.projectState.warnings = value;
  }
  private listeners = new Set<(snapshot: Snapshot) => void>();
  private summaryListeners = new Set<(snapshot: Snapshot) => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private queuedActions = 0;
  private closing = false;
  private forceClosing = false;
  private database: ProjectDatabase | undefined;
  private databaseError: string | null = null;
  private projects: ProjectEntry[] = [];
  /** Every known project with its stored ID, beyond the recent-history limit of `projects`. */
  private knownProjects: ProjectEntry[] = [];
  /** Saved chats of known projects that are not loaded, listed without loading them. */
  private readonly chatIndex = new ChatIndex(() => this.changed());
  /** Folder loads under way, so concurrent loads of one folder share one runtime. */
  private readonly loading = new Map<string, Promise<ProjectOwner>>();
  private readonly onDemand: HostOnDemand = new HostOnDemand({
    projects: this.projectHost,
    knownProjects: () => this.knownProjects,
    openPaths: () => this.projectSessionPaths,
    loading: (path) => this.loading.get(path),
    load: (path) => this.loadRuntime(path, true),
    closing: () => this.closing,
    exclusive: (operation) => this.exclusive(operation),
    stop: (owner) => this.projectHost.run(owner, () => this.stopProject()),
    ownsTerminals: (projectId) => this.terminals.ownsProject(projectId),
    watches: (projectIds) => this.details.watches(projectIds),
    unloaded: (owner) => {
      this.reindexChats(owner.key);
      this.changed();
    },
    changed: () => this.changed(),
  });
  /** Template edits saved in the connected database. */
  private savedPrompts: Partial<PromptTemplates> = {};
  private commands: Command[] = [];
  private get worktrees(): WorktreeListing | null {
    return this.projectState.worktrees;
  }
  private set worktrees(value: WorktreeListing | null) {
    this.projectState.worktrees = value;
  }
  private get fileContext(): FileContext | null {
    return this.projectState.fileContext;
  }
  private set fileContext(value: FileContext | null) {
    this.projectState.fileContext = value;
  }
  private get files(): FileSnapshot | null {
    return this.projectState.files;
  }
  private set files(value: FileSnapshot | null) {
    this.projectState.files = value;
  }
  private readonly poller: ScopedPoller;
  private readonly relayFiles = new RelayFiles(() => this.changed(null));
  private readonly details = new DetailSubscriptions((id) => this.relayFiles.remove(id));
  private orchestration: OrchestrationProvider = {
    provider: null,
    allowAll: true,
    githubAutoApproval: false,
    connection: "idle",
    error: null,
  };
  private readonly orchestrationAutoApproval = () => this.orchestration.allowAll;
  private get chatKey(): string {
    return this.projectState.chatKey;
  }
  private set chatKey(value: string) {
    this.projectState.chatKey = value;
  }

  private activePrompts(): PromptTemplates {
    return effectivePrompts(this.config?.prompts ?? DEFAULT_PROMPT_TEMPLATES, this.savedPrompts);
  }

  private createConversations(): ConversationCoordinator {
    return new ConversationCoordinator({
      sendAutomatic: (session, text, taskId, kind) =>
        this.exclusive(async () => {
          if (session.updatesPaused || this.closing) throw new Error("Worker updates are paused");
          return this.chats.sendAutomatic(session, text, taskId, kind);
        }),
      hasPendingFeedback: (session) =>
        (!!session.plans?.active() && session.plans.active()?.state !== "running") ||
        (this.reviews
          ?.list()
          .some(
            (review) =>
              review.chatId === session.chat?.runs()[0]?.id &&
              review.submissions.some(
                (batch) => batch.state === "pending" || batch.state === "delivering",
              ),
          ) ??
          false),
      openReview: (session, runId) => reviewNeedsWorker(this.reviews, session, runId),
      directory: () => this.workspace?.dir,
      view: (id) => this.runs.liveView(id),
      closing: () => this.closing,
      changed: () => this.changed(),
      formatUpdates: (updates) =>
        renderPrompt("worker.updates.project", this.activePrompts()["worker.updates.project"], {
          updates: updates.map(formatWorkerUpdate).join("\n"),
        }),
      drainQueue: (session) => this.chats.messages.drain(session),
      idle: (session) => this.chats.specChats.idle(session),
      deliver: (session, text, origin, deliveredText) => {
        const run = session.chat?.runs()[0];
        if (!session.chat || !run) throw new Error("No orchestration session is available");
        return session.chat.reply(run.id, text, origin, deliveredText);
      },
    });
  }

  private get reviews(): ReviewStore | undefined {
    return this.projectState.reviews;
  }
  private set reviews(value: ReviewStore | undefined) {
    this.projectState.reviews = value;
  }
  private get taskOperation():
    | { reviewId: string; abort: AbortController; done: Promise<void> }
    | undefined {
    return this.projectState.taskOperation;
  }
  private set taskOperation(value:
    | { reviewId: string; abort: AbortController; done: Promise<void> }
    | undefined) {
    this.projectState.taskOperation = value;
  }

  private get gitState(): GitReadiness | undefined {
    return this.projectState.gitState;
  }
  private set gitState(value: GitReadiness | undefined) {
    this.projectState.gitState = value;
  }
  private get gitSetup(): GitSetup | undefined {
    return this.projectState.gitSetup;
  }
  private set gitSetup(value: GitSetup | undefined) {
    this.projectState.gitSetup = value;
  }

  readRelayMessage(value: unknown) {
    const request = parseRelayMessageRead(value);
    return this.relay.readMessage(request);
  }
  readRelayHistory(value: unknown) {
    return this.relay.readHistoryPage(value);
  }
  relayReview(value: unknown) {
    const request = parseRelayReview(value);
    return this.relay.reviewRequest(request);
  }

  /**
   * Starts workers in the project a New Session request names. A stored ID names any known
   * project, loaded or not: it is loaded and held while the workers start, and their work keeps
   * it loaded afterwards. A runtime ID names a loaded project, as before.
   */
  async startRuns(request: StartRequest): Promise<string[]> {
    const stored = request.projectId;
    if (!stored || !this.knownProjects.some((entry) => entry.id === stored))
      return this.runs.start(request);
    this.assertDatabaseRequest(request.databaseEpoch);
    return this.onDemand.lease(stored, async () => {
      const owner = await this.onDemand.ensure(stored);
      return this.runs.start({ ...request, projectId: owner.id, databaseEpoch: owner.epoch });
    });
  }

  private async projectRequest<T>(
    request: ProjectRequestIdentity & { project: string },
    operation: () => Promise<T>,
  ): Promise<T> {
    if (!request.projectId || request.databaseEpoch === undefined)
      throw new Error("This request needs the current project identity");
    // A stored ID names a known project, loaded or not: load it and hold it for the request.
    const stored = request.projectId;
    if (!this.knownProjects.some((entry) => entry.id === stored))
      return this.loadedProjectRequest(request, operation);
    this.assertDatabaseRequest(request.databaseEpoch);
    return this.onDemand.lease(stored, () => this.loadedProjectRequest(request, operation));
  }

  private async loadedProjectRequest<T>(
    request: ProjectRequestIdentity & { project: string },
    operation: () => Promise<T>,
  ): Promise<T> {
    const owner = this.projectHost.byId(request.projectId as string);
    this.projectHost.assertCurrent(owner);
    if (
      (request.databaseEpoch !== undefined && request.databaseEpoch !== owner.epoch) ||
      owner.state.workspace?.dir !== request.project
    )
      throw new Error("This project or database instance is no longer open");
    return this.projectHost.run(owner, async () => {
      this.projectHost.assertCurrent(owner);
      const result = await operation();
      this.projectHost.assertCurrent(owner);
      return result;
    });
  }

  /** Resolves the canonical path of the known project a plugin request addresses. */
  private taskProject(identity: PluginProjectIdentity): string {
    if (identity.databaseEpoch === undefined)
      throw new Error("This request needs the current project identity");
    // A plugin needs only the folder, so a stored ID names a known project loaded or not.
    const stored = this.knownProjects.find((entry) => entry.id === identity.projectId);
    if (stored) {
      this.assertDatabaseRequest(identity.databaseEpoch);
      return stored.path;
    }
    const owner = this.projectHost.resolve(identity);
    const path = owner.key ? owner.state.workspace?.dir : undefined;
    if (!path) throw new Error("Open the project first");
    return path;
  }

  private readonly deps: CoreDeps;
  constructor(
    dependencies: CoreDeps,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly dialogs: DesktopDialogs,
    private readonly storage: DesktopStorage,
  ) {
    this.mcp = new McpManagement(code60Paths(env).mcpConfiguration, code60Paths(env).config, () =>
      this.projectHost.all().flatMap((owner) =>
        !owner.closed && owner.state.workspace
          ? [
              {
                projectId: owner.id,
                databaseEpoch: owner.epoch,
                root: owner.state.workspace.dir,
              },
            ]
          : [],
      ),
    );
    this.terminals = new ApplicationTerminals(env as NodeJS.ProcessEnv);
    this.openRouterKeys = storage.providerCredentials
      ? openRouterKeyStore(storage.providerCredentials, storage.openRouterEnvironmentKey ?? null)
      : undefined;
    this.githubService = new GithubService({
      ...(storage.providerCredentials ? { credentials: storage.providerCredentials } : {}),
      ...(storage.githubContainerStorage
        ? { containerDirectory: code60Paths(env).githubSignIn }
        : {}),
      fetch:
        storage.githubFetch ??
        guardedFetch({ credentials: true, maximumBytes: 4 * 1024 * 1024, timeoutMs: 20_000 }),
      originUrl: async (directory, signal) =>
        (await this.deps.git.originUrl?.(directory, signal)) ?? null,
    });
    this.authentication = storage.mcpAuthentication
      ? new McpAuthentication(
          code60Paths(env).mcpAuthentication,
          storage.mcpAuthentication,
          () => this.mcp.notifyRuntime(),
          (targetId, serverId) => this.connectors.revokeCredentials(targetId, serverId),
        )
      : undefined;
    this.connectors = new McpRuntime(
      code60Paths(env).mcpRuntime,
      storage.mcpRuntime,
      () => this.mcp.notifyRuntime(),
      connectorEnvironment(env),
      this.authentication,
      createCodeMode((provider) => this.providers.codeMode.allowed(provider)),
    );
    this.mcpOperations = new McpOperations(this.mcp, this.connectors, this.authentication, {
      serialize: (operation) =>
        this.projectHost.run(this.projectHost.fallback, () => this.exclusive(operation)),
      confirm: (presentation, detail) => this.dialogs.confirm(presentation, detail),
      isClosing: () => this.closing,
      sessionLabel: (runId) => this.snapshots.mcpSessionLabel(runId),
    });

    const deps = {
      ...dependencies,
      agents: providerAgents(dependencies.agents, this.env, this.openRouterKeys),
      globalRules: () => this.providers.globalRules.text(),
    };
    this.deps = keepingHelperTurns(deps, dependencies.fs, this.env);
    this.modelDefaults = new ModelDefaults(storage.preferences, () => this.changed(null));
    const modelRoot =
      storage.ragModelRoot ?? fileURLToPath(new URL("../../models/", import.meta.url));
    this.codebase = new CodebaseIndexService(
      code60Paths(env).codebaseIndex,
      modelRoot,
      deps.git,
      ...(storage.codebaseWorker ? [{ worker: storage.codebaseWorker }] : []),
    );
    this.memory = new MemoryService(
      code60Paths(env).memory,
      modelRoot,
      deps,
      () => {
        const name = this.orchestration.provider;
        if (!name || !this.agentSetup.complete || !this.agentSetup.enabled.includes(name))
          return null;
        try {
          this.requireEnabled(name);
        } catch {
          return null;
        }
        const command = this.config?.agents[name]?.command;
        return command ? { name, command } : null;
      },
      storage.memory === true,
      this.helpers,
    );
    if (storage.memory === true)
      void this.memory.loadSettings().catch(() => {
        this.memory.reportUnavailable("Saved memory is unavailable. Check private storage.");
      });
    this.relay = new ApplicationAgents(
      deps,
      env,
      () => this.changed(null),
      dialogs,
      this.memory,
      this.modelDefaults,
      this.orchestrationAutoApproval,
      () => this.chats.reportPlanTimingFailure(),
      (role, root, warning) => {
        let projectPin: string | undefined;
        return this.connectors.factory(async () => {
          const snapshot = await this.mcp.runtimeSnapshot(role, root, projectPin);
          projectPin ??= snapshot.project?.projectId;
          return snapshot;
        }, warning);
      },
      this.codebase,
      (cwd) => this.codebase.workerResources(cwd, this.connectors),
      this.schedules,
    );
    const codexProvider = createCodexProvider(this.env);
    const providers = createProviderRuntime(this.env, {
      fetch: storage.providerFetch,
      download: storage.providerDownload,
    });
    const refreshPathForHealth = async (signal: AbortSignal): Promise<boolean> => {
      if (this.storage.refreshPath) {
        await this.storage.refreshPath(signal);
        return true;
      }
      if (!this.storage.detectAgent) {
        const recovered = await desktopPath({ env: this.env, signal });
        setEnvironmentPath(this.env as NodeJS.ProcessEnv, recovered);
        return recovered.length > 0;
      }
      return true;
    };
    const detectProviderForHealth = async (
      id: string,
      command: readonly [string, ...string[]],
      signal: AbortSignal,
    ) => {
      if (id === "codex") {
        const managed = await codexProvider.environment();
        if (managed.PATH) setEnvironmentPath(this.env as NodeJS.ProcessEnv, managed.PATH);
      }
      await (this.storage.detectAgent ?? detectProvider)(
        id,
        command,
        id === "codex" ? this.env : await providers.environment(id),
      );
      signal.throwIfAborted();
    };
    const probeProviderForHealth = (
      id: string,
      command: readonly [string, ...string[]],
      signal: AbortSignal,
    ) =>
      probeAgent(
        this.deps.agents,
        {
          name: id,
          command,
          env: Object.fromEntries(
            Object.entries(this.env).filter(
              (entry): entry is [string, string] => entry[1] !== undefined,
            ),
          ),
        },
        signal,
      );
    this.health = new HostHealth({
      summary: () => this.snapshot(false, true),
      providerCommand: (id) => this.config?.agents[id]?.command,
      savedCommands: () => this.agentSetup.record?.commands,
      probeGit: (directory) => this.git.probeGit(directory),
      ragModelRoot: storage.ragModelRoot ?? "",
      providers: {
        refreshPath: refreshPathForHealth,
        detectProvider: async (id, signal) => {
          const command = this.config?.agents[id]?.command;
          if (!command) throw new Error("Provider command unavailable.");
          await detectProviderForHealth(id, command, signal);
        },
        probeProvider: async (id, signal) => {
          const command = this.config?.agents[id]?.command;
          if (!command) throw new Error("Provider command unavailable.");
          await probeProviderForHealth(id, command, signal);
        },
      },
    });
    this.plugins = new HostPlugins({
      project: (identity) => this.taskProject(identity),
      knownProjects: () => this.knownProjects.map(({ id, path }) => ({ id, path })),
      assertDatabase: (epoch) => this.assertDatabaseRequest(epoch),
      write: (epoch, operation) => this.databaseWrite(epoch, operation),
      storage: () => this.requireDatabase().pluginStore(),
      confirm: (id, message) => this.dialogs.confirm(id, message),
      now: () => this.deps.clock.now().toISOString(),
      changed: () => this.changed(),
      readProjectText,
    });
    this.heartbeat = new HostHeartbeat({
      summary: () => this.snapshot(false, true),
      stopRun: (runId) => this.runs.action({ type: "stop", id: runId }),
      isClosing: () => this.closing,
      reconnectRelay: () => this.relay.reconnectRelay(),
      memory: this.memory,
    });
    this.agentSetup = new AgentSetup({
      codex: codexProvider,
      providers: {
        ...providers.policies,
        ...(this.openRouterKeys
          ? { code60: code60SetupPolicy(this.openRouterKeys, this.env as NodeJS.ProcessEnv) }
          : {}),
      },
      command: (id) => this.config?.agents[id]?.command,
      scan: async (id, command, signal) => {
        try {
          await detectProviderForHealth(id, command, signal);
          return true;
        } catch {
          return false;
        }
      },
      detect: async (id, command, signal) => {
        await refreshPathForHealth(signal);
        signal.throwIfAborted();
        await detectProviderForHealth(id, command, signal);
      },
      probe: probeProviderForHealth,
      save: async (record) => {
        if (!this.storage.preferences.setAgentSetup) throw new Error("Agent setup cannot be saved");
        await this.storage.preferences.setAgentSetup(record);
      },
      changed: () => this.changed(),
      canChangePrimary: () => !this.hasActiveWork,
    });
    this.snapshots = new HostSnapshots({
      projects: this.projectHost,
      relay: this.relay,
      relayFiles: this.relayFiles,
      details: this.details,
      poller: { snapshot: () => this.poller.snapshot() },
      agentSetup: this.agentSetup,
      modelDefaults: this.modelDefaults,
      codeModeOff: () => this.providers.codeMode.snapshot(),
      closing: () => this.closing,
      providerMutation: () => this.providers.providerMutation,
      orchestration: () => this.orchestration,
      hasActiveWork: () => this.hasActiveWork,
      active: () => this.active,
      liveView: (id) => this.runs.liveView(id),
      revision: () => this.revision,
      database: () => this.database,
      databaseError: () => this.databaseError,
      knownProjects: () => this.knownProjects,
      loadedOnDemand: (owner) => this.onDemand.has(owner),
      indexedChats: (path) => this.chatIndex.chats(path),
      plugins: () => this.plugins,
      commands: () => this.commands,
      config: () => this.config,
      savedPrompts: () => this.savedPrompts,
      projectSessionWarnings: () => this.projectSessionWarnings,
      planTimingFailure: () => this.chats.planTimingFailure,
    });
    this.knowledgeModel = new HostKnowledge({
      projects: this.projectHost,
      relay: this.relay,
      relayFiles: this.relayFiles,
      memory: this.memory,
      agentSetup: this.agentSetup,
      closing: () => this.closing,
      chatOwner: (id) => this.snapshots.chatOwner(id),
      database: () => this.database,
      commands: () => this.commands,
      config: () => this.config,
      savedPrompts: () => this.savedPrompts,
      revision: () => this.revision,
    });
    this.relay.attachKnowledge(this.knowledgeModel.knowledge);
    this.git = new HostGit({
      deps: this.deps,
      env: this.env,
      projects: this.projectHost,
      poller: { invalidate: (keys) => this.poller.invalidate(keys) },
      codebase: this.codebase,
      closing: () => this.closing,
      active: () => this.active,
      database: () => this.database,
      requireWorkspace: () => this.requireWorkspace(),
      projectRequest: (request, operation) => this.projectRequest(request, operation),
      exclusive: (operation) => this.exclusive(operation),
      changed: () => this.changed(),
    });
    this.changes = new HostChatChanges({
      deps: this.deps,
      projects: this.projectHost,
      poller: { invalidate: (keys) => this.poller.invalidate(keys) },
      closing: () => this.closing,
      requireWorkspace: () => this.requireWorkspace(),
      databasePath: () => this.database?.path,
      saveChat: (session) => this.chats.saveChat(session),
      exclusive: (operation) => this.exclusive(operation),
      changed: () => this.changed(),
    });
    this.reviewing = new HostReviews({
      deps: this.deps,
      projects: this.projectHost,
      diffReads: this.diffReads,
      poller: { invalidate: (keys) => this.poller.invalidate(keys) },
      closing: () => this.closing,
      requireWorkspace: () => this.requireWorkspace(),
      liveView: (id) => this.runs.liveView(id),
      taskLoop: (store) => this.changes.taskLoop(store),
      projectRequest: (request, operation) => this.projectRequest(request, operation),
      exclusive: (operation) => this.exclusive(operation),
      chatExclusive: (session, operation) => this.chats.chatExclusive(session, operation),
      sendTask: (session, text, origin, taskId) =>
        this.chats.sendTask(session, text, origin, taskId),
      activePrompts: () => this.activePrompts(),
      changed: () => this.changed(),
    });
    this.planning = new HostPlans({
      projects: this.projectHost,
      relay: this.relay,
      closing: () => this.closing,
      chatOwner: (id) => this.snapshots.chatOwner(id),
      openPlanStore: (root, chatId) => this.chats.openPlanStore(root, chatId),
      exclusive: (operation) => this.exclusive(operation),
      sendTask: (session, text, origin, taskId) =>
        this.chats.sendTask(session, text, origin, taskId),
      activePrompts: () => this.activePrompts(),
      scheduleFeedback: () => this.reviewing.scheduleFeedback(),
      changed: () => this.changed(),
    });
    this.library = new HostLibrary({
      clock: this.deps.clock,
      dialogs: this.dialogs,
      requireDatabase: () => this.requireDatabase(),
      databaseWrite: (epoch, operation) => this.databaseWrite(epoch, operation),
      config: () => this.config,
      readPrompts: (database) => this.readPrompts(database),
      setCommands: (value) => {
        this.commands = value;
      },
      savedPrompts: () => this.savedPrompts,
      setSavedPrompts: (value) => {
        this.savedPrompts = value;
      },
      changed: () => this.changed(),
    });
    this.githubPage = new HostGithub({
      githubService: this.githubService,
      projects: this.projectHost,
      knownProjects: () => this.knownProjects.map(({ id, path }) => ({ id, path })),
      git: this.deps.git,
    });
    this.providers = new HostProviders({
      agentSetup: this.agentSetup,
      agents: this.deps.agents,
      preferences: this.storage.preferences,
      exclusive: (operation) => this.exclusive(operation),
      reloadConfig: () => this.reloadConfig(),
      config: () => this.config,
      requireEnabled: (provider) => this.requireEnabled(provider),
      orchestration: () => this.orchestration,
      setOrchestration: (value) => {
        this.orchestration = value;
      },
      // A primary provider change is application-wide; it restarts the caller's project chat.
      resetChatIdentity: () => {
        this.projectHost.scopeOrApplication.state.chatKey = "";
      },
      syncOrchestrationChat: () => this.chats.syncOrchestrationChat(),
      beginProviderChange: () => this.relay.beginProviderChange(),
      cancelSearchSummary: () => this.search.cancelSearchSummary(),
      changed: () => this.changed(),
    });
    this.search = new HostSearch({
      deps: this.deps,
      env: this.env,
      dialogs: this.dialogs,
      helpers: this.helpers,
      projects: this.projectHost,
      closing: () => this.closing,
      database: () => this.database,
      requireDatabase: () => this.requireDatabase(),
      assertDatabaseRequest: (epoch) => this.assertDatabaseRequest(epoch),
      databaseWrite: (epoch, operation) => this.databaseWrite(epoch, operation),
      openDirectory: (directory) => this.openDirectory(directory),
      requireEnabled: (provider) => this.requireEnabled(provider),
      orchestration: () => this.orchestration,
      config: () => this.config,
      activePrompts: () => this.activePrompts(),
      memories: (query) => this.memory.find(query),
      indexedPaths: (root, query, signal) => this.codebase.indexedPaths(root, query, signal),
      revision: () => this.revision,
      changed: () => this.changed(),
    });
    this.chatTools = new HostChatTools({
      deps: this.deps,
      env: this.env,
      projects: this.projectHost,
      git: this.git,
      planning: this.planning,
      reviewing: this.reviewing,
      library: this.library,
      knowledgeModel: this.knowledgeModel,
      snapshots: this.snapshots,
      githubService: this.githubService,
      codebase: this.codebase,
      agentSetup: this.agentSetup,
      poller: { snapshot: () => this.poller.snapshot() },
      orchestrationAutoApproval: this.orchestrationAutoApproval,
      orchestration: () => this.orchestration,
      config: () => this.config,
      readConfig: () => this.readConfig(),
      reloadConfig: () => this.reloadConfig(),
      enabledConfig: () => this.enabledConfig(),
      requireEnabled: (provider) => this.requireEnabled(provider),
      database: () => this.database,
      requireWorkspace: () => this.requireWorkspace(),
      requireScope: (scope, session) => this.chats.requireScope(scope, session),
      assertCapacity: (session, ownReservation) =>
        this.chats.assertCapacity(session, ownReservation),
      liveView: (id) => this.runs.liveView(id),
      liveBatch: (id) => this.runs.liveBatch(id),
      specChats: () => this.chats.specChats,
      specTool: (name, args, scope) => this.plugins.specTool(name, args, scope),
      factoryTool: (name, args, scope) => this.plugins.factoryTool(name, args, scope),
      taskLoop: (store) => this.changes.taskLoop(store),
      mergedEvents: (workspace, runId, live) => this.runs.mergedEvents(workspace, runId, live),
      startBatch: (...a) => this.runs.startBatch(...a),
      continueRun: (...a) => this.runs.continueRun(...a),
      saveChat: (session) => this.chats.saveChat(session),
      persistChatSoon: (session) => this.chats.persistChatSoon(session),
      chatExclusive: (session, operation) => this.chats.chatExclusive(session, operation),
      changed: () => this.changed(),
    });
    // Relay and Custom Assistants call the project tools a project chat has, in the known project
    // whose folder the call names, loaded on demand and held for the call.
    const knownAt = async (folder: string) => {
      for (const entry of this.knownProjects)
        if (await samePath(entry.path, folder).catch(() => false)) return entry;
    };
    this.relay.attachProjectTools({
      list: () => this.knownProjects.map((entry) => entry.path),
      projectId: async (folder) => (await knownAt(folder))?.id,
      call: async (name, args, { project, chat, signal }) => {
        const known = await knownAt(project);
        if (!known)
          throw new Error(
            `${project} is not a known project. Name a folder from code60_get_context's projects, or add the folder as a project first.`,
          );
        const path = known.path;
        return this.onDemand.lease(known.id, async () => {
          const owner = this.projectHost.find(path);
          if (!owner) throw new Error("This project could not be opened");
          return this.projectHost.run(owner, () =>
            this.chatTools.callProjectTool(name, args, chat, signal),
          );
        });
      },
    });
    const host = this;
    this.runs = new HostRuns({
      deps: this.deps,
      env: this.env,
      dialogs: this.dialogs,
      projects: this.projectHost,
      relay: this.relay,
      memory: this.memory,
      modelDefaults: this.modelDefaults,
      diffReads: this.diffReads,
      terminals: this.terminals,
      poller: {
        poll: (key, reason) => this.poller.poll(key, reason),
        context: (active, visibility) => this.poller.context(active, visibility),
      },
      git: this.git,
      planning: this.planning,
      reviewing: this.reviewing,
      chatTools: this.chatTools,
      closing: () => this.closing,
      forceClosing: () => this.forceClosing,
      active: () => this.active,
      get database() {
        return host.database;
      },
      requireDatabase: () => this.requireDatabase(),
      requireWorkspace: () => this.requireWorkspace(),
      requireEnabled: (provider) => this.requireEnabled(provider),
      enabledConfig: () => this.enabledConfig(),
      orchestrationAutoApproval: this.orchestrationAutoApproval,
      savedPrompts: () => this.savedPrompts,
      revision: () => this.revision,
      connectorResources: (role, root) => this.connectorResources(role, root),
      codebaseSessionResources: (path) => this.codebase.workerResources(path, this.connectors),
      exclusive: (operation) => this.exclusive(operation),
      changed: (projectId) => (projectId === undefined ? this.changed() : this.changed(projectId)),
    });
    this.chats = new HostChats({
      withProject: (projectId, operation) =>
        this.knownProjects.some((entry) => entry.id === projectId)
          ? this.onDemand.lease(projectId, operation)
          : operation(),
      deps: this.deps,
      dialogs: this.dialogs,
      helpers: this.helpers,
      projects: this.projectHost,
      relay: this.relay,
      memory: this.memory,
      agentSetup: this.agentSetup,
      modelDefaults: this.modelDefaults,
      diffReads: this.diffReads,
      planning: this.planning,
      reviewing: this.reviewing,
      knowledgeModel: this.knowledgeModel,
      chatTools: this.chatTools,
      schedules: this.schedules,
      changes: this.changes,
      closing: () => this.closing,
      forceClosing: () => this.forceClosing,
      get config() {
        return host.config;
      },
      readConfig: () => this.readConfig(),
      get database() {
        return host.database;
      },
      requireDatabase: () => this.requireDatabase(),
      requireWorkspace: () => this.requireWorkspace(),
      requireEnabled: (provider) => this.requireEnabled(provider),
      get orchestration() {
        return host.orchestration;
      },
      orchestrationAutoApproval: this.orchestrationAutoApproval,
      activePrompts: () => this.activePrompts(),
      revision: () => this.revision,
      nextRevision: () => ++this.revision,
      liveView: (id) => this.runs.liveView(id),
      watchesChat: (projectId, runId) => this.details.watchesConversation(projectId, runId),
      connectorResources: (role, root) => this.connectorResources(role, root),
      changeHarnessMode: (id, change, chat) => this.runs.changeHarnessMode(id, change, chat),
      saveModelDefault: (id, chat) => this.runs.saveModelDefault(id, chat),
      exclusive: (operation) => this.exclusive(operation),
      changed: (projectId) => (projectId === undefined ? this.changed() : this.changed(projectId)),
    });
    this.poller = new ScopedPoller(
      (key) => this.polling.pollOwner(key),
      (scope) => this.changed(scope?.kind === "target" ? scope.id : null),
      undefined,
      () => this.polling.projectPollOwners(),
    );
    this.polling = new HostPolling({
      deps: this.deps,
      preferences: this.storage.preferences,
      projects: this.projectHost,
      poller: this.poller,
      relayFiles: this.relayFiles,
      providers: this.providers,
      search: this.search,
      chats: this.chats,
      hasActiveWork: () => this.hasActiveWork,
      active: () => this.active,
      watched: (owner) => this.onDemand.watched(owner),
      get database() {
        return host.database;
      },
      requireDatabase: () => this.requireDatabase(),
      assertDatabaseRequest: (epoch) => this.assertDatabaseRequest(epoch),
      requireWorkspace: () => this.requireWorkspace(),
      readConfig: () => this.readConfig(),
      config: () => this.config,
      setConfig: (config) => this.setConfig(config),
      orchestration: () => this.orchestration,
      setOrchestration: (value) => {
        this.orchestration = value;
      },
      readPrompts: (database) => this.readPrompts(database),
      commands: () => this.commands,
      setCommands: (value) => {
        this.commands = value;
      },
      savedPrompts: () => this.savedPrompts,
      setSavedPrompts: (value) => {
        this.savedPrompts = value;
      },
      exclusive: (operation) => this.exclusive(operation),
      changed: () => this.changed(),
    });
  }

  /**
   * The only place the application reads `config.json`. It is re-read before actions that launch or
   * change agents, so edits apply without a restart; the "config" poller also reloads it.
   */
  private readConfig(): Promise<Config> {
    return loadConfig(this.deps.fs, this.env);
  }

  /** Reads `config.json` and publishes it as the current configuration. */
  private async reloadConfig(): Promise<Config> {
    const config = await this.readConfig();
    await this.setConfig(config);
    return config;
  }

  private async setConfig(config: Config): Promise<void> {
    if (JSON.stringify(this.config?.agents) !== JSON.stringify(config.agents))
      await this.agentSetup.cancel();
    const changed = JSON.stringify(this.config) !== JSON.stringify(config);
    this.config = config;
    if (changed) this.changed();
  }

  private requireEnabled(provider: string): void {
    if (!this.agentSetup.complete) throw new Error("Complete agent setup first");
    if (!this.agentSetup.enabled.includes(provider))
      throw new Error(`Agent '${provider}' is not enabled. Connect it in Providers.`);
  }

  private async enabledConfig() {
    const config = await this.reloadConfig();
    if (!this.agentSetup.complete) throw new Error("Complete agent setup first");
    return {
      ...config,
      defaultAgent: this.agentSetup.record?.primary ?? config.defaultAgent,
      agents: Object.fromEntries(
        Object.entries(config.agents).filter(([id]) => this.agentSetup.enabled.includes(id)),
      ),
    };
  }

  /**
   * Runs `operation` on the Work Owners of the open project at `folder`, in that project's scope.
   * Undefined when no open project is there: its Work Owners cannot take anything now.
   */
  private async inSpecChats<T>(
    folder: string,
    operation: (chats: SpecChats) => Promise<T>,
  ): Promise<T | undefined> {
    let known: ProjectEntry | undefined;
    for (const entry of this.knownProjects)
      if (await samePath(entry.path, folder).catch(() => false)) known = entry;
    const owner = known ? this.projectHost.find(known.path) : undefined;
    if (!owner?.state.workspace) return undefined;
    return this.projectHost.run(owner, () => operation(this.chats.specChats));
  }

  /**
   * Hands one decision of a Factory build to the Work Owner of the spec it builds (SEC-2.3.3);
   * the engine applies the point's default when the Work Owner gives no answer.
   */
  specChatDecision(
    target: { repository: string; specId: string; workflowId: string },
    decision: WorkflowChatDecision,
  ): Promise<unknown> {
    return this.inSpecChats(target.repository, (chats) =>
      chats.decide(target.specId, decision, target.workflowId),
    ).catch(() => undefined);
  }

  /**
   * A workflow waits on a question Code60 asks: the chat that owns it, a build's Work Owner
   * or the project chat that started it, gets the question as a turn of its own
   * (SEC-2.3.3). A chat that no longer exists gets nothing; the workflow still waits.
   */
  workflowQuestion(
    target: { repository: string; owner: { specId: string } | { chatId: string } },
    question: SpecChatBuildQuestion,
  ): Promise<boolean> {
    // Undefined when the project is not open here: the question is handed over at a later sweep.
    return this.inSpecChats(target.repository, (chats) => chats.question(target.owner, question))
      .then((delivered) => delivered === true)
      .catch((cause: unknown) => {
        process.emitWarning(
          `Could not hand the workflow's question to its chat: ${diagnosticMessage(cause)}`,
          { code: "CODE60_SPEC_CHAT" },
        );
        return false;
      });
  }

  /** The text one prompt delivered, by the hash its envelope names. */
  deliveredText(sha256: string): Promise<string | null> {
    return deliveredTextOf(this.deps.fs, sha256);
  }

  /** The Factory moved a spec on its line: its chat hears of it, or closes at Done. */
  specChatMoved(project: string, specId: string, status: string, stage: string, note: string) {
    void this.inSpecChats(project, (chats) => chats.moved(specId, status, stage, note)).catch(
      (cause: unknown) =>
        process.emitWarning(`Could not tell the spec's Work Owner: ${diagnosticMessage(cause)}`, {
          code: "CODE60_SPEC_CHAT",
        }),
    );
  }

<<<<<<< HEAD
  /**
   * The chat ids of each spec's chats, open or closed, over every project: the loaded projects'
   * chats, and the saved chats of every other known project. A chat's id is its directory's
   * name, the conversation id its turns and its workers' turns are recorded under.
   */
  specChatIds(): Map<string, string[]> {
    const ids = new Map<string, Set<string>>();
    const add = (specId: string, chatId: string) => {
      const chats = ids.get(specId) ?? new Set<string>();
      chats.add(chatId);
      ids.set(specId, chats);
    };
    // Known projects startup did not index are read once, in the background, for the next refresh.
    if (this.database) {
      const loaded = new Set(this.projectHost.all().map((owner) => owner.state.workspace?.dir));
      void this.chatIndex.indexSpecChats(
        this.database.path,
        this.knownProjects.map((entry) => entry.path).filter((path) => !loaded.has(path)),
      );
    }
    for (const { specId, chatId } of this.chatIndex.specChats()) add(specId, chatId);
    for (const owner of this.projectHost.all())
      for (const session of owner.state.conversations.sessions) {
        const chatId = session.chatDirectory
          ? basename(session.chatDirectory)
          : session.saved?.directoryId;
        if (session.spec?.id && chatId) add(session.spec.id, chatId);
      }
    return new Map([...ids].map(([specId, chats]) => [specId, [...chats]]));
  }

  /** Drafts a workflow; with `repository`, the draft may search that repository's code. */
  async draftWorkflow(input: string, signal: AbortSignal, repository?: string) {
    const provider = this.agentSetup.record?.primary;
    this.requireEnabled(provider ?? "");
    const agent = provider ? this.config?.agents[provider] : undefined;
    if (!provider || !agent) throw new Error("Connect a verified primary provider first");
    const identity = JSON.stringify(agent.command);
    const cwd = await this.helpers.use();
    const { draftWorkflow } = await import("../core/index.js");
    const result = await draftWorkflow(
      this.deps.agents,
      { name: provider, command: agent.command, cwd },
      input,
      signal,
      repository ? this.codebaseSessionResources(repository) : undefined,
    );
    this.requireEnabled(provider);
    if (
      this.agentSetup.record?.primary !== provider ||
      JSON.stringify(this.config?.agents[provider]?.command) !== identity
    )
      throw new Error("Drafting provider changed. Generate the draft again.");
    return result;
  }

||||||| 5be18c6e
  /** Drafts a workflow; with `repository`, the draft may search that repository's code. */
  async draftWorkflow(input: string, signal: AbortSignal, repository?: string) {
    const provider = this.agentSetup.record?.primary;
    this.requireEnabled(provider ?? "");
    const agent = provider ? this.config?.agents[provider] : undefined;
    if (!provider || !agent) throw new Error("Connect a verified primary provider first");
    const identity = JSON.stringify(agent.command);
    const cwd = await this.helpers.use();
    const { draftWorkflow } = await import("../core/index.js");
    const result = await draftWorkflow(
      this.deps.agents,
      { name: provider, command: agent.command, cwd },
      input,
      signal,
      repository ? this.codebaseSessionResources(repository) : undefined,
    );
    this.requireEnabled(provider);
    if (
      this.agentSetup.record?.primary !== provider ||
      JSON.stringify(this.config?.agents[provider]?.command) !== identity
    )
      throw new Error("Drafting provider changed. Generate the draft again.");
    return result;
  }

=======
>>>>>>> 7d10a41a39f5d03f67437e2e7a533433683ed44a
  get hasActiveWork(): boolean {
    return (
      this.relay.active ||
      this.projectHost
        .all()
        .some((owner) =>
          this.projectHost.run(
            owner,
            () =>
              this.active ||
              this.conversations.sessions.some((session) =>
                session.chat
                  ?.runs()
                  .some((run) => ["queued", "running", "waiting"].includes(run.status)),
              ),
          ),
        )
    );
  }

  /** True while the scoped project, or outside a scope any open project, has a live batch. */
  get active(): boolean {
    const scope = this.projectHost.scope;
    return (scope ? [scope] : this.projectHost.all()).some((owner) =>
      [...owner.state.batches.values()].some((batch) => batch.active),
    );
  }

  get connected(): boolean {
    return this.database !== undefined;
  }

  snapshot(allEvents = true, summaries = false): Snapshot {
    return this.snapshots.snapshot(allEvents, summaries);
  }

  subscribe(listener: (snapshot: Snapshot) => void, summaries = false): () => void {
    const listeners = summaries ? this.summaryListeners : this.listeners;
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  /**
   * Loads the known project a detail request names by its stored ID, so a view can watch any
   * known project. The subscription that follows keeps it loaded until it ends.
   */
  async loadDetailProject(value: DetailRequest): Promise<void> {
    const { scope } = parseDetailRequest(value);
    if (scope.kind === "target" || !scope.projectId) return;
    const stored = scope.projectId;
    if (!this.knownProjects.some((entry) => entry.id === stored)) return;
    this.assertDatabaseRequest(scope.databaseEpoch);
    const owner = await this.onDemand.ensure(stored);
    // Nothing watches it yet; check again later in case no subscription follows.
    this.onDemand.scheduleUnload(owner);
  }

  subscribeDetails(value: DetailRequest, emit: (frame: DetailFrame) => void): void {
    const request = parseDetailRequest(value);
    this.details.subscribe(request, this.revision, {
      ...this.snapshots.detailSource(request.scope, request.subscriptionId),
      emit,
    });
    // A watched project polls as if shown.
    const { scope } = request;
    if (scope.kind !== "target" && scope.projectId) {
      const owner = this.projectHost.byId(scope.projectId);
      this.projectHost.run(owner, () => this.poller.context(this.active));
    }
  }

  readDetails(value: DetailRequest): DetailFrame {
    return this.details.read(parseDetailRequest(value), this.revision);
  }

  unsubscribeDetails(value: unknown): void {
    this.details.unsubscribe(parseDetailIdentity(value).subscriptionId);
    this.unwatched();
  }

  clearDetailSubscriptions(): void {
    this.knowledgeModel.knowledge.resetRenderer();
    this.details.clear();
    this.unwatched();
  }

  /** A view stopped watching: projects it showed stop polling, and on-demand ones may unload. */
  private unwatched(): void {
    if (this.closing) return;
    this.poller.context(this.active);
    this.onDemand.recheck();
  }

  setRelayFileContext(value: unknown): void {
    const context = parseRelayFileContext(value);
    const owner = this.details.capture(context.subscriptionId);
    if (this.closing) throw new Error("Relay files are unavailable");
    const root = this.relay.fileRoot(owner.scope);
    this.relayFiles.set(
      context,
      root,
      owner.valid,
      owner.scope.kind === "project" ? undefined : owner.scope.conversationId,
    );
  }

  private changed(projectId: string | null = this.projectHost.scopeOrApplication.id): void {
    const owner =
      projectId === this.projectHost.fallback.id
        ? this.projectHost.fallback
        : this.projectHost.all().find((owner) => owner.id === projectId);
    if (owner && !owner.closed) owner.state.detailRevision++;
    this.revision += 1;
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      // A change while building these frames schedules another frame; label both with
      // the revision captured here so its predecessor matches what listeners received.
      const revision = this.revision;
      const previousRevision = this.publishedRevision;
      // Warnings are pushed from many places; each publish keeps only the newest.
      for (const { state } of this.projectHost.all())
        state.warnings.splice(0, state.warnings.length - MAX_PROJECT_WARNINGS);
      this.details.publish(revision);
      const snapshot = this.listeners.size
        ? { ...this.snapshot(false), revision, previousRevision }
        : undefined;
      const summary = this.summaryListeners.size
        ? { ...this.snapshot(false, true), revision, previousRevision }
        : undefined;
      this.publishedRevision = revision;
      for (const runtime of this.projectHost.all()) {
        runtime.state.pending = [];
        for (const session of runtime.state.conversations.sessions) session.chatPending = [];
      }
      if (snapshot)
        for (const listener of this.listeners) {
          try {
            listener(snapshot);
          } catch {
            this.listeners.delete(listener);
          }
        }
      if (summary)
        for (const listener of this.summaryListeners) {
          try {
            listener(summary);
          } catch {
            this.summaryListeners.delete(listener);
          }
        }
    }, 40);
  }

  private queueAction<T>(operation: () => Promise<T>): Promise<T> {
    this.queuedActions++;
    const result = this.queue.then(operation).finally(() => {
      this.queuedActions--;
    });
    this.queue = result.catch(() => {});
    return result;
  }
  /**
   * Serializes an operation with every other action. It keeps its caller's project scope and
   * adds none: outside a scope the operation may not read project state.
   */
  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const owner = this.projectHost.scope;
    return this.queueAction(() => {
      if (this.closing) throw new Error("The app is stopping");
      if (!owner) return operation();
      this.projectHost.assertCurrent(owner);
      return this.projectHost.run(owner, operation);
    });
  }

  /**
   * Serializes an application lifecycle operation in its caller's scope, else the application's
   * own runtime. Restoring, connecting a database and opening a folder name the project they
   * open; no project is their implicit target.
   */
  private lifecycle<T>(operation: () => Promise<T>): Promise<T> {
    return this.projectHost.run(this.projectHost.scopeOrApplication, () =>
      this.exclusive(operation),
    );
  }

  /** Reconnects to the database remembered from the previous launch, optionally initializing the default database when none is selected. */
  restore(options: { prepareDefaultDatabase?: boolean } = {}): Promise<void> {
    return this.lifecycle(async () => {
      try {
        await this.modelDefaults.load();
      } catch {
        this.warnings.push(
          "Saved model defaults could not be read. Existing preferences were preserved.",
        );
      }
      await this.providers.restoreSettings(this.warnings);
      try {
        this.agentSetup.restore(await this.storage.preferences.agentSetup?.());
        this.orchestration = {
          provider: this.agentSetup.record?.primary ?? null,
          allowAll: this.orchestration.allowAll,
          githubAutoApproval: this.orchestration.githubAutoApproval ?? false,
          connection: "idle",
          error: null,
        };
      } catch {
        this.warnings.push("Agent setup needs to be completed again.");
      }
      try {
        const overrides = (await this.storage.preferences.polling?.()) ?? {};
        this.poller.configure(overrides);
        this.relayFiles.configure(overrides);
        this.polling.pollOverrides = overrides;
      } catch {
        this.warnings.push("Invalid saved polling settings. Using defaults.");
      }
      try {
        await this.reloadConfig();
      } catch (error) {
        this.warnings.push(message(error));
      }
      let path: string | undefined;
      try {
        path = this.storage.preferences.selection
          ? (await this.storage.preferences.selection()).path
          : await this.storage.preferences.read();
      } catch (error) {
        this.databaseError = `Could not read the saved database setting: ${message(error)}`;
      }
      if (path === undefined && !this.databaseError && options.prepareDefaultDatabase) {
        try {
          path = await prepareSetupDatabase(this.env, this.storage.preferences);
        } catch (error) {
          emitLog(this.deps.log, {
            event: "database.connect",
            operationId: randomUUID(),
            outcome: "failed",
            errorCategory: "storage",
          });
          this.databaseError = `Could not initialize the default database. ${message(error)}`;
        }
      }
      if (path !== undefined) {
        try {
          if (this.storage.preferences.selection) await inspectSetupDatabase(path);
          const database = this.storage.openDatabase(path, false);
          this.attach(database);
          emitLog(this.deps.log, {
            event: "database.connect",
            operationId: randomUUID(),
            outcome: "succeeded",
          });
        } catch (error) {
          emitLog(this.deps.log, {
            event: "database.connect",
            operationId: randomUUID(),
            outcome: "failed",
            errorCategory: "storage",
          });
          this.databaseError = `Could not reconnect to the saved database. ${message(error)}`;
        }
      }
      await this.chats.syncOrchestrationChat();
      await this.restoreOpenProjects();
      this.changed();
      this.poller.context(this.active);
    });
  }

  /** Private management-only setup; never replaces a connected database or invokes browser dialogs. */
  prepareInitialDatabase(): Promise<{ state: "ready" }> {
    return this.lifecycle(async () => {
      const path = await prepareSetupDatabase(
        this.env,
        this.storage.preferences,
        this.database?.path,
      );
      if (!this.database) {
        const database = this.storage.openDatabase(path, false);
        try {
          this.projectHost.replaceDatabase();
          this.forgetLoadsOnDemand();
          this.projectHost.run(this.projectHost.fallback, () => {
            this.attach(database);
            this.changed();
          });
        } catch (error) {
          database.close();
          throw error;
        }
      }
      return { state: "ready" as const };
    });
  }

  workflowProviders(): {
    providers: import("../bridge/index.js").WorkflowProviderOption[];
    defaultProvider: string | null;
  } {
    const setup = this.agentSetup.record;
    const enabled = new Set(setup?.enabled ?? []);
    const primary = setup?.primary ?? null;
    const providers = PROVIDERS.map((p) => ({
      id: p.id,
      name: p.name,
      ready: enabled.has(p.id) && Boolean(this.config?.agents[p.id]),
    }));
    const defaultProvider =
      primary && providers.some((p) => p.id === primary && p.ready)
        ? primary
        : (providers.find((p) => p.ready)?.id ?? null);
    return { providers, defaultProvider };
  }

  resolveWorkflowProvider(providerId: string, cwd: string): import("../core/index.js").AgentSpec {
    const target = providerId || this.agentSetup.record?.primary || "";
    if (!target) {
      throw new WorkflowProviderError("Connect a verified provider first.");
    }
    try {
      this.requireEnabled(target);
    } catch (error) {
      throw new WorkflowProviderError(
        error instanceof Error ? error.message : `Provider '${target}' is not verified.`,
      );
    }
    const agent = this.config?.agents[target];
    if (!agent) {
      throw new WorkflowProviderError(`Provider '${target}' is unavailable.`);
    }
    return { name: target, command: agent.command, cwd };
  }

  async initialDatabaseStatus(): Promise<{ state: "ready" | "not-selected" | "unavailable" }> {
    try {
      const selected = await this.storage.preferences.selection?.();
      if (!selected) return { state: "unavailable" };
      if (!selected.path) return { state: "not-selected" };
      await inspectSetupDatabase(selected.path);
      return { state: this.database?.path === selected.path ? "ready" : "unavailable" };
    } catch {
      return { state: "unavailable" };
    }
  }

  /** Connects to another database. On failure the current connection stays in use. */
  connect(
    path: string,
    create: boolean,
    databaseEpoch = this.projectHost.databaseEpoch,
  ): Promise<void> {
    const operationId = randomUUID();
    const began = Date.now();
    return this.lifecycle(async () => {
      this.assertDatabaseRequest(databaseEpoch);
      await this.search.clearSearch();
      return this.connectRetainedDatabase(path, create);
    }).then(
      () => {
        emitLog(this.deps.log, {
          event: "database.connect",
          operationId,
          outcome: "succeeded",
          durationMs: Date.now() - began,
        });
      },
      (error: unknown) => {
        emitLog(this.deps.log, {
          event: "database.connect",
          operationId,
          outcome: "failed",
          durationMs: Date.now() - began,
          errorCategory: "storage",
        });
        throw error;
      },
    );
  }

  /** Opens a folder chosen by the user and adds it to the project history. */
  /** Opens a project folder; resolves to the opened project's runtime ID. */
  open(directory: string, databaseEpoch = this.projectHost.databaseEpoch): Promise<string> {
    return this.lifecycleWrite(databaseEpoch, () => this.openDirectory(directory));
  }

  /** Read-only Git readiness inspection for pre-open confirmation summaries. */
  inspectGitReadiness(directory: string): Promise<GitReadiness> {
    return this.git.probeGit(directory);
  }

  private async connectRetainedDatabase(path: string, create: boolean): Promise<void> {
    const database = this.storage.openDatabase(path, create);
    try {
      const owners = this.projectHost.all();
      if (
        owners.some(
          (owner) =>
            owner.state.workspace ||
            owner.state.conversations.sessions.some((session) => session.chat),
        ) &&
        !(await this.dialogs.confirm(
          "replace-database",
          "This stops and closes database-owned projects and chats. Relay and its workers will keep running.",
        ))
      ) {
        database.close();
        return;
      }
      const stopped = await Promise.allSettled([
        this.terminals.closeDatabaseOwned(),
        ...owners.map((owner) => this.projectHost.run(owner, () => this.stopProject())),
      ]);
      if (stopped.some((result) => result.status === "rejected"))
        throw new Error(
          "Database replacement stopped because some project work could not be stopped.",
        );
      await this.storage.preferences.write(database.path).catch((error: unknown) => {
        throw new Error(`Could not remember the database: ${message(error)}`);
      });
      const previous = this.database;
      this.attach(database);
      previous?.close();
      for (const owner of owners) {
        owner.state.conversations.stop();
        this.projectHost.run(owner, () => this.detach());
      }
      this.projectHost.replaceDatabase();
      this.forgetLoadsOnDemand();
      await this.projectHost.run(this.projectHost.fallback, async () => {
        // `attach()` ran in a project that was just replaced, so its skipped-prompt warnings
        // went with it; record them in the new database's application context.
        this.savedPrompts = this.readPrompts(database);
        await this.reloadConfig();
        await this.chats.syncOrchestrationChat();
        await this.restoreOpenProjects();
      });
      this.poller.invalidate(["history", "worktrees", "files", "configurations"]);
      this.changed();
    } catch (cause) {
      if (this.database !== database) database.close();
      throw cause;
    }
  }

  /**
   * Opens a folder only if it is already in the connected database's history; resolves to the
   * opened project's runtime ID.
   */
  openProject(path: string, databaseEpoch?: number): Promise<string> {
    return this.lifecycleWrite(databaseEpoch, async () => {
      if (!this.projects.some((project) => project.path === path))
        throw new Error("This project is not in the database's history");
      return this.openDirectory(path);
    });
  }

  /** Removes a project from the history. Its folder and run records are not touched. */
  removeProject(path: string, databaseEpoch?: number): Promise<void> {
    return this.lifecycleWrite(databaseEpoch, async () => {
      const database = this.requireDatabase();
      if (!this.projects.some((project) => project.path === path))
        throw new Error("This project is not in the database's history");
      await this.search.clearSearch();
      database.remove(path);
      this.refreshProjects(database);
      this.changed();
    });
  }

  /** Clears the whole project history after confirmation. Resolves false when declined. */
  clearProjects(databaseEpoch?: number): Promise<boolean> {
    return this.lifecycleWrite(databaseEpoch, async () => {
      const database = this.requireDatabase();
      if (this.projects.length === 0) return true;
      const confirmed = await this.dialogs.confirm(
        "clear-history",
        `This removes all ${this.projects.length} projects from ${database.path}. Project folders and their runs are not affected.`,
      );
      if (!confirmed) return false;
      await this.search.clearSearch();
      database.clear();
      this.refreshProjects(database);
      this.changed();
      return true;
    });
  }

  private requireDatabase(): ProjectDatabase {
    if (this.database === undefined) throw new Error("Connect to a database first");
    return this.database;
  }

  private async openDirectory(directory: string): Promise<string> {
    return this.openRetainedProject(directory);
  }

  private async restoreOpenProjects(): Promise<void> {
    if (!this.projectSession) return;
    let projects: string[];
    try {
      projects = await this.projectSession.load();
      this.projectSessionPaths = projects;
    } catch {
      this.projectSessionWarnings.push(
        "Saved open projects could not be read safely. Their files were preserved; open projects manually or repair the saved session.",
      );
      return;
    }
    for (const path of projects) {
      if (this.closing) break;
      try {
        await this.openRetainedProject(path, true);
      } catch {
        this.projectSessionWarnings.push(
          `Could not reopen project: ${path}. Its saved chats were preserved. Open it manually when the folder is available.`,
        );
      }
    }
  }

  private async saveOpenProjects(): Promise<void> {
    if (!this.projectSession) return;
    try {
      await this.projectSession.save(this.projectSessionPaths);
    } catch {
      const warning =
        "Open projects could not be saved. Changes may not survive restarting Code60.";
      if (!this.projectSessionWarnings.includes(warning)) {
        this.projectSessionWarnings.push(warning);
        this.changed();
      }
    }
  }

  private async openRetainedProject(directory: string, restoring = false): Promise<string> {
    const database = this.requireDatabase();
    let dir: string;
    try {
      dir = await realpath(directory);
      if (!(await stat(dir)).isDirectory()) throw new Error("not a folder");
    } catch {
      throw new Error(`This folder is not available: ${directory}`);
    }
    // Keep unavailable saved entries, including their order and capacity reservation.
    const paths = [
      ...new Set(this.projectSessionPaths.map((path) => (path === directory ? dir : path))),
    ];
    if (!paths.includes(dir)) paths.push(dir);
    if (paths.length > 64)
      throw new Error("Close a saved project before opening another (64-project limit)");
    // A load on demand of the same folder may be under way; opening it makes it a kept project.
    const previous =
      this.projectHost.find(dir) ?? (await this.loading.get(dir)?.catch(() => undefined));
    if (previous && !this.onDemand.has(previous)) {
      if (!restoring) this.openedLast(previous);
      this.projectSessionPaths = paths;
      if (!restoring) await this.saveOpenProjects();
      return previous.id;
    }
    if (previous) this.onDemand.keep(previous);
    const owner = previous ?? (await this.loadRuntime(dir, restoring));
    this.projectSessionPaths = paths;
    if (!restoring) {
      try {
        database.record(dir, this.deps.clock.now().toISOString());
        this.refreshProjects(database);
      } catch (cause) {
        owner.state.warnings.push(`Could not save this project to the database: ${message(cause)}`);
      }
      this.openedLast(owner);
      await this.saveOpenProjects();
    }
    return owner.id;
  }

  /** Lists a known project's saved chats, as for one past the most recent that startup read. */
  private async indexChats(storedId: string): Promise<void> {
    const known = this.knownProjects.find((entry) => entry.id === storedId);
    if (!known || !this.database) throw new Error("This project instance is no longer open");
    await this.chatIndex.refresh(this.database.path, [known.path]);
  }

  /** A project that unloads may have changed its chats: list them again from storage. */
  private reindexChats(path: string | null | undefined): void {
    if (path && this.database) void this.chatIndex.refresh(this.database.path, [path]);
  }

  /** A database switch or shutdown revokes every runtime, so no unload is left to run. */
  private forgetLoadsOnDemand(): void {
    this.chatIndex.clear();
    this.onDemand.forget();
  }

  /**
   * Loads a folder's runtime, or joins the load already under way, so one folder never has two
   * runtimes or one initialized twice.
   */
  private loadRuntime(dir: string, restoring: boolean): Promise<ProjectOwner> {
    const pending = this.loading.get(dir);
    if (pending) return pending;
    const load = this.initializeRuntime(dir, restoring).finally(() => this.loading.delete(dir));
    this.loading.set(dir, load);
    return load;
  }

  private async initializeRuntime(dir: string, restoring: boolean): Promise<ProjectOwner> {
    const database = this.requireDatabase();
    const workspace = await openWorkspace(this.deps, dir, this.env, true);
    const history = await listRuns(commandDeps(this.deps, workspace));
    const owner = this.projectHost.open(dir);
    await this.projectHost.run(owner, async () => {
      this.workspace = workspace;
      this.codebase.trackRepository(dir);
      this.history = history;
      await this.runs.loadWorkerQueues();
      this.gitState = await this.git.probeGit(dir);
      try {
        this.reviews = await ReviewStore.open(
          join(
            dirname(database.path),
            ".code60_workspace",
            "reviews",
            createHash("sha256").update(database.path).digest("hex"),
          ),
          dir,
        );
      } catch (cause) {
        this.warnings.push(`Reviews unavailable: ${message(cause)}`);
      }
      await this.chats.syncProjectChat(false, !restoring);
    });
    return owner;
  }

  /** A project a person opened starts polling, and windows hear about it. */
  private openedLast(owner: ProjectOwner): void {
    this.projectHost.run(owner, () => this.poller.context(this.active));
    this.changed(owner.id);
  }

  async openTerminal(value: unknown): Promise<TerminalSessionInfo> {
    if (this.closing) throw new Error("Application is closing");
    const request = parseTerminalOpen(value);
    if (request.target.kind === "relay" || request.target.kind === "relay-worker") {
      const resolved = await this.relay.terminalTarget(
        request.target.conversationId,
        request.target.kind === "relay-worker" ? request.target.runId : undefined,
      );
      return this.terminals.open(
        {
          ...resolved,
          projectId: null,
          databaseOwned: false,
        },
        request.cols,
        request.rows,
      );
    }
    this.assertDatabaseRequest(request.target.databaseEpoch);
    const owner = request.target.projectId
      ? this.projectHost.byId(request.target.projectId)
      : this.projectHost.callerScope();
    if (owner.closed) throw new Error("This project is no longer open");
    const workspace = owner.state.workspace;
    if (!workspace) throw new Error("Choose a folder first");
    if (request.target.kind === "project") {
      return this.terminals.open(
        {
          cwd: workspace.dir,
          label: basename(workspace.dir) || workspace.dir,
          project: workspace.dir,
          projectId: owner.id,
          targetKind: "project",
          runId: null,
          databaseOwned: true,
        },
        request.cols,
        request.rows,
      );
    }
    const runId = request.target.runId;
    let record: { agent: string; worktree?: string | null } | undefined;
    for (const batch of owner.state.batches.keys()) {
      const live = batch.runs().find((entry) => entry.id === runId);
      if (live) {
        record = { agent: live.agent, worktree: live.worktree };
        break;
      }
    }
    if (!record) {
      const listed = owner.state.history.find((entry) => entry.record.id === runId);
      if (listed) record = { agent: listed.record.agent, worktree: listed.record.worktree };
    }
    if (!record) {
      try {
        const stored = await workspace.store.read(runId);
        record = { agent: stored.agent, worktree: stored.worktree };
      } catch {
        throw new Error(`Unknown worker run: ${runId}`);
      }
    }
    const label = owner.state.conversations.worker(runId)?.label ?? record.agent;
    return this.terminals.open(
      {
        cwd: record.worktree || workspace.dir,
        label,
        project: workspace.dir,
        projectId: owner.id,
        targetKind: "project-worker",
        runId,
        databaseOwned: true,
      },
      request.cols,
      request.rows,
    );
  }

  projectAction(value: ProjectAction): Promise<void> {
    const parsed = parseProjectAction(value);
    if (parsed.type === "index-chats") return this.indexChats(parsed.projectId);
    const request = { ...parsed, type: parsed.type };
    const owner = this.projectHost.byId(request.projectId);
    return this.projectHost
      .run(owner, () =>
        this.exclusive(async () => {
          if (!this.workspace) throw new Error("This project is no longer open");
          const folder = this.workspace.dir;
          if (!(await this.dialogs.confirm(...projectActionConfirmation(request.type, folder))))
            return;
          const stopped = await Promise.allSettled([
            this.stopProject(),
            request.type === "stop-folder" ? this.relay.stopFolder(folder) : undefined,
          ]);
          if (stopped.some((result) => result.status === "rejected"))
            throw new Error("Some project work could not be stopped. The project was kept open.");
          if (request.type === "remove") await this.dropRuntime(owner, folder);
          if (request.type === "remove" && this.database) {
            await this.search.clearSearch();
            this.database.remove(folder);
            this.refreshProjects(this.database);
          }
          this.poller.invalidate(["history", "files", "worktrees"]);
          this.changed();
        }),
      )
      .finally(() => this.authentication?.recheckOwners());
  }

  /**
   * Stops a loaded project's work and unloads its runtime, as idle unloading does. The project
   * stays known and its chats are listed from storage; a later request by its ID loads it again.
   * Nothing a person does calls this: they stop a project's work or forget the project.
   */
  unloadProject(projectId: string): Promise<void> {
    const owner = this.projectHost.byId(projectId);
    return this.projectHost
      .run(owner, () =>
        this.exclusive(async () => {
          if (!this.workspace) throw new Error("This project is no longer open");
          const folder = this.workspace.dir;
          const stopped = await Promise.allSettled([this.stopProject()]);
          if (stopped.some((result) => result.status === "rejected"))
            throw new Error("Some project work could not be stopped. The project was kept open.");
          await this.dropRuntime(owner, folder);
          this.reindexChats(folder);
          this.poller.invalidate(["history", "files", "worktrees"]);
          this.changed();
        }),
      )
      .finally(() => this.authentication?.recheckOwners());
  }

  /** Removes a stopped project's runtime and its terminals, and stops reopening it at startup. */
  private async dropRuntime(owner: ProjectOwner, folder: string): Promise<void> {
    await this.terminals.closeByProject(owner.id);
    this.onDemand.keep(owner);
    this.projectHost.remove(owner);
    this.projectSessionPaths = this.projectSessionPaths.filter((path) => path !== folder);
    await this.saveOpenProjects();
  }

  private async stopProject(force = false): Promise<void> {
    this.projectState.launchEpoch++;
    this.conversations.rotateScopes();
    const operation = this.taskOperation;
    operation?.abort.abort(new Error("Project work is stopping"));
    for (const session of this.conversations.sessions) {
      this.conversations.pause(session);
      session.titleTask?.abort.abort();
    }
    const results = await Promise.allSettled([
      operation?.done,
      this.git.cancelGitSetup(),
      this.runs.cancelProjectDiffReads(),
      this.shutdownBatches(force),
      ...this.conversations.sessions.map((session) => session.titleTask?.done),
      ...this.conversations.sessions.map((session) =>
        this.planning.pausePlan(session, "Project work stopped."),
      ),
      ...this.conversations.sessions.map((session) => this.chats.closeMcpGateway(session)),
    ]);
    if (results.some((result) => result.status === "rejected"))
      throw new Error("Some project-owned work could not be stopped");
  }

  private refreshProjects(database: ProjectDatabase): void {
    this.projects = database.list();
    this.knownProjects = database.all();
  }

  private attach(database: ProjectDatabase): void {
    const projects = database.list();
    const known = database.all();
    const prompts = this.readPrompts(database);
    const commands = database.commands();
    this.projects = projects;
    this.knownProjects = known;
    void this.chatIndex.indexRecent(database.path, known);
    this.savedPrompts = prompts;
    this.commands = commands;
    this.database = database;
    this.projectSession = new ProjectSessionStore(database.path);
    this.projectSessionPaths = [];
    this.projectSessionWarnings = [];
    this.databaseError = null;
    this.poller.invalidate(["configurations"]);
  }

  /** Native dialogs capture this before yielding and recheck it before acting. */
  assertDatabaseRequest(epoch: number | undefined): number {
    if (this.closing) throw new Error("The app is stopping");
    if (epoch === undefined) throw new Error("This request needs the current database epoch");
    if (
      epoch !== undefined &&
      (!Number.isSafeInteger(epoch) || epoch < 0 || epoch !== this.projectHost.databaseEpoch)
    )
      throw new Error("The database instance changed. Reopen this view before trying again.");
    return epoch ?? this.projectHost.databaseEpoch;
  }

  /** A database write that opens, replaces or closes the project shown: see `lifecycle`. */
  private lifecycleWrite<T>(epoch: number | undefined, operation: () => Promise<T>): Promise<T> {
    return this.projectHost.run(this.projectHost.scopeOrApplication, () =>
      this.databaseWrite(epoch, operation),
    );
  }

  private databaseWrite<T>(epoch: number | undefined, operation: () => Promise<T>): Promise<T> {
    let captured: number;
    try {
      captured = this.assertDatabaseRequest(epoch);
    } catch (cause) {
      return Promise.reject(cause);
    }
    return this.exclusive(async () => {
      this.assertDatabaseRequest(captured);
      const result = await operation();
      this.assertDatabaseRequest(captured);
      return result;
    }).finally(() => this.authentication?.recheckOwners());
  }

  private readPrompts(database: ProjectDatabase): Partial<PromptTemplates> {
    const saved = database.promptTemplates();
    for (const warning of saved.skipped) {
      if (!this.warnings.includes(warning)) this.warnings.push(warning);
    }
    return saved.templates;
  }

  async openRouterKey(action: OpenRouterKeyAction): Promise<OpenRouterKeyState> {
    const keys = this.openRouterKeys;
    if (!keys) return { status: "unavailable" };
    if (action.action === "set")
      await keys.write(action.key, { temporary: action.temporary === true });
    if (action.action === "clear") await keys.clear();
    return { status: await keys.status() };
  }

  async stopAll(): Promise<void> {
    const results = await Promise.allSettled([
      this.memory.stop(),
      this.search.clearSearch(),
      this.stopAllAgents(),
    ]);
    if (results.some((result) => result.status === "rejected"))
      throw new Error(
        "Some agents or memory operations could not be stopped. Inspect retained work before continuing.",
      );
  }

  private async stopAllAgents(): Promise<void> {
    const owners = this.projectHost.all();
    const results = await Promise.allSettled([
      ...owners.map((owner) => this.projectHost.run(owner, () => this.stopProject())),
      this.relay.stopAll(),
    ]);
    await this.queue;
    const final = await Promise.allSettled(
      owners.map((owner) => this.projectHost.run(owner, () => this.stopProject())),
    );
    this.changed();
    if ([...results, ...final].some((result) => result.status === "rejected"))
      throw new Error("Some agents could not be stopped. Inspect retained work before continuing.");
  }

  async shutdown(force = false): Promise<void> {
    this.details.clear();
    this.closing = true;
    this.authentication?.beginShutdown();
    const results = await Promise.allSettled([
      this.terminals.closeAll(true),
      this.closeMcp(),
      this.memory.close(),
      this.codebase.close(),
      this.helpers.remove(),
      this.search.clearSearch(),
      this.shutdownAgents(force),
    ]);
    await this.runs.settleQueueWrites();
    if (results.some((result) => result.status === "rejected"))
      throw new Error(
        "Some agents or memory operations could not be stopped. Workspaces and Relay ownership were retained.",
      );
  }

  /**
   * Closes MCP in order, but runs every step even when an earlier one fails. A connector that
   * cannot be cleaned up must not leave the credential vault marked unclean (which demotes every
   * saved credential on the next launch) or keep the MCP writer lock held.
   */
  private async closeMcp(): Promise<void> {
    const results = [
      ...(await Promise.allSettled([this.connectors.close()])),
      ...(await Promise.allSettled([this.authentication?.close()])),
      ...(await Promise.allSettled([this.queue])),
      ...(await Promise.allSettled([this.mcp.close()])),
    ];
    const failed = results.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  }

  private async shutdownAgents(force: boolean): Promise<void> {
    return this.shutdownOwners(force);
  }

  private requireWorkspace(): Workspace {
    if (this.workspace === undefined) throw new Error("Choose a folder first");
    return this.workspace;
  }

  private async shutdownOwners(force: boolean): Promise<void> {
    this.closing = true;
    this.forceClosing ||= force;
    this.poller.stop();
    const owners = this.projectHost.all();
    const preliminary = await Promise.allSettled([
      ...owners.map((owner) =>
        this.projectHost.run(owner, () => this.stopProject(this.forceClosing)),
      ),
      this.relay.shutdown(this.forceClosing),
      this.agentSetup.cancel(),
      this.providers.cancelOrchestrationTest(),
      this.runs.cancelDiffReads(),
    ]);
    await this.queue;
    const final = await Promise.allSettled([
      ...owners.map((owner) =>
        this.projectHost.run(owner, () => this.stopProject(this.forceClosing)),
      ),
      this.relay.shutdown(this.forceClosing),
    ]);
    if ([...preliminary, ...final].some((result) => result.status === "rejected"))
      throw new Error(
        "Some agents could not be stopped. Their owners were retained for forced cleanup.",
      );
    for (const owner of owners) {
      this.projectHost.run(owner, () => this.detach());
      owner.state.conversations.stop();
      for (const session of owner.state.conversations.sessions) {
        for (const dispose of session.chatDisposers) dispose();
        session.chatDisposers = [];
      }
      owner.closed = true;
    }
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.forgetLoadsOnDemand();
    this.timer = undefined;
    this.listeners.clear();
    this.database?.close();
    this.database = undefined;
  }

  private detach(): void {
    for (const batch of this.batches.values()) {
      for (const dispose of batch.disposers) dispose();
      batch.disposers = [];
    }
  }

  private async shutdownBatches(force = false): Promise<void> {
    const results = await Promise.allSettled(
      [
        ...this.batches.keys(),
        ...this.conversations.sessions.flatMap((session) => (session.chat ? [session.chat] : [])),
      ].map((batch) => batch.shutdown(force)),
    );
    if (results.some((result) => result.status === "rejected"))
      throw new Error("Some project or orchestration processes could not be stopped.");
  }
}
