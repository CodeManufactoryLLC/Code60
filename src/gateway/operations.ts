import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import type {
  AlertService,
  ApplicationHost,
  DebuggerService,
  DesktopAutomations,
  DesktopLogStore,
  HealthCheckService,
  HeartbeatService,
  MissionControlService,
} from "../application/index.js";
import { logProjectId } from "../application/index.js";
import {
  isAgentArchiveKind,
  loadedProjects,
  OPERATIONS,
  type OperationContext,
  type OperationHandlers,
  operationNames,
  type ProjectConfirmContext,
  type ServerOperationName,
} from "../bridge/index.js";
import { devTelemetry, telemetryPreview } from "../platform/index.js";
import type { UsageStore } from "../usage/index.js";
import { classifyRestrictedDirectory } from "./chooser.js";
import type { Interactions } from "./interactions.js";
import type { RunDeltaStreams } from "./run-deltas.js";

/** Handlers for every application operation; the gateway server adds its own operations. */
export type ApplicationOperationHandlers = Omit<OperationHandlers, ServerOperationName>;

/** One parsed-then-handled operation, keyed by name in the map `bindOperations` returns. */
export type BoundOperation = (value: unknown, context: OperationContext) => unknown;

/**
 * Pairs each handler with its table parser. Parsing runs when the operation runs, so a
 * rejected value fails the operation exactly where the handler's own parse used to.
 */
export function bindOperations(handlers: OperationHandlers): ReadonlyMap<string, BoundOperation> {
  const bound = new Map<string, BoundOperation>();
  for (const name of operationNames) {
    const { parse } = OPERATIONS[name];
    const handler = handlers[name] as (argument: unknown, context: OperationContext) => unknown;
    bound.set(name, (value, context) => {
      const telemetry = devTelemetry();
      if (!telemetry.enabled || name === "dev-telemetry-ingest")
        return handler(parse(value), context);
      // Contributor telemetry keeps the full request and result for the agent reading it.
      return telemetry.time(
        "gateway.operation",
        async (span) => {
          const result = await handler(parse(value), context);
          // Chat actions and image bytes stay out of contributor telemetry.
          if (name !== "orchestration-chat" && name !== "shown-image")
            span.set({ result: telemetryPreview(result) });
          return result;
        },
        {
          operation: name,
          remote: context.remote,
          value: name === "orchestration-chat" ? "[private chat action]" : telemetryPreview(value),
        },
      );
    });
  }
  return bound;
}

