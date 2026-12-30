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
  StartRequest,
  WorktreeListing,
} from "../bridge/index.js";
import {
  DEFAULT_PROMPT_TEMPLATES,
  emitLog,
  type GitReadiness,
  type ProjectAction,
  type ProjectRequestIdentity,
  parseCommsToolArgs,
  parseDetailIdentity,
  parseDetailRequest,
  parseProjectAction,
  parseRelayFileContext,
  parseRelayMessageRead,
  parseRelayReview,
  parseTerminalOpen,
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
  type SessionResourceFactory,
  type ShownImageStore,
  shownImageStore,
  type Workspace,
} from "../core/index.js";
import {
  code60Paths,
  diagnosticMessage,
  guardedFetch,
  samePath,
  setEnvironmentPath,
} from "../platform/index.js";
import { assignAgentHandle } from "./agent-handles.js";
import { AgentSetup } from "./agent-setup.js";
import { ApplicationAgents, type BriefArguments } from "./application-agents.js";
import { ArchiveChats } from "./archive-chats.js";
import { workerCleanup } from "./archive-workers.js";
import { ChatIndex } from "./chat-index.js";
import {
  code60SetupPolicy,
  type OpenRouterKeyStore,
  openRouterKeyStore,
} from "./code60-provider.js";
import { CodebaseIndexService, composeSessionResources } from "./codebase-service.js";
import { createCodexProvider } from "./codex-provider.js";
import type { OutcomeDialogs } from "./confirm-outcome.js";
import { ConversationCoordinator } from "./conversation-coordinator.js";
import { ScheduleHub } from "./conversation-schedules.js";
import type { DesktopStorage } from "./desktop-storage.js";
import { DetailSubscriptions } from "./detail-subscriptions.js";
import { DiffReads } from "./diff-reads.js";
import { desktopPath } from "./environment.js";
import type { GitSetup } from "./git-setup.js";
import { GithubService } from "./github.js";
import { HelperDirectory } from "./helper-directory.js";
import { archiveSources, assistantWorkerCleanup, HostArchive } from "./host-archive.js";
import { HostChatChanges } from "./host-chat-changes.js";
import { HostChatTools } from "./host-chat-tools.js";
import { HostChats } from "./host-chats.js";
import { HostGit } from "./host-git.js";
import { HostGithub } from "./host-github.js";
import { HostHealth } from "./host-health.js";
import { HostHeartbeat } from "./host-heartbeat.js";
import { HostKnowledge } from "./host-knowledge.js";
import { HostLibrary } from "./host-library.js";
import { HostMailbox } from "./host-mailbox.js";
import { deliveredTextOf, keepingHelperTurns } from "./host-messages.js";
import { HostOnDemand } from "./host-on-demand.js";
import { HostPolling } from "./host-polling.js";
import type { HostBatch, ProjectOwner, ProjectState, Projects } from "./host-project-state.js";
import { HostProviders } from "./host-providers.js";
import { HostReviews, reviewNeedsWorker } from "./host-reviews.js";
import { HostRuns } from "./host-runs.js";
import { HostSearch } from "./host-search.js";
import { HostSnapshots } from "./host-snapshots.js";
import { MailUpgrade, mailUpgradePath } from "./mail/upgrade.js";
import { McpAuthentication } from "./mcp-authentication.js";
import type { McpConnectorRole } from "./mcp-configuration.js";
import { formatWorkerUpdate } from "./mcp-control.js";
import { McpManagement } from "./mcp-management.js";
import { McpOperations } from "./mcp-operations.js";
import { connectorEnvironment, createCodeMode, McpRuntime } from "./mcp-runtime.js";
import { MemoryService } from "./memory-service.js";
import { ModelDefaults } from "./model-defaults.js";
import { OpenWithService } from "./open-with.js";
import { ownerDirectory } from "./owner-migration.js";
import { HostPlugins, type PluginProjectIdentity } from "./plugins/index.js";
import { projectFolders } from "./project-folders.js";
import { ProjectHost, projectActionConfirmation } from "./project-host.js";
import { ProjectSessionStore } from "./project-session.js";
import type { ProjectDatabase } from "./projects.js";
import { effectivePrompts } from "./prompt-templates.js";
import { detectProvider, PROVIDERS } from "./provider-catalog.js";
import type { ProviderFallbackSource } from "./provider-fallback.js";
import {
  createProviderRuntime,
  ManagedProviderUpdates,
  providerAgents,
} from "./provider-runtime.js";
import { RelayFiles } from "./relay-files.js";
import { ReviewStore } from "./reviews.js";
import { ScopedPoller } from "./scoped-poller.js";
import { inspectSetupDatabase, prepareSetupDatabase } from "./setup-database.js";
import { showImageResources } from "./show-image-tool.js";
import { ApplicationTerminals } from "./terminals.js";