/** Fixed human application operations; agent MCP gateways never receive this surface. */
export function applicationOperations(
  controller: ApplicationHost,
  logs: DesktopLogStore,
  automations: DesktopAutomations,
  interactions: Interactions,
  emit: (event: string, value?: unknown) => void,
  healthCheck?: HealthCheckService,
  usage?: UsageStore,
  alerts?: AlertService,
  heartbeat?: HeartbeatService,
  missionControl?: MissionControlService,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
  runDeltas?: RunDeltaStreams,
  debuggerService?: DebuggerService,
): ApplicationOperationHandlers {
  const confirmProjectOpen = async (directory: string): Promise<boolean> => {
    const canonical = await realpath(directory).catch(() => directory);
    const restriction = await classifyRestrictedDirectory(canonical, env, "folder");
    if (restriction.level === "blocked") {
      throw new Error(restriction.reason ?? "This folder cannot be opened as a project.");
    }
    const [gitReadiness, hasMcpConfig] = await Promise.all([
      controller.inspectGitReadiness(canonical).catch(() => ({
        status: "unavailable" as const,
        message: "Git status could not be checked.",
      })),
      lstat(join(canonical, ".mcp.json")).then(
        () => true,
        () => false,
      ),
    ]);
    const autoApproveEnabled = controller.snapshot(true, true).orchestration.allowAll;
    const context: ProjectConfirmContext = {
      path: canonical,
      gitStatus: gitReadiness.status,
      ...(gitReadiness.message ? { gitMessage: gitReadiness.message } : {}),
      hasMcpConfig,
      autoApproveEnabled,
      ...(restriction.level === "warn" && restriction.reason
        ? { restricted: { level: "warn", reason: restriction.reason } }
        : {}),
    };
    const result = await interactions.confirmProject(canonical, context, "open-project");
    if (!result.accepted) return false;
    if (result.disableAutoApprove) await controller.providers.disableAutoApproval();
    return true;
  };
  return {
    "header-metrics": () => missionControl?.headerMetrics() ?? null,
    "worker-slots": () =>
      controller.snapshots.workerSlots(
        "person",
        heartbeat?.redactedStatus().lowDiskPausedByHeartbeat ?? false,
      ),
    "mission-control-snapshot": (query) => {
      if (!missionControl) throw new Error("Mission Control service is unavailable.");
      return missionControl.snapshot(query);
    },
    alerts: (request) => {
      if (!alerts) throw new Error("Alert service is unavailable.");
      return alerts.handle(request);
    },
    "usage-report": (query) => {
      if (!usage) throw new Error("Usage monitoring store is unavailable.");
      return usage.report(query);
    },
    "usage-turns": (query) => {
      if (!usage) throw new Error("Usage monitoring store is unavailable.");
      return usage.turns(query);
    },
    "usage-export": (request) => {
      if (!usage) throw new Error("Usage monitoring store is unavailable.");
      return usage.exportReport(request);
    },
    "usage-clear": async () => {
      if (!usage) throw new Error("Usage monitoring store is unavailable.");
      const confirmed = await interactions.confirm(
        "clear-usage",
        "Delete all recorded token-usage history? Conversation transcripts, databases, and Git worktrees are kept.",
      );
      if (!confirmed) return { cleared: false, deleted: 0 };
      const result = usage.clear();
      return { cleared: true, deleted: result.deleted };
    },
    "health-check": (request) => {
      if (!healthCheck) throw new Error("Health Check service is unavailable.");
      return healthCheck.handle(request);
    },
    heartbeat: (request) => {
      if (!heartbeat) throw new Error("Heartbeat service is unavailable.");
      return heartbeat.handle(request);
    },
    debugger: (request) => {
      if (!debuggerService) throw new Error("Could not reach the Debugger. Reload the page.");
      return debuggerService.handle(request);
    },
    "mailbox-read": (request) => controller.mailbox.read(request.address),

    "mcp-recovery": (request) => controller.mcpOperations.recovery(request),
    "mcp-runtime": (value) => controller.mcpOperations.runtime(value, interactions.page()),
    "mcp-authentication": (value) =>
      controller.mcpOperations.authenticate(value, interactions.page()),
    "mcp-read-text": (target) => controller.mcpOperations.readText(target),
    "mcp-save-text": (request) => controller.mcpOperations.saveText(request),
    "mcp-backups": (target) => controller.mcpOperations.backups(target),
    "mcp-preview-backup": (request) => controller.mcpOperations.previewBackup(request),
    "mcp-restore": (request) => controller.mcpOperations.restore(request),
    "mcp-preview-reset": (request) => controller.mcpOperations.previewReset(request),
    "mcp-reset": (request) => controller.mcpOperations.reset(request),
    "mcp-targets": () => controller.mcpOperations.targets(),
    "mcp-read": (target) => controller.mcpOperations.read(target),
    "mcp-save": (request) => controller.mcpOperations.save(request),
    "mcp-preview-move": (request) => controller.mcpOperations.previewMove(request),
    "mcp-move": (request) => controller.mcpOperations.move(request),

    automation: (value) => automations.request(value),

    "terminal-open": (request) => controller.openTerminal(request),
    "terminal-write": (request) => controller.terminals.write(request),
    "terminal-resize": (request) => controller.terminals.resize(request),
    "terminal-close": (request) => controller.terminals.close(request),
    "terminal-list": () => controller.terminals.list(),

    "model-default": (action) => controller.runs.modelDefault(action),
    "code-mode-off": (action) => controller.providers.setCodeModeOff(action),
    "openrouter-key": (action) => controller.openRouterKey(action),
    "github-connection": (action) => controller.githubPage.github(action),
    "github-overview": (request) => controller.githubPage.githubOverview(request),
    "github-repositories": () => controller.githubPage.githubRepositories(),
    "github-write": (request) => controller.githubPage.githubWrite(request),
    "github-projects": (request) => controller.githubPage.githubProjects(request),
    "custom-agent": (value) => controller.chats.customAgent(value),
    "archive-list": () => controller.archive.list(),
    // Chats and campaigns live in the database: a stale epoch changes nothing.
    "archive-restore": (request) => {
      if (!isAgentArchiveKind(request.kind))
        controller.assertDatabaseRequest(request.databaseEpoch);
      return controller.archive.restore(request);
    },
    "archive-delete": (request) => {
      if (!isAgentArchiveKind(request.kind))
        controller.assertDatabaseRequest(request.databaseEpoch);
      return controller.archive.delete(request);
    },

    "logs-query": ({ project, ...query }) => {
      if (query.scope !== "current") return logs.query(query);
      // A stored ID names any known project, loaded or not; an instance ID a loaded one.
      const snapshot = controller.snapshot();
      const directory =
        project === undefined
          ? undefined
          : (snapshot.knownProjects?.find((entry) => entry.id === project)?.path ??
            loadedProjects(snapshot)?.find((entry) => entry.id === project)?.path);
      if (project !== undefined && directory === undefined)
        throw new Error("This project instance is no longer open");
      return logs.query({
        ...query,
        projectId: directory ? logProjectId(directory) : "0000000000000000",
      });
    },
    "logs-detail": ({ id }) => logs.detail(id),
    "logs-clear": async () => {
      if (
        !(await interactions.confirm(
          "clear-logs",
          "Only diagnostic logs will be cleared. Transcripts, run records, databases and worktrees are kept.",
        ))
      )
        return false;
      await logs.clear();
      return true;
    },

    snapshot: () => controller.snapshot(),
    // Tagged reads are the bases that live run-list patches build on.
    "snapshot-summary": () => {
      const summary = controller.snapshot(true, true);
      return runDeltas ? runDeltas.readSummary(summary) : summary;
    },
    "detail-subscribe": async (request) => {
      await controller.loadDetailProject(request);
      controller.subscribeDetails(request, (frame) => emit("detail", frame));
    },
    "detail-read": (request) => {
      const frame = controller.readDetails(request);
      return runDeltas ? runDeltas.readDetail(frame) : frame;
    },
    "detail-unsubscribe": (identity) => {
      runDeltas?.release(identity.subscriptionId);
      controller.unsubscribeDetails(identity);
    },
    "relay-files": (value) => controller.setRelayFileContext(value),
    "knowledge-renderer": () => controller.knowledgeModel.knowledge.rendererIdentity(),
    "knowledge-report": (value) => controller.knowledgeModel.knowledge.report(value),

    database: async ({ request: mode, databaseEpoch }) => {
      const epoch = controller.assertDatabaseRequest(databaseEpoch);
      const path = await interactions.pick(mode === "create" ? "database-create" : "database-open");
      controller.assertDatabaseRequest(epoch);
      if (!path) return false;
      await controller.connect(path, mode === "create", epoch);
      return true;
    },
    folder: async ({ databaseEpoch }) => {
      const epoch = controller.assertDatabaseRequest(databaseEpoch);
      if (!controller.connected) throw new Error("Connect to a database first");
      const picked = await interactions.pickFolder();
      controller.assertDatabaseRequest(epoch);
      if (!picked) return null;
      if (picked.disableAutoApprove) await controller.providers.disableAutoApproval();
      const projectId = await controller.open(picked.path, epoch);
      interactions.rememberFolderParent(picked.path);
      return projectId;
    },
    project: async ({ request: path, databaseEpoch }) => {
      const projectId = await controller.openProject(path, databaseEpoch);
      interactions.rememberFolderParent(path);
      return projectId;
    },
    "project-action": (action) => controller.projectAction(action),
    "project-remove": ({ request: path, databaseEpoch }) =>
      controller.removeProject(path, databaseEpoch),
    "project-clear": ({ databaseEpoch }) => controller.clearProjects(databaseEpoch),
    files: (context) => controller.polling.setFileContext(context),
    "open-with-apps": async ({ paths, ...target }) =>
      controller.openWith.apps(await controller.polling.fileRoot(target), paths),
    "open-with": async ({ paths, choice, confirmed, ...target }) =>
      controller.openWith.open(
        await controller.polling.fileRoot(target),
        paths,
        choice,
        confirmed === true,
      ),
    "html-preview": async ({ path, ...target }) =>
      controller.openWith.preview(await controller.polling.fileRoot(target), path),
    poll: ({ keys, ...identity }) => controller.polling.poll(keys, identity),
    "poll-settings": (settings) => controller.polling.setPollSettings(settings),
    "poll-paused": (paused) => controller.polling.setPollingPaused(paused),
    visibility: (visibility) => controller.polling.setVisibility(visibility),

    "orchestration-chat": (action) => controller.chats.orchestrationChatAction(action),
    "provider-action": (action) => controller.providers.providerAction(action),
    "setup-begin": (request) => controller.providers.beginAgentSetup(request),
    "setup-attempt": (request) => controller.providers.attemptAgentSetup(request),
    "setup-provider-install": (request) =>
      controller.providers.startProviderSetup(request, interactions.currentOwner(), true),
    "setup-provider-login": (request) =>
      controller.providers.startProviderSetup(request, interactions.currentOwner(), false),
    "setup-provider-read": (identity) =>
      controller.providers.readProviderSetup(identity, interactions.currentOwner()),
    "setup-provider-submit": (submission) =>
      controller.providers.submitProviderSetup(submission, interactions.currentOwner()),
    "setup-provider-cancel": (identity) =>
      controller.providers.cancelProviderSetup(identity, interactions.currentOwner()),
    "setup-codex-install": (session) =>
      controller.providers.startCodexSetup(session, interactions.currentOwner(), true),
    "setup-codex-login": (session) =>
      controller.providers.startCodexSetup(session, interactions.currentOwner(), false),
    "setup-codex-read": (identity) =>
      controller.providers.readCodexSetup(identity, interactions.currentOwner()),
    "setup-codex-cancel": (identity) =>
      controller.providers.cancelCodexSetup(identity, interactions.currentOwner()),
    "setup-cancel": (session) => controller.providers.cancelAgentSetup(session),
    "setup-finish": (session) => controller.providers.finishAgentSetup(session),
    "setup-abandon": (session) => controller.providers.abandonAgentSetup(session),
    "orchestration-auto-approval": (enabled) =>
      controller.providers.setOrchestrationAutoApproval(enabled),
    "github-auto-approval": (enabled) => controller.providers.setGithubAutoApproval(enabled),
    "global-rules-read": async () => ({ rules: controller.providers.globalRules.text() }),
    "global-rules-save": (rules) => controller.providers.globalRules.save(rules),
    "keybindings-read": async () => controller.providers.keybindings.current(),
    "keybindings-save": (keymap) => controller.providers.keybindings.save(keymap),
    "orchestration-provider": (provider) => controller.providers.setOrchestrationProvider(provider),
    "orchestration-test": () => controller.providers.testOrchestrationProvider(),
    "orchestration-test-cancel": () => controller.providers.cancelOrchestrationTest(),

    "memory-snapshot": () => controller.memory.snapshot(),
    "memory-browse": (request) => controller.memory.browse(request),
    "memory-detail": ({ id }) => controller.memory.detail(id),
    "memory-action": (action) =>
      controller.memory.action(action, (title, detail) => interactions.confirm(title, detail)),
    "codebase-index-overview": () => controller.codebase.overview(),
    "codebase-index-reindex": ({ repoKey }) => controller.codebase.reindexByKey(repoKey),
    "codebase-index-add": async () => {
      const path = await interactions.pick("repository");
      if (!path) return { added: false };
      const { repoKey } = await controller.codebase.indexDirectory(path);
      return { added: true, repoKey };
    },
    "codebase-index-remove": async ({ repoKey }) => {
      const confirmed = await interactions.confirm(
        "remove-codebase-index",
        "Remove this repository's derived vector index? Source files and Git history are kept.",
      );
      if (!confirmed) return { removed: false };
      const removed = await controller.codebase.removeByKey(repoKey);
      return { removed };
    },
    "codebase-index-search": ({ repoKey, ...searchArgs }) =>
      controller.codebase.searchByKey(repoKey, searchArgs),

    "project-search": (value) => controller.search.searchProjects(value),
    "project-search-page": (value) => controller.search.searchProjectsPage(value),
    "project-search-cancel": (value) => controller.search.cancelProjectSearch(value),
    "project-search-open": async (value) => {
      const opened = await controller.search.openSearchSource(value, (path) =>
        confirmProjectOpen(path),
      );
      if (opened?.source.project.path) {
        interactions.rememberFolderParent(opened.source.project.path);
      }
      return opened;
    },
    "search-summary": (request) => controller.search.summarizeSearch(request),
    "search-summary-cancel": (requestId) => controller.search.cancelSearchSummary(requestId),
    "delivered-text": (sha256) => controller.deliveredText(sha256),
    "shown-image": async (sha256) => (await controller.readShownImage(sha256)) ?? null,
    "campaign-home-claim": (claim) => controller.chatTools.campaignHome.claim(claim),

    start: (request) => controller.startRuns(request),
    "prompt-save": ({ request, databaseEpoch }) =>
      controller.library.savePromptTemplate(request, databaseEpoch),
    "prompt-reset": ({ request: id, databaseEpoch }) =>
      controller.library.resetPromptTemplate(id, databaseEpoch),
    "command-save": ({ request, databaseEpoch }) =>
      controller.library.saveCommand(request, databaseEpoch),
    "command-delete": ({ request, databaseEpoch }) =>
      controller.library.deleteCommand(request, databaseEpoch),
    "plugin-call": (request) => controller.plugins.call(request),
    action: (action) => controller.runs.action(action),
    "stop-all": async () => {
      if (
        await interactions.confirm(
          "stop-runs",
          "Active interactive work will be cancelled. Scheduled jobs and worktrees are kept.",
        )
      )
        await controller.stopAll();
    },

    "git-check": (project) => controller.git.checkGit(project),
    "git-begin": (project) => controller.git.beginGitSetup(project),
    "git-file": (request) => controller.git.previewGitSetupFile(request),
    "git-initialize": (identity) => controller.git.initializeGit(identity),
    "git-commit": (commit) => controller.git.commitGitSetup(commit),
    "git-cancel": (project) => controller.git.cancelGitSetup(project),
    "diff-read": (request) => controller.runs.readDiff(request),
    "diff-cancel": (identity) => controller.runs.cancelDiff(identity),
    "relay-message": (value) => controller.readRelayMessage(value),
    "relay-history": (value) => controller.readRelayHistory(value),
    "relay-review": (value) => controller.relayReview(value),
    "task-action": (action) => controller.reviewing.taskAction(action),
    "review-action": (action) => controller.reviewing.reviewAction(action),
    "review-read": (request) => controller.reviewing.readReview(request),
    "review-capture": (request) => controller.reviewing.captureReview(request),
    "review-file": (request) => controller.reviewing.readReviewFile(request),

    "web-link": ({ url }) => interactions.confirm("open-link", url),
  };
}