export interface DesktopDialogs extends Pick<OutcomeDialogs, "confirmOutcome"> {
  /** `title` names what is acted on, in place of the presentation's own title. */
  confirm(presentation: ConfirmationId, detail: string, title?: string): Promise<boolean>;
}

const message = diagnosticMessage;

/** Project warnings kept in memory and shown, newest last. */
export const MAX_PROJECT_WARNINGS = 100;

/** Owns one workspace and independent batches. All history mutations are serialized. */
export class ApplicationHost {
  readonly mcp: McpManagement;
  readonly terminals: ApplicationTerminals;
  readonly codebase: CodebaseIndexService;
  private readonly shownImages: ShownImageStore;
  private readonly connectors: McpRuntime;
  private readonly authentication: McpAuthentication | undefined;
  private readonly openRouterKeys: OpenRouterKeyStore | undefined;
  private readonly githubService: GithubService;
  /** Settings → MCP Servers human operations, validated and serialized with lifecycle actions. */
  readonly mcpOperations: McpOperations;
  codebaseSessionResources = (path: string) =>
    this.codebase.sessionResources(path, this.storage.mcpRuntime?.expose);
  /**
   * Adds `code60_show_image` to a session's connectors, so every kind of chat can show images. A
   * project chat (and Work Owner) runs in its own private folder, so it may also show files from
   * its project folder.
   */
  private withImageTool(
    connectors: SessionResourceFactory,
    project?: string,
  ): SessionResourceFactory {
    return (
      composeSessionResources(
        connectors,
        showImageResources(this.storage.mcpRuntime?.expose, project),
      ) ?? connectors
    );
  }
  /** Reads an image an agent showed, by the hash its chat event names. */
  readShownImage(sha256: string) {
    return this.shownImages.read(sha256);
  }
  private connectorResources(role: McpConnectorRole, root?: string) {
    const owner = this.projectHost.current;
    let projectPin: string | undefined;
    return this.withImageTool(
      this.connectors.factory(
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
      ),
      role === "project-chat" ? root : undefined,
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
  readonly providerUpdates: ManagedProviderUpdates;
  /** Read-only host facts and provider checks for the Health Check service. */
  readonly health: HostHealth;
  /** Host inspection and bounded self-healing for the Heartbeat service. */
  readonly heartbeat: HostHeartbeat;
  /** The Supervisor's link to Relay: its incident tools and its system lane. */
  readonly escalation = {
    attach: (tools: Parameters<ApplicationAgents["attachIncidents"]>[0]): void => {
      this.relay.attachIncidents(tools);
      this.chatTools.attachIncidents(tools);
    },
    ready: (): boolean => !this.closing && this.relay.incidentRelayReady(),
    busy: (): boolean => !this.closing && this.relay.incidentRelayBusy(),
    attachBriefs: (briefs: Parameters<ApplicationAgents["attachBriefs"]>[0]): void =>
      this.relay.attachBriefs(briefs),
    brief: async (...a: BriefArguments) => !this.closing && this.relay.briefRelay(...a),
  };
  /** First-party plugins, such as campaigns, and their saved data. */
  readonly plugins: HostPlugins;
  /** Repeated external reads and file contexts. */
  readonly polling: HostPolling;
  readonly openWith = new OpenWithService(); // Open and Open with for file tree items.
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
  /** Task acceptance, structured review capture and review feedback delivery. */
  readonly reviewing: HostReviews;
  /** The project folder's change journals, which every project chat merges into. */
  readonly changes: HostChatChanges;
  /** Commands and prompt template edits saved in the database. */
  readonly library: HostLibrary;
  /** Conversation mailboxes: lasting mail, delivered between turns. The gateway starts it. */
  readonly mailbox: HostMailbox;
  /** The GitHub page's connection, repository switcher and overview reads. */
  readonly githubPage: HostGithub;
  /** Provider setup, primary selection and the orchestration connection test. */
  readonly providers: HostProviders;
  /** Database-wide Search and its provider overview. */
  readonly search: HostSearch;
  /** Settings, Archive: every archived item, restored or deleted by its kind's source. */
  readonly archive: HostArchive;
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
      openReview: (session, runId) => reviewNeedsWorker(this.reviews, session, runId),
      heldUntil: ({ campaign }) => this.plugins.campaigns.heldUntil(campaign?.id),
      workerEnded: (session, runId) => this.chats.workerEnded(session, runId),
      directory: () => this.workspace?.dir,
      view: (id) => this.runs.liveView(id),
      closing: () => this.closing,
      changed: () => this.changed(),
      formatUpdates: (updates) => updates.map(formatWorkerUpdate).join("\n"),
      drainQueue: (session) => this.chats.messages.drain(session),
      mail: () => this.mailbox.chats,
      held: () => this.mailbox.held,
      sendMail: (session, label, batch) => this.chats.sendMail(session, label, batch),
      deliver: (session, text, origin, deliveredText, images) => {
        const run = session.chat?.runs()[0];
        if (!session.chat || !run) throw new Error("No orchestration session is available");
        return session.chat.reply(run.id, text, origin, deliveredText, images);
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
    // Project MCP configuration needs only a folder, so every known project is listed, loaded or not.
    this.mcp = new McpManagement(code60Paths(env).mcpConfiguration, code60Paths(env).config, () =>
      projectFolders(this.projectHost, this.knownProjects),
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

    this.shownImages = dependencies.images ?? shownImageStore(code60Paths(env).shownImages);
    const providerOptions = { fetch: storage.providerFetch, download: storage.providerDownload };
    this.providerUpdates = new ManagedProviderUpdates(this.env, providerOptions);
    const deps = {
      ...dependencies,
      images: this.shownImages,
      agents: providerAgents(
        dependencies.agents,
        this.env,
        this.openRouterKeys,
        this.providerUpdates,
      ),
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
    const memoryProviders = () => {
      if (!this.agentSetup.complete) return [];
      return this.providerOrder().flatMap((name) => {
        const command = this.config?.agents[name]?.command;
        return command ? [{ name, command }] : [];
      });
    };
    this.memory = new MemoryService(
      code60Paths(env).memory,
      modelRoot,
      deps,
      () => memoryProviders().find(({ name }) => name === this.orchestration.provider) ?? null,
      storage.memory === true,
      this.helpers,
      memoryProviders,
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
      (role, root, warning) => {
        let projectPin: string | undefined;
        return this.withImageTool(
          this.connectors.factory(async () => {
            const snapshot = await this.mcp.runtimeSnapshot(role, root, projectPin);
            projectPin ??= snapshot.project?.projectId;
            return snapshot;
          }, warning),
        );
      },
      this.codebase,
      (cwd) => this.codebase.workerResources(cwd, this.connectors),
      this.schedules,
      undefined,
      () => assignAgentHandle(this.projectHost, this.relay),
    );
    this.relay.attachProviderOrder(this.fallbackSource);
    this.relay.attachMcpGateway(storage.mcpGateway);
    this.mailbox = new HostMailbox(env, this.projectHost, this.relay, {}, () => {
      // Feedback follows its messages: taken into a turn, delivered or passed on.
      this.reviewing.mailChanged();
      this.changed();
    });
    const codexProvider = createCodexProvider(this.env);
    const providers = createProviderRuntime(this.env, providerOptions);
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
      await this.providerUpdates.waitForPending({ name: id, command }, signal);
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
          await this.providers.probe(id, command, this.env, signal);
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
      openWith: this.openWith,
    });
    this.relay.attachCampaigns({
      campaigns: () => this.plugins.campaigns,
      databaseEpoch: () => this.projectHost.databaseEpoch,
      home: () => this.chatTools.campaignHome,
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
        // Reconnecting a previously managed provider can be its first use since a pin change.
        await this.providerUpdates.ensure({ name: id, command }, signal);
        signal.throwIfAborted();
        await detectProviderForHealth(id, command, signal);
      },
      probe: (id, command, signal) => this.providers.probe(id, command, this.env, signal),
      save: async (record) => {
        if (!this.storage.preferences.setAgentSetup) throw new Error("Agent setup cannot be saved");
        await this.storage.preferences.setAgentSetup(record);
      },
      changed: () => this.changed(),
      canChangePrimary: () => !this.hasBusyWork,
      canDisconnectProvider: (provider) => !this.relay.busyWithProvider(provider),
    });
    this.snapshots = new HostSnapshots({
      projects: this.projectHost,
      relay: this.relay,
      relayFiles: this.relayFiles,
      details: this.details,
      poller: { snapshot: () => this.poller.snapshot() },
      agentSetup: this.agentSetup,
      modelDefaults: this.modelDefaults,
      mailbox: this.mailbox,
      codeModeOff: () => this.providers.codeMode.snapshot(),
      closing: () => this.closing,
      providerMutation: () => this.providers.providerMutation,
      orchestration: () => this.orchestration,
      hasBusyWork: () => this.hasBusyWork,
      busyProviders: () => this.relay.busyProviders(),
      active: () => this.active,
      liveView: (id) => this.runs.liveView(id),
      revision: () => this.revision,
      database: () => this.database,
      databaseError: () => this.databaseError,
      knownProjects: () => this.knownProjects,
      loadedOnDemand: (owner) => this.onDemand.has(owner),
      indexedChats: (path) => this.chatIndex.chats(path),
      plugins: () => this.plugins,
      campaignHomeRequests: () => this.chatTools.campaignHome.requests(),
      commands: () => this.commands,
      config: () => this.config,
      savedPrompts: () => this.savedPrompts,
      projectSessionWarnings: () => this.projectSessionWarnings,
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
    const upgrade = new MailUpgrade(mailUpgradePath(env));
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
      mail: () => this.mailbox.chats,
      upgrade,
      activePrompts: () => this.activePrompts(),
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
      syncOrchestrationChat: (primaryChanged) =>
        this.chats.syncOrchestrationChat(false, primaryChanged),
      beginProviderChange: (requiresIdle) => this.relay.beginProviderChange(requiresIdle),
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
      assistants: () => this.relay,
      env: this.env,
      projects: this.projectHost,
      git: this.git,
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
      assertCapacity: (...args) => this.chats.assertCapacity(...args),
      liveView: (id) => this.runs.liveView(id),
      liveBatch: (id) => this.runs.liveBatch(id),
      agentMessages: () => this.chats.agentMessages,
      campaigns: () => this.plugins.campaigns,
      expose: () => this.storage.mcpRuntime?.expose,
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
      message: async (name, args, caller) => {
        const messages = this.chats.agentMessages;
        if (name === "code60_reply") return messages.reply(caller, parseCommsToolArgs(name, args));
        if (name === "code60_send")
          return messages.send(caller, "", parseCommsToolArgs(name, args));
        if (caller.type !== "relay") throw new Error("Only Relay lists campaigns.");
        parseCommsToolArgs(name, args);
        return messages.listCampaigns();
      },
      call: async (name, args, { project, chat, owner: caller, signal }) => {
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
            this.chatTools.callProjectTool(name, args, chat, caller, signal),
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
      fallback: this.fallbackSource,
      diffReads: this.diffReads,
      terminals: this.terminals,
      poller: {
        poll: (key, reason) => this.poller.poll(key, reason),
        context: (active, visibility) => this.poller.context(active, visibility),
      },
      git: this.git,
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
      flushChanged: () => this.flushChanges(),
      assignHandle: () => assignAgentHandle(this.projectHost, this.relay),
    });
    this.chats = new HostChats({
      mailbox: this.mailbox,
      withProject: (projectId, operation) =>
        this.knownProjects.some((entry) => entry.id === projectId)
          ? this.onDemand.lease(projectId, operation)
          : operation(),
      deps: this.deps,
      dialogs: this.dialogs,
      helpers: this.helpers,
      mcpGateway: storage.mcpGateway,
      projects: this.projectHost,
      relay: this.relay,
      memory: this.memory,
      agentSetup: this.agentSetup,
      modelDefaults: this.modelDefaults,
      fallback: this.fallbackSource,
      diffReads: this.diffReads,
      reviewing: this.reviewing,
      knowledgeModel: this.knowledgeModel,
      chatTools: this.chatTools,
      campaigns: () => this.plugins.campaigns,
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
      // Shutdown waits for these, so an unaccepted image's rollback is saved before exit.
      settleImage: (operation) => this.exclusive(operation, true),
      changed: (projectId) => (projectId === undefined ? this.changed() : this.changed(projectId)),
      flushChanged: () => this.flushChanges(),
    });
    const folderExists = (path: string) =>
      stat(path).then(
        (info) => info.isDirectory(),
        () => false,
      );
    const workers = workerCleanup(this.deps, this.env);
    const known = () => this.knownProjects.map(({ id, path }) => ({ id, path }));
    const archiveChats = new ArchiveChats({
      database: () => this.database?.path,
      projects: this.projectHost,
      exclusive: (operation) => this.exclusive(operation),
      saveChat: (session) => this.chats.saveChat(session),
      disposeChat: (session) => this.chats.disposeChat(session),
      stopWorkers: (session) => this.chatTools.stopWorkers(session),
      endSchedules: (id) => this.schedules.endAll({ kind: "chat", id }),
      forgetMail: (address) => this.mailbox.forget(address),
      forgetMemory: (directory) => this.memory.forgetChat(directory),
      ...{ workers, folderExists },
      indexChanged: (path) => {
        if (this.database) void this.chatIndex.refresh(this.database.path, [path]);
      },
      changed: () => this.changed(),
    });
    this.relay.attachWorkerCleanup(
      assistantWorkerCleanup({ knownProjects: known, folderExists, workers }),
    );
    const assertDatabase = (epoch: number | undefined) => void this.assertDatabaseRequest(epoch);
    this.archive = new HostArchive(
      {
        ...{ knownProjects: known, campaigns: () => this.plugins.campaigns.records() },
        ...{ folderExists, assertDatabase },
        confirmDelete: (detail) => this.dialogs.confirm("delete-archived", detail),
      },
      archiveSources({
        connected: () => !!this.database,
        ...{ chats: archiveChats, assistants: this.relay, knownProjects: known },
        ...{ campaigns: () => this.plugins.campaigns, workers, folderExists, assertDatabase },
      }),
    );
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
      loadedOnDemand: (owner) => this.onDemand.has(owner),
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

  /** The text one prompt delivered, by the hash its envelope names. */
  deliveredText(sha256: string): Promise<string | null> {
    return deliveredTextOf(this.deps.fs, sha256);
  }

  /** Who the conversations are, for older records' owners (REQ-2.1). */
  ownerDirectory = () => ownerDirectory(this.relay.ownerConversations(), this.projectHost.all());

  /** True while any chat or worker has a turn in flight or waiting for approval (excludes idle workers). */
  get hasBusyWork(): boolean {
    return (
      this.relay.hasBusyWork ||
      this.projectHost
        .all()
        .some((owner) =>
          this.projectHost.run(
            owner,
            () =>
              [...owner.state.batches.entries()].some(
                ([orchestrator, batch]) =>
                  batch.active &&
                  orchestrator
                    .runs()
                    .some((run) => ["queued", "running", "waiting"].includes(run.status)),
              ) ||
              this.conversations.sessions.some((session) =>
                session.chat
                  ?.runs()
                  .some((run) => ["queued", "running", "waiting"].includes(run.status)),
              ),
          ),
        )
    );
  }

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
    this.timer = setTimeout(() => this.flushChanges(), 40);
  }

  /** Publishes any pending revision immediately so human actions do not lag behind their HTTP reply. */
  private flushChanges(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.closing || this.revision === this.publishedRevision) return;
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
  }

  private queueAction<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => {});
    return result;
  }
  /**
   * Serializes an operation with every other action. It keeps its caller's project scope and
   * adds none: outside a scope the operation may not read project state.
   */
  private exclusive<T>(operation: () => Promise<T>, duringShutdown = false): Promise<T> {
    const owner = this.projectHost.scope;
    return this.queueAction(() => {
      if (this.closing && !duringShutdown) throw new Error("The app is stopping");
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
      this.providers.upgradeManaged(this.providerUpdates, (warning) => {
        if (this.closing) return;
        this.warnings.push(warning);
        this.changed();
      });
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

  /**
   * The first ready provider in the person's saved order, which starts with the primary. Only
   * verified providers count: one whose command changed since it was verified cannot be launched.
   */
  defaultProvider(): string | null {
    return this.providerOrder()[0] ?? null;
  }

  /** The ready providers in the person's saved order, as every fallback walks them. */
  providerOrder(): string[] {
    const known = new Set(PROVIDERS.map(({ id }) => id));
    return this.agentSetup.enabled.filter((id) => known.has(id) && this.config?.agents[id]);
  }

  /** The saved provider order, as every fallback reads it at the moment a start fails. */
  readonly fallbackSource: ProviderFallbackSource = {
    enabled: () => this.agentSetup.enabled,
    config: () => this.config,
    selections: (provider, role) => this.modelDefaults.selections(provider, role),
  };

  /** How to start a connected provider in `cwd`. */
  resolveProvider(provider: string, cwd: string): import("../core/index.js").AgentSpec {
    this.requireEnabled(provider);
    const agent = this.config?.agents[provider];
    if (!agent) throw new Error(`Provider '${provider}' is unavailable.`);
    return { name: provider, command: agent.command, cwd };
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
      this.plugins.campaigns.endedWorkers("its run ended"); // Later writes would find a new epoch.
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

  /** Forgets a project once confirmed (false if declined); a loaded one stops and unloads. */
  removeProject(path: string, databaseEpoch?: number): Promise<boolean> {
    return this.lifecycleWrite(databaseEpoch, async () => {
      const database = this.requireDatabase();
      if (!this.projects.some((project) => project.path === path))
        throw new Error("This project is not in the database's history");
      const loaded = this.projectHost.find(path);
      if (loaded) return this.projectHost.run(loaded, () => this.actOnProject(loaded, "remove"));
      if (!(await this.dialogs.confirm(...projectActionConfirmation("remove", path)))) return false;
      await this.search.clearSearch();
      database.remove(path);
      this.refreshProjects(database);
      this.changed();
      return true;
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
          // Queued feedback waits in the chat's lasting mailbox, so it is kept on load.
          { keepWaiting: true },
        );
      } catch (cause) {
        this.warnings.push(`Reviews unavailable: ${message(cause)}`);
      }
      await this.chats.syncProjectChat(false, !restoring);
      // Queued feedback saved before this start goes to its mailbox.
      this.reviewing.scheduleFeedback();
    });
    this.chats.agentMessages.requeue();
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
    const { type } = parsed;
    const owner = this.projectHost.byId(parsed.projectId);
    return this.projectHost
      .run(owner, () => this.exclusive(async () => void (await this.actOnProject(owner, type))))
      .finally(() => this.authentication?.recheckOwners());
  }

  /** Once confirmed, stops a loaded project's work; "remove" also unloads and forgets it. */
  private async actOnProject(owner: ProjectOwner, type: "remove" | "stop-folder") {
    if (!this.workspace) throw new Error("This project is no longer open");
    const folder = this.workspace.dir;
    if (!(await this.dialogs.confirm(...projectActionConfirmation(type, folder)))) return false;
    const stopped = await Promise.allSettled([
      this.stopProject(),
      type === "stop-folder" ? this.relay.stopFolder(folder) : undefined,
    ]);
    if (stopped.some((result) => result.status === "rejected"))
      throw new Error("Some project work could not be stopped. The project was kept open.");
    if (type === "remove") await this.dropRuntime(owner, folder);
    if (type === "remove" && this.database) {
      await this.search.clearSearch();
      this.database.remove(folder);
      this.refreshProjects(this.database);
    }
    this.poller.invalidate(["history", "files", "worktrees"]);
    this.changed();
    return true;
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
    if (!Number.isSafeInteger(epoch) || epoch < 0 || epoch !== this.projectHost.databaseEpoch)
      throw new Error("The database instance changed. Reopen this view before trying again.");
    return epoch;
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

  /** Looks for new inbox files and pull request events that wake Work Owners (REQ-7.1). */
  async checkCampaigns(): Promise<void> {
    if (this.closing || !this.database) return;
    await this.plugins.campaigns.check(this.projectHost.databaseEpoch);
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
      this.shutdownOwners(force),
    ]);
    await this.runs.settleWritesAtQuit(this.mailbox.held);
    this.mailbox.close();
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

  private requireWorkspace(): Workspace {
    if (this.workspace === undefined) throw new Error("Choose a folder first");
    return this.workspace;
  }

  private async shutdownOwners(force: boolean): Promise<void> {
    this.closing = true;
    this.forceClosing ||= force;
    this.mailbox.shuttingDown();
    this.poller.stop();
    const owners = this.projectHost.all();
    const pendingImages = () =>
      owners.flatMap((owner) =>
        owner.state.conversations.sessions.flatMap((session) =>
          session.imageDelivery ? [session.imageDelivery.settled] : [],
        ),
      );
    const images = pendingImages();
    const preliminary = await Promise.allSettled([
      ...owners.map((owner) =>
        this.projectHost.run(owner, () => this.stopProject(this.forceClosing)),
      ),
      this.relay.shutdown(this.forceClosing),
      this.providerUpdates.shutdown(),
      this.agentSetup.cancel(),
      this.providers.cancelOrchestrationTest(),
      this.runs.cancelDiffReads(),
    ]);
    await this.queue;
    // A send already in the queue may have started a provider during the first stop.
    images.push(...pendingImages());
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
    // Providers are stopped, so every receipt has settled; wait for its rollback to be saved.
    const settled = await Promise.allSettled(images);
    if (settled.some((result) => result.status === "rejected"))
      throw new Error("Some project image deliveries could not be saved.");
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
    this.plugins.campaigns.endedWorkers("its run ended"); // Their own writes are refused now.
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
