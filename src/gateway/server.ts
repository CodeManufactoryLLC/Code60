import { createHash, randomBytes } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { connectMcpUpstream } from "../agents/index.js";
import {
  ALERT_PREFIXES,
  AlertService,
  ApplicationHost,
  collectApprovalAlerts,
  collectDecisionAlerts,
  collectFinishedAlerts,
  collectHealthAlerts,
  collectRemovedJobsAlert,
  collectRunIncidents,
  collectSchedulerExecutionAlerts,
  collectSchedulerIncidents,
  collectSchedulerLiveAlerts,
  collectSignInAlerts,
  collectWorkspaceAlerts,
  DebuggerService,
  DesktopAutomations,
  DesktopLogStore,
  dropRetiredGithubToken,
  filePreferences,
  HealthCheckService,
  HeartbeatService,
  INCIDENT_ORIGINS,
  type McpRuntimePorts,
  MissionControlService,
  NO_FINISHED_TURNS,
  openProjectDatabase,
  openRouterKeyStore,
  prepareCodexEnvironment,
  providerAgents,
  providerDisplayName,
  runOwnerResolver,
  type SchedulerExecutionEntry,
  type SchedulerExecutionNotice,
  schedulerExecutionAlertKey,
  takeEnvironmentKey,
} from "../application/index.js";
import { startSchedulerRuntime } from "../automation/index.js";
import {
  attentionSummary,
  BACKEND_PROTOCOL_VERSION,
  buildMismatchMessage,
  chooserRequestSchema,
  connectionRequestSchema,
  type DetailFrame,
  desktopDecisionSchema,
  FINISHED_ALERT_PREFIX,
  GATEWAY_LIMITS,
  type GatewayFrame,
  interactionAnswerSchema,
  internetAccessSchema,
  internetPairingSchema,
  isOperationName,
  lanDeviceForgetSchema,
  lanDeviceForgottenMessage,
  lanDeviceRequestSchema,
  loadedProjects,
  type MissionControlEventSink,
  OPERATIONS,
  type OperationHandlers,
  type OperationReceiptAnswer,
  operationReceiptRequestSchema,
  operationRequestSchema,
  pairingPolicySchema,
  pairingRequestSchema,
  parseHeartbeatRequest,
  parseUsageReportQuery,
  parseUsageTurnsQuery,
  type RootsManagementRequest,
  rootsManagementRequestSchema,
  type ServerOperationName,
  webServerEnabledSchema,
} from "../bridge/index.js";
import {
  attachRunOwnerResolver,
  CODE60_VERSION,
  type CoreDeps,
  createHelperLedger,
  defaultDeps,
  recordHelperTurns,
  stateHome,
} from "../core/index.js";
import {
  type CredentialStorePort,
  code60Paths,
  currentProcessLockOwner,
  devTelemetry,
  environmentValue,
  fileCode,
  hostPlatform,
  isLockOwnerDead,
  isPrivateIPv4,
  lockPrivateState,
  nativeCredentialStore,
  privateDirectory,
  pruneDeadLiveSockets,
  readBackendConnection,
  readDiskUsedPercent,
  registerPrivateListener,
  requestBackendManagement,
  setEnvironmentPath,
  startDevTelemetry,
  userHome,
  verifyPrivatePath,
  writePrivateJson,
} from "../platform/index.js";
import { UsageStore } from "../usage/index.js";
import { Admissions } from "./admissions.js";
import { campaignChecks } from "./campaign-checks.js";
import { campaignDelivery } from "./campaign-delivery.js";
import { changeReviewer as createChangeReviewer } from "./change-review.js";
import { htmlPreviewId, serveHtmlPreview } from "./html-preview.js";
import { Interactions } from "./interactions.js";
import { InternetAccess, quickTunnel, type Tunnel, tunnelInstalled } from "./internet-access.js";
import { LanDevices } from "./lan-devices.js";
import { createLanPublisher } from "./lan-publisher.js";
import { readLastPort, saveLastPort } from "./last-port.js";
import { GatewayLifecycle } from "./lifecycle.js";
import { createMcpBroker } from "./mcp-broker.js";
import { createMcpGateway } from "./mcp-gateway.js";
import { openOAuthCallback } from "./oauth-callback.js";
import { OperationReceipts } from "./operation-receipts.js";
import { applicationOperations, bindOperations } from "./operations.js";
import { ContainerPreview, type PreviewListener } from "./preview.js";
import { publicErrorMessage } from "./public-error.js";
import { computeNextRoots, inspectWorkspaceRoots } from "./roots.js";
import { RunDeltaStreams } from "./run-deltas.js";
import { schedulerHealthStatus } from "./scheduler-health.js";
import {
  deviceCookie,
  readDeviceCookie,
  SERVER_ACCESS_VERSION,
  ServerAccess,
  ServerOperator,
  type signedCommand,
} from "./server-access.js";
import { Sessions, sameSecret } from "./sessions.js";
import { readGatewaySettings, writeGatewaySettings } from "./settings.js";
import { type LanPublisher, WebServerBeta } from "./web-server.js";

export const gatewayRoot = (env: Readonly<NodeJS.ProcessEnv>) => code60Paths(env).gateway;
export interface ContainerGatewayOptions {
  port: number;
  bindHost: "0.0.0.0" | "127.0.0.1";
  origin: string;
}
export interface GatewayOptions {
  maintenance?: () => string | undefined;
  env?: NodeJS.ProcessEnv;
  deps?: CoreDeps;
  roots?: readonly string[];
  assets?: string;
  modelRoot?: string;
  developmentAssets?: string;
  developmentPort?: number;
  container?: ContainerGatewayOptions;
  /** Test seam: replaces the container listening-port scan used by preview. */
  previewPorts?: () => Promise<readonly PreviewListener[]>;
  internetTunnel?: Tunnel;
  lanPublisher?: LanPublisher;
  lanAddress?: () => Promise<string | null>;
  lanIntervalMs?: number;
  providerFetch?: typeof fetch;
  /** Network boundary of the GitHub integration; tests replace the guarded fetch. */
  githubFetch?: typeof fetch;
  /** Test seam: the OS credential store, so a test never reads or writes the real keychain. */
  credentials?: CredentialStorePort;
  providerDownload?: typeof import("../application/index.js").ProviderDownload;
  /** Trusted host composition only; browser/CLI requests cannot select a PATH. */
  refreshPath?: (signal: AbortSignal) => Promise<void>;
}
function parseStrictOrigin(value: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("Container origin must be a valid http:// or https:// origin.");
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash ||
    parsed.origin !== value
  )
    throw new Error(
      "Container origin must be a normalized http:// or https:// origin without path, query or credentials.",
    );
  return parsed;
}
function isLoopbackHostname(hostname: string): boolean {
  return (
    hostname === "127.0.0.1" ||
    hostname === "localhost" ||
    hostname === "[::1]" ||
    hostname === "::1"
  );
}
function isLoopbackAddress(address: string | undefined): boolean {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}
const json = (value: unknown) => JSON.stringify(value ?? null);
async function body(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > GATEWAY_LIMITS.requestBytes) throw new Error("Request is too large.");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new Error("Invalid JSON request.");
  }
}
const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

/** One application owner and scheduler; clients never construct runtimes or open stores. */
/** The single error a page receives when its connection is no longer valid. */
const connectionChangedError = () =>
  new Error("This browser connection changed. Reconnect before continuing.");

export async function startGateway(options: GatewayOptions = {}) {
  if (
    options.developmentPort !== undefined &&
    (!options.developmentAssets ||
      !Number.isInteger(options.developmentPort) ||
      options.developmentPort < 1 ||
      options.developmentPort > 65535)
  )
    throw new Error("A development port between 1 and 65535 requires development assets.");
  let containerOrigin: URL | undefined;
  let containerRequiresPairing = false;
  if (options.container) {
    if (options.developmentPort !== undefined || options.developmentAssets)
      throw new Error(
        "Container gateway mode cannot be combined with development assets or ports.",
      );
    if (
      !Number.isInteger(options.container.port) ||
      options.container.port < 1 ||
      options.container.port > 65535
    )
      throw new Error("Container port must be an integer between 1 and 65535.");
    if (options.container.bindHost !== "0.0.0.0" && options.container.bindHost !== "127.0.0.1")
      throw new Error("Container bindHost must be 0.0.0.0 or 127.0.0.1.");
    containerOrigin = parseStrictOrigin(options.container.origin);
    containerRequiresPairing = !isLoopbackHostname(containerOrigin.hostname);
  }
  const preview = options.container
    ? new ContainerPreview({
        appOrigin: options.container.origin,
        gatewayPort: options.container.port,
        ...(options.previewPorts ? { listeningPorts: options.previewPorts } : {}),
      })
    : undefined;
  const sourceEnvironment = options.env ?? process.env;
  const operator =
    containerRequiresPairing && sourceEnvironment.CODE60_SERVER === "1"
      ? new ServerOperator(sourceEnvironment.CODE60_OPERATOR_PUBLIC_KEY)
      : undefined;
  // Before anything can inherit it: an operator-supplied OpenRouter key leaves the environment
  // here and is handed only to the built-in Code60 Agent.
  const openRouterEnvironmentKey = takeEnvironmentKey(sourceEnvironment);
  // A GitHub token an old container still sets is unused; it leaves too, so nothing inherits it.
  dropRetiredGithubToken(sourceEnvironment);
  const env = await prepareCodexEnvironment(sourceEnvironment);
  // `env` is a copy of the host environment. After the host refreshes its PATH, rebuild this copy's
  // PATH from it too, so provider detection and agent launches search the same directories.
  const hostRefreshPath = options.refreshPath;
  const refreshPath = hostRefreshPath
    ? async (signal: AbortSignal) => {
        await hostRefreshPath(signal);
        const refreshed = environmentValue(
          await prepareCodexEnvironment(sourceEnvironment),
          "PATH",
        );
        if (refreshed !== undefined) setEnvironmentPath(env, refreshed);
      }
    : undefined;
  const lanPublisher =
    options.lanPublisher ??
    (env.CODE60_DEV_LAN_SOCKET ? createLanPublisher(env.CODE60_DEV_LAN_SOCKET) : undefined);
  const assetsRoot = options.assets ?? fileURLToPath(new URL("../renderer/", import.meta.url));
  const assets = new Map<string, string>();
  {
    const entries = await readdir(assetsRoot, { recursive: true, withFileTypes: true }).catch(
      (error) => {
        if (options.developmentAssets && (error as NodeJS.ErrnoException).code === "ENOENT")
          return [];
        throw error;
      },
    );
    for (const item of entries) {
      if (!item.isFile() || item.name.endsWith(".map")) continue;
      const path = join(item.parentPath, item.name);
      // The URL path of the asset, whatever separator the operating system's paths use.
      assets.set(`/${relative(assetsRoot, path).split(sep).join("/")}`, path);
    }
  }

  const root = gatewayRoot(env);
  await privateDirectory(root);
  const token = randomBytes(32).toString("hex");
  const sessions = new Sessions();
  const streams = new Map<string, ServerResponse>();
  const owners = new Map<string, string>();
  const clients = new Map<string, string>();
  const receipts = new OperationReceipts({ receipts: 256, perSession: GATEWAY_LIMITS.requests });
  let sequence = 0;
  let origin = "";
  let managementOrigin = "";
  let webServer: WebServerBeta | undefined;
  let internet: InternetAccess | undefined;
  const internetAttempts: number[] = [];
  let lanGeneration = 0;
  const pairAttempts: number[] = [];
  let settingWrites: Promise<unknown> = Promise.resolve();
  const lifecycle = new GatewayLifecycle();
  let stopped: Promise<void> | undefined;
  let shutdownRequested = false;
  let pairingChange: Promise<void> | undefined;
  let attachedController: string | undefined;
  let connectionWritten = false;
  /**
   * Ends a page's authority once its stream has stayed closed for the reconnect grace window.
   * Every path that drops a stream must call this, or the page's owners, clients, confirmations,
   * receipts and detail subscriptions stay behind (#685).
   */
  const scheduleDetach = (session: string) => {
    const timer = setTimeout(() => {
      if (!stopped && !streams.has(session))
        void detach(session).catch(devTelemetry().swallowed("gateway.detach"));
    }, 1500);
    timer.unref();
  };
  const closeStream = (session: string, mode: "end" | "destroy", expected?: ServerResponse) => {
    const response = streams.get(session);
    if (!response || (expected && response !== expected)) return;
    streams.delete(session);
    scheduleDetach(session);
    if (mode === "destroy") {
      if (!response.destroyed) response.destroy();
    } else if (!response.writableEnded && !response.destroyed) {
      response.end();
    }
  };
  const send = (session: string, event: string, value?: unknown) => {
    const response = streams.get(session);
    if (!response) return;
    if (response.writableEnded || response.destroyed) {
      streams.delete(session);
      scheduleDetach(session);
      return;
    }
    const frame: GatewayFrame = { sequence: sequence + 1, event, value };
    const text = `data: ${json(frame)}\n\n`;
    const oversized = Buffer.byteLength(text) > GATEWAY_LIMITS.streamBytes;
    // Each live detail is followed by a summary with its subscription revision.
    // Let that hint trigger the browser's bounded detail-read instead of losing
    // the verified socket. A closed subscription has no hint and must be sent.
    if (
      event === "detail" &&
      desktopStreams.has(response) &&
      (value as DetailFrame).closed === false &&
      (oversized || response.writableNeedDrain)
    )
      return;
    if (oversized || response.writableLength > GATEWAY_LIMITS.streamBytes) {
      closeStream(session, "destroy", response);
      return;
    }
    sequence = frame.sequence;
    response.write(text);
  };
  // Half the frame limit leaves room for the rest of a live frame.
  const runDeltas = new RunDeltaStreams(GATEWAY_LIMITS.streamBytes / 2);
  /** Streams whose page asked for run-list patches; any other client keeps complete frames. */
  const patchedStreams = new WeakSet<ServerResponse>();
  const desktopStreams = new WeakSet<ServerResponse>();
  const emit = (event: string, value?: unknown) => {
    const controlling = sessions.controlling;
    if (!controlling) return;
    const response = streams.get(controlling);
    send(
      controlling,
      event,
      response && patchedStreams.has(response) ? runDeltas.live(event, value) : value,
    );
  };
  const logs = new DesktopLogStore(code60Paths(env).logs);
  const alerts = new AlertService(code60Paths(env).alerts);
  await alerts.load();
  const usage = new UsageStore(code60Paths(env).usage);
  let recordTelemetryEvent: MissionControlEventSink | undefined;
  const telemetrySink: MissionControlEventSink = (kind, meta) => recordTelemetryEvent?.(kind, meta);
  let settings = await readGatewaySettings(root);
  let requirePairing = containerRequiresPairing || (settings?.requirePairing ?? false);
  const rootsManagedByEnv = options.roots !== undefined;
  let activeRoots = [...(options.roots ?? settings?.roots ?? [userHome(env)])];
  if (
    !Array.isArray(activeRoots) ||
    !activeRoots.length ||
    activeRoots.length > 32 ||
    activeRoots.some((p) => typeof p !== "string" || !isAbsolute(p) || p.includes("\0"))
  ) {
    throw new Error("Workspace root configuration is invalid.");
  }
  // A backend that cannot take ownership leaves nothing open: the stores above already hold
  // files, and an open file cannot be removed on Windows.
  const release = await lockPrivateState(root).catch(async (error) => {
    usage.close();
    await Promise.allSettled([logs.close(), alerts.close()]);
    throw error;
  });
  // Contributor dev telemetry: a no-op unless CODE60_DEV_TELEMETRY=1.
  const telemetry = startDevTelemetry({
    env,
    directory: code60Paths(env).devTelemetry,
    proc: "gateway",
    probes: true,
    notice: true,
  });
  // Remembered LAN devices: read once the writer lock is held, since loading may
  // forget devices unused for thirty days.
  const lanDevices = new LanDevices(root);
  await lanDevices.load().catch(devTelemetry().swallowed("gateway.lan_devices_load"));
  let readOpenProjectPaths: () => readonly string[] = () => [];
  let readAutoApproveEnabled: () => boolean = () => true;
  const interactions = new Interactions(
    activeRoots,
    (owner, value) => send(owner.split(":")[0] ?? "", "interaction", value),
    (owner, id) => send(owner.split(":")[0] ?? "", "interaction-ended", id),
    {
      env,
      openProjectPaths: () => readOpenProjectPaths(),
      autoApproveEnabled: () => readAutoApproveEnabled(),
    },
  );
  let connectorBroker: ReturnType<typeof createMcpBroker> | undefined;
  const closeConnectors = async () => {
    await connectorBroker?.then(
      (broker) => broker.close(),
      () => {},
    );
  };
  const expose: McpRuntimePorts["expose"] = async (input) => {
    if (lifecycle.closing) throw new Error("MCP broker is stopping");
    connectorBroker ??= createMcpBroker();
    return (await connectorBroker).expose(input);
  };
  const credentials = options.credentials ?? nativeCredentialStore(env);
  const openRouterKeys = openRouterKeyStore(credentials, openRouterEnvironmentKey);
  const coldHold = options.maintenance?.();
  const hold = () => coldHold ?? options.maintenance?.();
  const admissions = new Admissions(hold);
  const guarded = (deps: CoreDeps) =>
    options.maintenance ? { ...deps, agents: admissions.guard(deps.agents) } : deps;
  const application = new ApplicationHost(
    guarded(
      options.deps ??
        defaultDeps(
          (input) => {
            logs.sink(input);
            devTelemetry().record({
              kind: input.outcome === "failed" ? "error" : "event",
              name: `log.${input.event}`,
              attrs: { ...input },
            });
          },
          usage.sink,
          telemetrySink,
        ),
    ),
    env,
    interactions,
    {
      mcpGateway: createMcpGateway,
      mcpAuthentication: { credentials, callback: openOAuthCallback },
      providerCredentials: credentials,
      openRouterEnvironmentKey,
      ...(options.githubFetch ? { githubFetch: options.githubFetch } : {}),
      // A container's home is persistent private user state, so a GitHub sign-in may
      // be kept there with consent when no keychain is usable.
      githubContainerStorage: Boolean(options.container) || env.CODE60_DEV_CONTAINER === "1",
      mcpRuntime: {
        connect: connectMcpUpstream,
        expose,
      },

      ...(options.providerDownload ? { providerDownload: options.providerDownload } : {}),
      ...(options.providerFetch ? { providerFetch: options.providerFetch } : {}),
      ...(refreshPath ? { refreshPath } : {}),
      memory: true,
      openDatabase: openProjectDatabase,
      preferences: filePreferences(code60Paths(env).desktopPreferences),
      ragModelRoot: options.modelRoot ?? fileURLToPath(new URL("../../models/", import.meta.url)),
    },
  );
  application.mailbox.attachAlerts({
    publish: (input) => void alerts.publish(input).catch(() => {}),
    // Mailbox alert keys end in a fixed-length id, so the key is a prefix of itself alone.
    clear: (key) => void alerts.syncSource(key, []).catch(() => {}),
  });
  // Relay, the Custom Assistants and the workers get their mail at their own free turns.
  application.mailbox.attachReceivers(application.runs);
  readOpenProjectPaths = () => {
    return loadedProjects(application.snapshot(true, true)).map((entry) => entry.path);
  };
  readAutoApproveEnabled = () => application.snapshot(true, true).orchestration.allowAll;
  // Scheduled Jobs read the rules the application host keeps (Settings → Rules).
  const globalRules = () => application.providers.globalRules.text();
  const reviewDeps = options.deps ?? defaultDeps(undefined, usage.sink, telemetrySink);
  const reviewAgents = providerAgents(
    guarded(reviewDeps).agents,
    env,
    openRouterKeys,
    application.providerUpdates,
  );
  // The change reviewer's turns are kept with the other helpers'.
  recordHelperTurns(reviewAgents, createHelperLedger(reviewDeps.fs, code60Paths(env).helperTurns));
  // Worker runs saved before owners existed get theirs from who the conversations are.
  attachRunOwnerResolver(runOwnerResolver(() => application.ownerDirectory()));
  const changeReviewer = createChangeReviewer(
    reviewAgents,
    (provider, cwd) => application.resolveProvider(provider, cwd),
    () => application.providerOrder(),
    expose,
    providerDisplayName,
  );
  application.plugins.campaigns.attachDelivery(
    campaignDelivery({
      github: application.githubPage,
      git: reviewDeps.git,
      review: changeReviewer.review,
      usage,
    }),
  );
  const campaigns = campaignChecks(application, globalThis, () => !hold());
  // Scheduler dependencies intentionally have no application diagnostic sink.
  let scheduler: Awaited<ReturnType<typeof startSchedulerRuntime>> | undefined;
  let schedulerError: string | null = null;
  try {
    const schedulerDeps = options.deps ?? defaultDeps(undefined, usage.sink, telemetrySink);
    if (!coldHold) {
      scheduler = await startSchedulerRuntime(
        env,
        {
          ...schedulerDeps,
          agents: providerAgents(
            guarded(schedulerDeps).agents,
            env,
            openRouterKeys,
            application.providerUpdates,
          ),
          globalRules,
        },
        {
          codeTools: (repository) => application.codebaseSessionResources(repository),
          onRepositoryActive: (repository) => application.codebase.trackRepository(repository),
          // Conversation schedules reach Relay, assistants and project chats through the hub.
          signals: application.schedules,
          admit: () => !hold(),
        },
      );
      const running = scheduler;
      application.schedules.attach({ request: (request) => running.scheduler.request(request) });
    }
  } catch {
    schedulerError = "Scheduled jobs are unavailable. Check scheduler storage and ownership.";
    application.schedules.fail(
      "Schedules are unavailable. Check the Scheduling Service in Settings → Services.",
    );
  }
  const automationRequest = async (
    value: Parameters<NonNullable<typeof scheduler>["request"]>[0],
  ) => {
    if (!scheduler) throw new Error(schedulerError ?? "Scheduled jobs are unavailable.");
    return scheduler.request(value);
  };
  const automations = new DesktopAutomations(
    env,
    { confirm: (title, detail) => interactions.confirm(title, detail) },
    () => emit("automation-changed"),
    {
      request: automationRequest,
      subscribe: (listener) => scheduler?.subscribe(listener) ?? (() => {}),
      control: async () => ({
        nativeState: "running" as const,
        service: scheduler?.scheduler.status() ?? null,
      }),
    },
  );
  const startedAt = new Date().toISOString();
  const healthCheck = new HealthCheckService({
    env,
    gateway: () => ({
      appVersion: CODE60_VERSION,
      pid: process.pid,
      origin: origin || null,
      webServerEnabled: webServer?.status().enabled ?? settings?.webServerEnabled ?? false,
      requirePairing,
      startedAt,
      installMode: options.developmentAssets ? "source" : "managed",
    }),
    appSnapshot: () => application.snapshot(false, true),
    workload: () => application.snapshots.workload(),
    schedulerStatus: (signal) => schedulerHealthStatus(scheduler, schedulerError, signal),
    providers: () => application.health.providers(),
    refreshPath: (signal) => application.health.refreshPath(signal),
    detectProvider: (id, signal) => application.health.detectProvider(id, signal),
    probeProvider: (id, signal) => application.health.probeProvider(id, signal),
    projectGitStatuses: () => application.health.projectGitStatuses(),
    projectFolderProblems: () => application.health.projectFolderProblems(),
    memorySnapshot: (signal) => application.memory.snapshot(signal),
    embeddingModelRoot: () => application.health.ragModelRoot(),
    mcpSummary: (signal) => application.mcpOperations.healthSummary(signal),
    logStatus: () => logs.status(),
  });
  const heartbeatDeps = options.deps ?? defaultDeps(logs.sink, usage.sink, telemetrySink);
  const heartbeat = new HeartbeatService({
    admit: () => !hold(),
    env,
    deps: heartbeatDeps,
    log: logs.sink,
    runPassiveHealthCheck: async () =>
      healthCheck.handle({ action: "run", scope: { kind: "all", includeActive: false } }),
    scheduler: {
      status: () => scheduler?.scheduler.status() ?? null,
      executionCount: () => scheduler?.scheduler.executionCount() ?? 0,
      listEnabledJobs: () =>
        (scheduler?.scheduler.enabledAutomations() ?? []).map((automation) => ({
          id: automation.id,
          name: automation.name,
          enabled: automation.enabled,
          repositoryPath: automation.action.repository.path,
          baseBranch: automation.action.baseBranch,
          providerName: automation.action.agent,
          providerHash: automation.action.providerHash,
        })),
      verifyJobDrift: async (job) => {
        try {
          await heartbeatDeps.git.resolveCommit(job.repositoryPath, `refs/heads/${job.baseBranch}`);
        } catch {
          return "base_missing";
        }
        return "ok";
      },
      resolveBlock: async () => {
        if (!scheduler) return false;
        await scheduler.request({ action: "resolveBlock" });
        return true;
      },
      pauseAll: async () => {
        if (!scheduler) return;
        await scheduler.request({ action: "pauseAll", cancelActive: false });
      },
      resumeAll: async () => {
        if (!scheduler) return;
        await scheduler.request({ action: "resumeAll" });
      },
    },
    runtime: {
      repoPaths: () => application.heartbeat.repoPaths(),
      pinnedWorktreesAndRuns: () => {
        const appPins = application.heartbeat.pinnedWorktreesAndRuns();
        const worktrees = new Set<string>(appPins.worktrees);
        for (const wt of scheduler?.scheduler.pinnedWorktrees() ?? []) worktrees.add(wt);
        return { worktrees, runIds: appPins.runIds };
      },
      inspectWedgedRuns: () => application.heartbeat.inspectWedgedRuns(),
      recoverWedgedRun: (runId) => application.heartbeat.recoverWedgedRun(runId),
      healRuntime: (opts) => application.heartbeat.healRuntime(opts),
    },
  });
  application.knowledgeModel.knowledge.setHeartbeatStatus(() => heartbeat.redactedStatus());
  application.knowledgeModel.knowledge.setWorkerSlots((caller) =>
    application.snapshots.workerSlots(caller, heartbeat.redactedStatus().lowDiskPausedByHeartbeat),
  );
  const debuggerService = new DebuggerService({
    env,
    runHealthCheck: (scope) => healthCheck.handle({ action: "run", scope }),
    inspectHeartbeat: () => heartbeat.handle({ action: "run", mode: "inspect" }),
    runHeartbeatActions: (actionIds) => heartbeat.runActions(actionIds),
    heartbeatPolicy: () => heartbeat.snapshot().policy,
    updateHeartbeatPolicy: (policy) => heartbeat.handle({ action: "updatePolicy", policy }),
    relay: {
      ready: () => application.escalation.ready(),
      busy: () => application.escalation.busy(),
      brief: (text, caseIds) => application.escalation.brief(text, caseIds),
    },
    readEvents: (origin) => readIncidents(origin),
    runDirectRepair: async (repairId, subject) => {
      // The provider comes only from the Health Check row; the artifact only from policy.
      if (repairId === "install-provider" && subject.kind === "provider" && subject.id) {
        if (lifecycle.stopping) throw new Error("Code60 is stopping.");
        return application.providers.installProviderForRepair(subject.id);
      }
      if (repairId !== "rerun-job" || subject.kind !== "job" || !subject.id)
        throw new Error("Code60 cannot start this work again.");
      if (!scheduler || lifecycle.stopping) throw new Error("The scheduler is not running.");
      await scheduler.request({ action: "runNow", id: subject.id });
      return undefined;
    },
  });
  application.escalation.attach({ call: (name, args) => debuggerService.tool(name, args) });
  application.escalation.attachBriefs({
    open: (caseIds) => debuggerService.briefCaseOpen(caseIds),
    counted: (caseIds) => debuggerService.briefCounted(caseIds),
  });
  const supervisorStartedAt = new Date().toISOString();
  let lastFailedRunsKey = "";
  /** The scheduler's failures as it reports them now, or undefined while it cannot be asked. */
  const schedulerIncidents = async () => {
    if (!scheduler || lifecycle.stopping) return undefined;
    // The Supervisor judges each job by its latest run, so it reads further back than alerts.
    const history = await scheduler.request({ action: "history", limit: 200 });
    const entries = Array.isArray(history) ? (history as SchedulerExecutionEntry[]) : [];
    const listed = await scheduler.request({ action: "list" });
    const jobs = Array.isArray(listed)
      ? new Set((listed as { id: string }[]).map((job) => job.id))
      : undefined;
    return { entries, report: collectSchedulerIncidents(entries, jobs) };
  };
  /** One reporter's current failures, for a case that is checked again. */
  const readIncidents = async (origin: string) => {
    if (origin === INCIDENT_ORIGINS.scheduler) return (await schedulerIncidents())?.report;
    if (origin === INCIDENT_ORIGINS.runs)
      return collectRunIncidents(application.snapshot(false, true), supervisorStartedAt);
    return undefined;
  };
  const missionControl = new MissionControlService({
    readDiskUsedPercent: () => readDiskUsedPercent(stateHome(env)),
    runningAgents: () =>
      application.snapshots.runningAgentCount() +
      (scheduler?.scheduler.activePromptExecutionCount() ?? 0),
    workingAgents: () =>
      application.snapshots.workingAgentCount() +
      (scheduler?.scheduler.activePromptExecutionCount() ?? 0),
    openDebugCases: () => debuggerService.snapshot().metrics.open,
    usageTokens: (windowStartMs, windowEndMs, bucketMs, bucketCount) =>
      usage.cumulativeTokenSeries(windowStartMs, windowEndMs, bucketMs, bucketCount),
  });
  recordTelemetryEvent = missionControl.eventSink;
  // Listener, pairing and container workspace-root policy belongs to the gateway rather
  // than ApplicationHost, so these operations are implemented here.
  const desktopLinkStatus = (link: InternetAccess) => {
    const status = link.status();
    if (status.state !== "listening") return status;
    const approval = link.approval.status();
    return {
      ...status,
      keyAvailable: sessions.hasProof(link.scope(status.url)),
      ...(approval ? { approval } : {}),
    };
  };
  const serverOperations: Pick<OperationHandlers, ServerOperationName> = {
    "dev-telemetry-ingest": async (batch, { remote }) => {
      const recorder = devTelemetry();
      if (remote || !recorder.enabled) throw new Error("Dev telemetry is off.");
      for (const record of batch.records) recorder.record({ ...record, proc: "renderer" });
    },
    "preview-ports": async (input, { remote }) => {
      if (remote || !preview?.enabled) throw new Error("Container preview is unavailable.");
      if (input != null) throw new Error("Unexpected preview arguments.");
      return { enabled: true, ports: await preview.list() };
    },
    "backend-stop": async () => {
      if (operator) throw new Error("Stop Server from the operator console.");
      if (
        await interactions.confirm(
          "stop-backend",
          "Interactive agents and scheduled jobs will stop. History and worktrees are kept. Start Code60 again the same way you started it.",
        )
      )
        shutdownRequested = true;
      return shutdownRequested;
    },
    "web-server-status": async (input, { remote }) => {
      if (!webServer) throw new Error("Remote Access Beta is unavailable.");
      if (input != null) throw new Error("Unexpected server status arguments.");
      return {
        ...webServer.status(!remote),
        ...(!remote && internet ? { internet: desktopLinkStatus(internet) } : {}),
      };
    },
    "internet-approval": async (input, { remote, assertPage }) => {
      const link = internet;
      const status = link?.status();
      if (remote || !link || status?.state !== "listening" || !link.active(status.url))
        throw Error("Approve connections on Desktop only.");
      const decision = desktopDecisionSchema.parse(input);
      assertPage();
      link.approval.decide(decision, () => sessions.connect(link.scope(status.url)));
    },
    "internet-access": async (input, { remote, assertPage }) => {
      if (remote || !internet)
        throw Error("Manage internet access from Desktop on localhost only.");
      const change = internetAccessSchema.parse(input);
      await internet.set(
        change.enabled ? change.email : null,
        assertPage,
        change.enabled && change.pairByEmail === true,
      );
    },
    "web-server-enabled": async (input, { remote, assertPage }) => {
      if (!webServer) throw new Error("Remote Access Beta is unavailable.");
      if (remote) throw new Error("Manage Remote Access Beta from the localhost browser.");
      const next = webServerEnabledSchema.parse(input);
      await webServer.set(next.enabled);
      assertPage();
      return {
        ...webServer.status(true),
        ...(internet ? { internet: desktopLinkStatus(internet) } : {}),
      };
    },
    "web-server-code": async (input, { remote }) => {
      if (!webServer) throw new Error("Remote Access Beta is unavailable.");
      if (remote) throw new Error("Manage Remote Access Beta from the localhost browser.");
      if (input === "internet") {
        const status = internet?.status();
        if (!internet || status?.state !== "listening") throw Error("Start a Desktop link first.");
        sessions.clearProofs("internet:");
        return { code: sessions.proof(internet.scope(status.url)), expiresAt: status.expiresAt };
      }
      if (input != null) throw new Error("Unexpected pairing arguments.");
      const state = webServer.status();
      if (!state.enabled || state.state !== "listening" || !state.url)
        throw new Error("Enable Remote Access Beta before creating a code.");
      sessions.clearProofs("lan:");
      return {
        code: sessions.proof(`lan:${lanGeneration}:${state.url}`),
        expiresAt: Date.now() + GATEWAY_LIMITS.pairingMs,
      };
    },
    "web-server-devices": async (input, { remote }) => {
      if (!webServer) throw new Error("Remote Access Beta is unavailable.");
      if (remote) throw new Error("Manage Remote Access Beta from the localhost browser.");
      if (input != null) throw new Error("Unexpected paired device arguments.");
      await lanDevices.expire();
      return describeLanDevices();
    },
    "web-server-forget": async (input, { remote, assertPage }) => {
      if (!webServer) throw new Error("Remote Access Beta is unavailable.");
      if (remote) throw new Error("Manage Remote Access Beta from the localhost browser.");
      const forgotten = await lanDevices.forget(lanDeviceForgetSchema.parse(input));
      // Forgetting ends the device's live tabs at once; approved work continues.
      await revokeLanDevices(forgotten);
      assertPage();
      return describeLanDevices();
    },
  };
  const operations = bindOperations({
    ...applicationOperations(
      application,
      logs,
      automations,
      interactions,
      emit,
      healthCheck,
      usage,
      alerts,
      heartbeat,
      missionControl,
      env,
      runDeltas,
      debuggerService,
    ),
    ...serverOperations,
  });
  let appAlertSyncInFlight = false;
  let finishedTurns = NO_FINISHED_TURNS;
  let pendingAppAlertSnapshot: ReturnType<ApplicationHost["snapshot"]> | undefined;
  const syncApplicationAlerts = (snapshot: ReturnType<ApplicationHost["snapshot"]>) => {
    if (lifecycle.stopping) return;
    pendingAppAlertSnapshot = snapshot;
    if (appAlertSyncInFlight) return;
    appAlertSyncInFlight = true;
    void (async () => {
      try {
        while (pendingAppAlertSnapshot && !lifecycle.stopping) {
          const current = pendingAppAlertSnapshot;
          pendingAppAlertSnapshot = undefined;
          await alerts.syncSource(ALERT_PREFIXES.approval, collectApprovalAlerts(current));
          await alerts.syncSource(
            ALERT_PREFIXES.decision,
            collectDecisionAlerts(current, application.plugins.campaigns.waitingDecisions()),
          );
          await alerts.syncSource(ALERT_PREFIXES.workspace, collectWorkspaceAlerts(current));
          await alerts.syncSource(ALERT_PREFIXES.signIn, collectSignInAlerts(current));
          const finished = collectFinishedAlerts(finishedTurns, current);
          finishedTurns = finished.state;
          await alerts.syncSource(
            FINISHED_ALERT_PREFIX,
            alerts.notifications.finished ? finished.alerts : [],
          );
          // Not awaited, and skipped while nothing changed: the Supervisor must never slow or
          // reorder the alert sync that shares this loop.
          const failedRuns = collectRunIncidents(current, supervisorStartedAt);
          const failedRunsKey = JSON.stringify(failedRuns);
          if (failedRunsKey !== lastFailedRunsKey) {
            lastFailedRunsKey = failedRunsKey;
            void debuggerService
              .observeEvents(INCIDENT_ORIGINS.runs, failedRuns.events, failedRuns.settled)
              .catch(devTelemetry().swallowed("gateway.run_incidents"));
          }
        }
      } finally {
        appAlertSyncInFlight = false;
      }
    })().catch(devTelemetry().swallowed("gateway.application_alerts"));
  };
  let schedulerAlertSyncInFlight = false;
  let schedulerAlertSyncPending = false;
  const syncSchedulerAlerts = (): Promise<void> => {
    if (lifecycle.stopping) return Promise.resolve();
    if (schedulerAlertSyncInFlight) {
      schedulerAlertSyncPending = true;
      return Promise.resolve();
    }
    schedulerAlertSyncInFlight = true;
    return (async () => {
      try {
        do {
          schedulerAlertSyncPending = false;
          await alerts.syncSource(
            ALERT_PREFIXES.automation,
            collectSchedulerLiveAlerts(schedulerError),
          );
          const removed = collectRemovedJobsAlert(scheduler?.scheduler.status().removedJobs ?? []);
          if (scheduler && removed) {
            await alerts.publish(removed);
            await scheduler.request({ action: "removedJobsTold" });
          }
          const jobs = await schedulerIncidents();
          if (!jobs) continue;
          const { entries, report } = jobs;
          void debuggerService
            .observeEvents(INCIDENT_ORIGINS.scheduler, report.events, report.settled)
            .catch(devTelemetry().swallowed("gateway.scheduler_incidents"));
          const executions = (entries as unknown as SchedulerExecutionNotice[]).slice(0, 20);
          if (!alerts.schedulerHistorySeeded) {
            await alerts.markSchedulerHistorySeeded(
              executions.map((item) => schedulerExecutionAlertKey(item.id)),
            );
            continue;
          }
          for (const item of collectSchedulerExecutionAlerts(executions)) {
            await alerts.publish(item);
          }
        } while (schedulerAlertSyncPending && !lifecycle.stopping);
      } finally {
        schedulerAlertSyncInFlight = false;
      }
    })().catch(devTelemetry().swallowed("gateway.scheduler_alerts"));
  };
  syncApplicationAlerts(application.snapshot(false, true));
  await syncSchedulerAlerts();
  const disposers = [
    application.subscribe((snapshot) => {
      syncApplicationAlerts(snapshot);
      debuggerService.relayChanged();
      emit("update", snapshot);
    }, true),
    application.mcp.subscribe(() => emit("mcp-changed")),
    application.memory.subscribe(() => emit("memory-changed")),
    application.codebase.subscribe(() => emit("codebase-index-changed")),
    application.terminals.subscribe((event) => emit("terminal-event", event)),
    application.terminals.subscribeChanges(() => emit("terminals-changed")),
    logs.subscribe(() => emit("logs-changed")),
    usage.subscribe(() => emit("usage-changed")),
    alerts.subscribe((snapshot) => emit("alerts-changed", snapshot)),
    scheduler?.subscribe(() => syncSchedulerAlerts()) ?? (() => {}),
    healthCheck.subscribe((snapshot) => {
      void alerts
        .syncSource(ALERT_PREFIXES.health, collectHealthAlerts(snapshot))
        .catch(devTelemetry().swallowed("gateway.health_alerts"));
      emit("health-changed", snapshot);
      void debuggerService
        .observeHealth(snapshot)
        .catch(devTelemetry().swallowed("gateway.debugger_health"));
    }),
    heartbeat.subscribe((snapshot) => {
      emit("heartbeat-changed", snapshot);
      void debuggerService
        .observeHeartbeat(snapshot)
        .catch(devTelemetry().swallowed("gateway.debugger_heartbeat"));
    }),
    debuggerService.subscribe((snapshot) => emit("debugger-changed", snapshot)),
  ];
  /**
   * Ends a page's authority. An explicit takeover names the `heir` session, which receives the
   * page's pending confirmations instead of having them cancelled; its choosers,
   * setup attempts and connector operations still end with the page.
   */
  const detach = async (session: string, heir?: string) => {
    if (heir) interactions.handOff(session, heir);
    const owner = owners.get(session);
    if (owner) {
      interactions.detach(owner);
      application.mcpOperations.detach(owner);
      receipts.forgetOwner(owner);
    }
    owners.delete(session);
    clients.delete(session);
    const isController = sessions.controlling === session || attachedController === session;
    if (attachedController === session) attachedController = undefined;
    if (!isController) return;
    application.clearDetailSubscriptions();
    runDeltas.clearDetails();
    application.knowledgeModel.knowledge.resetRenderer();
    application.polling.setVisibility({ visible: false, worktrees: false });
    automations.reset();
    healthCheck.cancel();
    await Promise.allSettled([
      application.runs.cancelDiffReads(),
      application.git.cancelGitSetup(),
      application.providers.cancelAgentSetup(),
      application.search.clearSearch(),
    ]);
  };
  const saveSettings = (patch: {
    roots?: string[];
    requirePairing?: boolean;
    webServerEnabled?: boolean;
  }) => {
    const task = settingWrites.then(async () => {
      const updated = { ...settings, ...patch };
      await writeGatewaySettings(root, updated, settings);
      settings = updated;
    });
    settingWrites = task.catch(() => {});
    return task;
  };
  const describeLanDevices = () => ({
    devices: lanDevices.list().map(({ hash: _hash, ...device }) => ({
      ...device,
      sessions: sessions.deviceSessions([device.id]).length,
    })),
    error: lanDevices.error,
  });
  const revokeLanDevices = async (devices: readonly string[]) => {
    if (!devices.length) return;
    for (const session of sessions.deviceSessions(devices)) {
      await detach(session);
      send(session, "session-reset");
      closeStream(session, "end");
    }
    sessions.revokeDevices(devices);
  };
  const serverAccess =
    operator && containerOrigin
      ? new ServerAccess(
          root,
          containerOrigin.origin,
          env.CODE60_SERVER_NAME || containerOrigin.hostname,
          operator,
          sessions,
          async (tokens) => {
            await Promise.all(
              tokens.map(async (session) => {
                send(session, "session-reset");
                closeStream(session, "end");
                interactions.revokeHandOffs(session);
                await detach(session);
              }),
            );
          },
          coldHold,
        )
      : undefined;
  const revokeLan = async () => {
    for (const session of sessions.tokens("lan:")) {
      await detach(session);
      interactions.revokeHandOffs(session);
      send(session, "session-reset");
      closeStream(session, "end");
    }
    sessions.revoke("lan:");
    lanGeneration++;
    pairAttempts.length = 0;
  };
  const respond = (response: ServerResponse, value: unknown, status = 200) => {
    const text = json(value);
    if (Buffer.byteLength(text) > GATEWAY_LIMITS.responseBytes)
      throw new Error("Response is too large.");
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    response.end(text);
  };
  const handle =
    (remote: boolean, expectedOrigin: () => string, online = false) =>
    (request: IncomingMessage, response: ServerResponse) => {
      const remoteBrowser = remote || containerRequiresPairing;
      if (preview?.owns(request.headers.host)) {
        // Preview origins are dispatched by exact Host before any
        // Code60 route and never through the LAN ingress.
        if (remoteBrowser || lifecycle.closing) {
          response.writeHead(remoteBrowser ? 403 : 503, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ error: "Preview is unavailable." }));
        } else preview.handle(request, response);
        return;
      }
      const htmlPreview = htmlPreviewId(request.headers.host);
      if (htmlPreview !== undefined) {
        // An HTML file of a file tree, on an origin of its own; never through the LAN ingress.
        if (remoteBrowser || lifecycle.closing) {
          response.writeHead(remoteBrowser ? 403 : 503, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ error: "Preview is unavailable." }));
        } else
          serveHtmlPreview(
            application.openWith.previews,
            htmlPreview,
            expectedOrigin(),
            request,
            response,
          );
        return;
      }
      const origin = expectedOrigin();
      const scope =
        online && internet
          ? internet.scope(origin)
          : remote
            ? `lan:${lanGeneration}:${origin}`
            : (serverAccess?.scope ?? "local");
      /** A LAN page's listener or activation changed since this request began. */
      const accessChanged = () =>
        online
          ? !internet?.active(origin) || scope !== internet.scope(origin)
          : remote &&
            (webServer?.status().state !== "listening" ||
              scope !== `lan:${lanGeneration}:${origin}`);
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("Referrer-Policy", "no-referrer");
      response.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
      const pathname = (request.url ?? "/").split("?")[0] ?? "/";
      if (devTelemetry().enabled && pathname !== "/api/events") {
        const span = devTelemetry().span("http.request", {
          method: request.method,
          path: pathname,
          remote,
        });
        response.once("close", () =>
          span.end(
            { status: response.statusCode },
            !response.writableFinished ? "cancelled" : response.statusCode >= 400 ? "failed" : "ok",
          ),
        );
      }
      void (async () => {
        if (
          online
            ? accessChanged()
            : remote &&
              (webServer?.status().state !== "listening" ||
                (!lanPublisher && !isPrivateIPv4(request.socket.remoteAddress ?? "")))
        ) {
          respond(response, { error: "LAN access is unavailable." }, 503);
          return;
        }
        if (lifecycle.closing) {
          respond(response, { error: "Backend is stopping." }, 503);
          return;
        }
        const isLocalManagement =
          !remote &&
          isLoopbackAddress(request.socket.remoteAddress) &&
          typeof request.headers["x-code60-management"] === "string" &&
          !request.headers.origin &&
          Boolean(request.url?.startsWith("/management/"));
        const expectedHostOrigin = isLocalManagement ? managementOrigin : origin;
        if (
          request.headers.host !== new URL(expectedHostOrigin).host ||
          (request.headers.origin && request.headers.origin !== origin) ||
          (request.headers["sec-fetch-site"] === "cross-site" &&
            !(
              remote &&
              request.method === "GET" &&
              request.headers["sec-fetch-mode"] === "navigate" &&
              request.headers["sec-fetch-dest"] === "document" &&
              request.url === "/"
            ))
        ) {
          respond(response, { error: "Untrusted origin." }, 403);
          return;
        }
        const url = new URL(request.url ?? "/", expectedHostOrigin);
        if (isLocalManagement && !url.pathname.startsWith("/management/")) {
          respond(response, { error: "Untrusted origin." }, 403);
          return;
        }
        const parameters = [...url.searchParams];
        // Animation replay keys select the same manifested GIF bytes, never a route,
        // file path or credential. Keep all other production query strings rejected.
        const replayAsset =
          request.method === "GET" &&
          assets.has(url.pathname) &&
          extname(url.pathname) === ".gif" &&
          !url.pathname.startsWith("/api/") &&
          !url.pathname.startsWith("/management/") &&
          parameters.length === 1 &&
          parameters[0]?.[0] === "play" &&
          /^[A-Za-z0-9_:.-]{1,96}-[1-9]\d{0,9}$/.test(parameters[0][1]);
        if (
          url.hash ||
          (url.search &&
            !replayAsset &&
            (remote ||
              !options.developmentAssets ||
              url.pathname.startsWith("/api/") ||
              url.pathname.startsWith("/management/")))
        ) {
          respond(response, { error: "Unexpected URL parameters." }, 400);
          return;
        }
        const path = url.pathname;
        if (path.startsWith("/management/")) {
          if (remote || !isLoopbackAddress(request.socket.remoteAddress)) {
            respond(response, { error: "Unauthorized." }, 403);
            return;
          }
          const secret = request.headers["x-code60-management"];
          if (
            request.method !== "POST" ||
            request.headers.origin ||
            typeof secret !== "string" ||
            !sameSecret(secret, token)
          ) {
            respond(response, { error: "Unauthorized." }, 403);
            return;
          }
          if (serverAccess && path !== "/management/status") {
            if (path !== "/management/access") {
              respond(response, { error: "Use the private Server operator command." }, 403);
              return;
            }
            const value = await body(request);
            if (value === null) {
              respond(response, serverAccess.operator.challenge());
              return;
            }
            const command = serverAccess.operator.authorize(value);
            const status = {
              version: SERVER_ACCESS_VERSION,
              instance: serverAccess.operator.id,
              name: serverAccess.name,
              origin,
              release: CODE60_VERSION,
            };
            if (command === "inspect") {
              const maintenance = hold();
              const database = coldHold
                ? { state: "paused" }
                : await application.initialDatabaseStatus();
              const remaining = {
                turns: admissions.remaining,
                operations: receipts.pendingCount,
                terminals: application.terminals.list().length,
                schedules: scheduler?.scheduler.activePromptExecutionCount() ?? 0,
                background: Boolean(
                  campaigns.busy || heartbeat.busy || scheduler?.ticking || lifecycle.busy,
                ),
                conversations: application.hasBusyWork,
              };
              respond(response, {
                ...status,
                maintenance: maintenance ?? null,
                remaining,
                settled: Boolean(maintenance) && !Object.values(remaining).some(Boolean),
                environmentKeyConfigured: Boolean(openRouterEnvironmentKey),
                database,
                ready: !maintenance && !lifecycle.busy && database.state === "ready",
              });
            } else if (command === "pair") {
              sessions.clearProofs(scope);
              respond(response, {
                ...status,
                code: sessions.proof(scope),
                expiresInSeconds: GATEWAY_LIMITS.pairingMs / 1000,
              });
            } else {
              const result =
                command === "devices"
                  ? await serverAccess.devices()
                  : await serverAccess.revoke(command);
              if (typeof command === "object" && "all" in command) pairAttempts.length = 0;
              respond(response, { ...status, ...result });
            }
            return;
          }
          if (path === "/management/pair")
            respond(response, {
              ...(requirePairing ? { code: sessions.proof() } : {}),
              requirePairing,
              origin,
              version: BACKEND_PROTOCOL_VERSION,
            });
          else if (path === "/management/pairing") {
            const value = await body(request);
            if (value !== null) {
              if (lifecycle.busy) throw new Error("Backend is busy. Try again.");
              const next = pairingPolicySchema.parse(value).requirePairing;
              if (containerRequiresPairing && !next)
                throw new Error("Pairing cannot be disabled for a non-loopback container origin.");
              if (next !== requirePairing || settings?.requirePairing !== next) {
                const endPairingChange = lifecycle.beginChange("pairing-change");
                pairingChange = (async () => {
                  const changed = next !== requirePairing;
                  await saveSettings({ requirePairing: next });
                  if (!changed) return;
                  const activeSessions = new Set([
                    ...streams.keys(),
                    ...owners.keys(),
                    ...clients.keys(),
                    ...(sessions.controlling ? [sessions.controlling] : []),
                    ...(attachedController ? [attachedController] : []),
                  ]);
                  for (const session of activeSessions) await detach(session);
                  interactions.revokeHandOffs();
                  sessions.reset();
                  receipts.clear();
                  requirePairing = next;
                  // Revoke view authorization only; approved execution continues.
                  for (const [session, stream] of [...streams]) {
                    send(session, "session-reset");
                    closeStream(session, "end", stream);
                  }
                  streams.clear();
                  owners.clear();
                  clients.clear();
                })().finally(() => {
                  endPairingChange();
                  pairingChange = undefined;
                });
                await pairingChange;
              }
            }
            respond(response, { requirePairing });
          } else if (path === "/management/roots") {
            const parsed = rootsManagementRequestSchema.parse(await body(request));
            if (parsed.action === "list") {
              respond(response, {
                roots: [...activeRoots],
                items: await inspectWorkspaceRoots(activeRoots),
                live: true,
                ...(rootsManagedByEnv ? { managedByEnv: true } : {}),
              });
            } else {
              if (rootsManagedByEnv)
                throw new Error(
                  "Workspace roots are controlled by CODE60_WORKSPACE_ROOTS in this runtime.",
                );
              if (lifecycle.stopping) throw new Error("Backend is busy. Try again.");
              const next = await computeNextRoots(activeRoots, parsed.action, parsed.path);
              await saveSettings({ roots: next });
              activeRoots = [...next];
              interactions.setRoots(activeRoots);
              respond(response, {
                roots: [...activeRoots],
                items: await inspectWorkspaceRoots(activeRoots),
                live: true,
              });
            }
          } else if (path === "/management/usage") {
            const payload = (await body(request)) as {
              query?: unknown;
              includeTurns?: unknown;
              turnLimit?: unknown;
            } | null;
            const query = parseUsageReportQuery(payload?.query ?? {});
            const includeTurns = payload?.includeTurns === true;
            const report = usage.report(query);
            const turns = includeTurns
              ? usage.turns(
                  parseUsageTurnsQuery({
                    ...query,
                    ...(typeof payload?.turnLimit === "number" ? { limit: payload.turnLimit } : {}),
                  }),
                ).turns
              : undefined;
            respond(response, { report, ...(turns ? { turns } : {}) });
          } else if (path === "/management/heartbeat") {
            const payload = await body(request);
            const parsed = parseHeartbeatRequest(payload ?? { action: "snapshot" });
            if (lifecycle.stopping && parsed.action !== "snapshot" && parsed.action !== "cancel")
              throw new Error("Backend is busy. Try again.");
            respond(response, await heartbeat.handle(parsed));
          } else if (path === "/management/prepare-database") {
            for await (const chunk of request)
              if (chunk.length) throw new Error("Database preparation accepts no payload");
            respond(response, await application.prepareInitialDatabase());
          } else if (path === "/management/status")
            respond(response, {
              pid: process.pid,
              // The desktop shell owns the helper that runs the backend on Windows, not the backend.
              parentPid: process.ppid,
              appVersion: CODE60_VERSION,
              version: BACKEND_PROTOCOL_VERSION,
              requirePairing,
              scheduler: scheduler?.scheduler.status() ?? null,
              schedulerError,
              heartbeat: heartbeat.redactedStatus(),
              database: await application.initialDatabaseStatus(),
              engines: {
                bundled: false,
                platform: hostPlatform().os === "darwin" ? "supported" : "unsupported",
              },
            });
          else if (path === "/management/attention")
            // For the desktop shell's notifications, badge and tray: reduced here to
            // the detail the user chose, so the shell never receives more than it may show.
            respond(response, attentionSummary(alerts.snapshot().alerts, alerts.notifications));
          else if (path === "/management/shutdown") {
            await quiesce();
            respond(response, { stopped: true });
          } else respond(response, { error: "Unknown management operation." }, 404);
          return;
        }
        if (path.startsWith("/api/")) {
          if (lifecycle.refusesBrowserApi) {
            respond(response, { error: "Backend is stopping." }, 503);
            return;
          }
          if (
            request.method === "POST" &&
            (request.headers.origin !== origin ||
              !request.headers["content-type"]?.startsWith("application/json"))
          ) {
            respond(response, { error: "Untrusted request." }, 403);
            return;
          }
          if (path === "/api/connection" && request.method === "GET") {
            const link = online ? internet?.status() : undefined;
            respond(response, {
              ...(link?.state === "listening" && link.emailPairing === "ready"
                ? { emailPairing: true }
                : {}),
              version: CODE60_VERSION,
              requirePairing: remote || requirePairing,
              ...(serverAccess ? { serverName: serverAccess.name } : {}),
              ...(remote
                ? { pairingMode: online ? "internet" : "lan" }
                : containerRequiresPairing
                  ? { pairingMode: "server" }
                  : {}),
              ...(!remoteBrowser && devTelemetry().enabled ? { devTelemetry: true } : {}),
            });
            return;
          }
          if (path === "/api/connect" && request.method === "POST") {
            const { version } = connectionRequestSchema.parse(await body(request));
            if (version !== CODE60_VERSION) {
              respond(response, { error: buildMismatchMessage(version, CODE60_VERSION) }, 409);
              return;
            }
            if (remote || requirePairing) {
              respond(response, { error: "A pairing code is required." }, 403);
              return;
            }
            respond(response, sessions.connect(scope));
            return;
          }
          if (path === "/api/pair" && request.method === "POST") {
            if (remoteBrowser) {
              const attempts = online ? internetAttempts : pairAttempts;
              const now = Date.now();
              while (attempts.length && (attempts[0] ?? 0) <= now - 60_000) attempts.shift();
              if (attempts.length >= 10) {
                respond(response, { error: "Too many pairing attempts. Wait one minute." }, 429);
                return;
              }
              attempts.push(now);
            }
            const value = online
              ? { ...internetPairingSchema.parse(await body(request)), remember: false }
              : pairingRequestSchema.parse(await body(request));
            if (accessChanged()) throw connectionChangedError();
            if (value.version !== CODE60_VERSION) {
              respond(
                response,
                { error: buildMismatchMessage(value.version, CODE60_VERSION) },
                409,
              );
              return;
            }
            if (serverAccess) {
              const paired = await serverAccess.pair(
                value.code,
                request.headers["user-agent"],
                value.remember === true,
              );
              if (paired.credential)
                response.setHeader("Set-Cookie", deviceCookie(origin, paired.credential));
              respond(response, paired.session);
              return;
            }
            const paired = sessions.pair(value.code, scope);
            // A LAN device that paired with a code is remembered, so its new tabs and a
            // restarted backend need no new code. The credential is only in this
            // reply's body.
            const device =
              remote && !online
                ? await lanDevices
                    .remember(origin, request.headers["user-agent"])
                    .catch(devTelemetry().swallowed("gateway.lan_device_remember"))
                : undefined;
            if (device) sessions.bindDevice(paired.token, device.id);
            respond(response, device ? { ...paired, device: device.credential } : paired);
            return;
          }
          if (serverAccess && path === "/api/device" && request.method === "POST") {
            const { version } = connectionRequestSchema.parse(await body(request));
            if (version !== CODE60_VERSION) {
              respond(response, { error: buildMismatchMessage(version, CODE60_VERSION) }, 409);
              return;
            }
            const credential = readDeviceCookie(origin, request.headers.cookie);
            if (!credential) {
              respond(response, null);
              return;
            }
            const resumed = await serverAccess.resume(credential);
            response.setHeader(
              "Set-Cookie",
              deviceCookie(origin, resumed ? credential : undefined),
            );
            respond(response, resumed);
            return;
          }
          if (path === "/api/device" && request.method === "POST") {
            if (!remote || online) {
              respond(response, { error: "Unknown request." }, 404);
              return;
            }
            const now = Date.now();
            while (pairAttempts.length && (pairAttempts[0] ?? 0) <= now - 60_000)
              pairAttempts.shift();
            if (pairAttempts.length >= 10) {
              respond(response, { error: "Too many pairing attempts. Wait one minute." }, 429);
              return;
            }
            const value = lanDeviceRequestSchema.parse(await body(request));
            if (value.version !== CODE60_VERSION) {
              respond(
                response,
                { error: buildMismatchMessage(value.version, CODE60_VERSION) },
                409,
              );
              return;
            }
            const device = await lanDevices.resume(origin, value.device);
            if (!device) {
              // A wrong credential counts against the same limit as a wrong pairing code.
              pairAttempts.push(now);
              respond(response, { error: lanDeviceForgottenMessage }, 403);
              return;
            }
            if (accessChanged()) throw connectionChangedError();
            const connected = sessions.connect(scope);
            sessions.bindDevice(connected.token, device);
            respond(response, connected);
            return;
          }
          const header = request.headers["x-code60-session"];
          const session = sessions.authenticate(
            typeof header === "string" ? header : undefined,
            scope,
          );
          const generation = request.headers["x-code60-generation"];
          const client = request.headers["x-code60-client"];
          const owner = `${session}:${sessions.generation}:${client}`;
          if (path === "/api/session" && request.method === "GET") {
            const detail = sessions.describe(session, scope);
            respond(response, serverAccess ? serverAccess.describe(detail) : detail);
            return;
          }
          if (serverAccess && path === "/api/sign-out" && request.method === "POST") {
            const id = sessions.deviceId(session);
            if (!id) throw connectionChangedError();
            await serverAccess.revoke({ id }, () => sessions.authenticate(session, scope));
            response.setHeader("Set-Cookie", deviceCookie(origin));
            respond(response, null);
            return;
          }
          if (path === "/api/control" && request.method === "POST") {
            if (lifecycle.controlTransferBlocked)
              throw new Error("Backend control is busy. Try again.");
            const endTransfer = lifecycle.beginChange("control-transfer");
            try {
              const previous = sessions.controlling ?? attachedController;
              if (previous && previous !== session) await detach(previous, session);
              if (accessChanged()) throw connectionChangedError();
              const next = sessions.takeControl(session, scope);
              attachedController = session;
              if (previous && previous !== session) {
                send(
                  previous,
                  "control-lost",
                  serverAccess ? sessions.deviceId(session) : undefined,
                );
                closeStream(previous, "end");
              }
              respond(response, serverAccess ? serverAccess.describe(next.session) : next.session);
            } finally {
              endTransfer();
            }
            return;
          }
          sessions.assertController(session, generation, scope);
          if (coldHold) admissions.assertOpen();
          if (path === "/api/events" && request.method === "GET") {
            if (typeof client !== "string" || !/^[a-f0-9-]{36}$/.test(client))
              throw new Error("Invalid browser page identity.");
            if (lifecycle.connectionChanged) throw connectionChangedError();
            let aborted = request.aborted || response.closed || response.destroyed;
            const markAborted = () => {
              aborted = true;
            };
            request.once("aborted", markAborted);
            response.once("close", markAborted);
            try {
              if (clients.get(session) !== client) {
                await detach(session);
              }
              if (
                aborted ||
                request.aborted ||
                response.closed ||
                response.destroyed ||
                response.writableEnded
              ) {
                return;
              }
              if (lifecycle.connectionChanged || accessChanged()) throw connectionChangedError();
              sessions.assertController(session, generation, scope);
            } finally {
              request.off("aborted", markAborted);
              response.off("close", markAborted);
            }
            const priorOwner = owners.get(session);
            if (priorOwner && priorOwner !== owner) {
              interactions.detach(priorOwner);
              application.mcpOperations.detach(priorOwner);
            }
            clients.set(session, client);
            owners.set(session, owner);
            attachedController = session;
            interactions.attach(owner);
            closeStream(session, "end");
            response.on("error", () => {
              closeStream(session, "destroy", response);
            });
            response.writeHead(200, {
              "Content-Type": "text/event-stream",
              "X-Accel-Buffering": "no",
            });
            streams.set(session, response);
            if (devTelemetry().enabled) {
              const opened = performance.now();
              devTelemetry().event("sse.connect", { open: streams.size, remote });
              response.once("close", () =>
                devTelemetry().record({
                  kind: "event",
                  name: "sse.disconnect",
                  durMs: performance.now() - opened,
                  attrs: { open: streams.size },
                }),
              );
            }
            if (request.headers["x-code60-run-deltas"] === "1") patchedStreams.add(response);
            if (online && patchedStreams.has(response)) desktopStreams.add(response);
            send(session, "resync");
            for (const pending of interactions.list(owner)) send(session, "interaction", pending);
            const heartbeat = setInterval(() => {
              if (
                streams.get(session) !== response ||
                response.writableEnded ||
                response.destroyed
              ) {
                clearInterval(heartbeat);
                closeStream(session, "end", response);
                return;
              }
              try {
                sessions.assertController(session, generation, scope);
                if (response.writableLength > GATEWAY_LIMITS.streamBytes) {
                  clearInterval(heartbeat);
                  closeStream(session, "destroy", response);
                } else {
                  response.write(": heartbeat\n\n");
                }
              } catch {
                clearInterval(heartbeat);
                closeStream(session, "end", response);
              }
            }, 15_000);
            heartbeat.unref();
            response.on("close", () => {
              clearInterval(heartbeat);
              if (streams.get(session) !== response) return;
              streams.delete(session);
              scheduleDetach(session);
            });
            return;
          }
          const assertPage = () => {
            admissions.assertOpen();
            sessions.assertController(session, generation, scope);
            if (
              accessChanged() ||
              ((serverAccess || online) && !streams.has(session)) ||
              lifecycle.connectionChanged ||
              typeof client !== "string" ||
              clients.get(session) !== client
            )
              throw connectionChangedError();
          };
          assertPage();
          if (serverAccess && path === "/api/server-devices" && request.method === "GET") {
            respond(response, await serverAccess.devices(assertPage));
            return;
          }
          if (serverAccess && path === "/api/server-revoke" && request.method === "POST") {
            const target = lanDeviceForgetSchema.parse(await body(request));
            const current = sessions.deviceId(session);
            const result = await serverAccess.revoke(target, assertPage);
            if ("all" in target || target.id === current)
              response.setHeader("Set-Cookie", deviceCookie(origin));
            respond(response, result);
            return;
          }
          if (request.method !== "POST") {
            respond(response, { error: "Unknown operation." }, 404);
            return;
          }
          if (path === "/api/interaction") {
            const answer = interactionAnswerSchema.parse(await body(request));
            assertPage();
            await interactions.answer(owner, answer);
            respond(response, null);
            return;
          }
          if (path === "/api/chooser") {
            respond(
              response,
              await interactions.choices(owner, chooserRequestSchema.parse(await body(request))),
            );
            return;
          }
          if (path === "/api/operation-receipt") {
            // Reconciles a lost response by request ID. It never runs an operation.
            const { id } = operationReceiptRequestSchema.parse(await body(request));
            const found = receipts.lookup(`${owner}:${id}`);
            let answer: OperationReceiptAnswer;
            if (!found) answer = { status: "busy" };
            else if ("missing" in found) answer = { status: "missing" };
            else
              answer = await found.result.then(
                (result) => ({ status: "done" as const, result }),
                (error: unknown) => ({
                  status: "failed" as const,
                  error: publicErrorMessage(error),
                }),
              );
            respond(response, answer);
            return;
          }
          if (path !== "/api/operation") {
            respond(response, { error: "Unknown operation." }, 404);
            return;
          }
          const value = operationRequestSchema.parse(await body(request));
          assertPage();
          const operation = operations.get(value.operation);
          if (!operation || !isOperationName(value.operation))
            throw new Error("Unknown application operation.");
          const receiptKey = `${owner}:${value.id}`;
          const fingerprint = createHash("sha256").update(json(value)).digest("hex");
          const privateProgress = !OPERATIONS[value.operation].replay;
          const replays = !privateProgress;
          const prior = receipts.replay(receiptKey, fingerprint, replays);
          if (prior) {
            respond(response, await prior);
            return;
          }
          const task = receipts.start(receiptKey, fingerprint, session, replays, () => {
            assertPage();
            return interactions.run(owner, () =>
              operation(value.value, { remote: remoteBrowser, assertPage }),
            );
          });
          respond(response, await task);
          if (shutdownRequested) {
            shutdownRequested = false;
            response.once(
              "finish",
              () => void stop().catch(devTelemetry().swallowed("gateway.requested_stop")),
            );
          }
          return;
        }
        if (request.method !== "GET") {
          respond(response, { error: "Method not allowed." }, 405);
          return;
        }
        const asset = path === "/" ? "/index.html" : path;
        if (options.developmentAssets && !remote) {
          const upstreamUrl = new URL(options.developmentAssets);
          upstreamUrl.pathname = asset;
          upstreamUrl.search = url.search;
          if (upstreamUrl.protocol !== "http:" || upstreamUrl.hostname !== "127.0.0.1")
            throw new Error("Development assets must use loopback HTTP.");
          const upstream = await fetch(upstreamUrl, {
            redirect: "error",
            signal: AbortSignal.timeout(10_000),
          });
          response.writeHead(upstream.status, {
            "Content-Type": upstream.headers.get("content-type") ?? "application/octet-stream",
          });
          response.end(Buffer.from(await upstream.arrayBuffer()));
          return;
        }
        const file = assets.get(asset);
        if (!file) {
          respond(response, { error: "Not found." }, 404);
          return;
        }
        response.writeHead(200, {
          "Content-Type": mime[extname(file)] ?? "application/octet-stream",
        });
        response.end(await readFile(file));
      })().catch((error: unknown) => {
        // The browser sees only a public message; the contributor's agent sees the cause.
        devTelemetry().error("http.request_failed", error, { method: request.method, pathname });
        if (!response.headersSent) respond(response, { error: publicErrorMessage(error) }, 400);
        else response.destroy();
      });
    };
  const server = createServer(handle(false, () => origin));
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.on("upgrade", (request, socket, head) => {
    if (!containerRequiresPairing && preview?.owns(request.headers.host) && !lifecycle.closing)
      preview.upgrade(request, socket, head);
    else socket.destroy();
  });
  async function quiesce() {
    lifecycle.quiesce();
    campaigns.stop();
    // Heartbeat sweeps change worktrees, memory and scheduled jobs, so they stop before the
    // owners they act on are released.
    await heartbeat.stop();
    await pairingChange?.catch(() => {});
    interactions.close();
    const schedulerResult = await Promise.allSettled([scheduler?.stop()]);
    const results = [
      ...schedulerResult,
      ...(await Promise.allSettled([
        webServer?.close(),
        internet?.close(),
        application.shutdown().finally(closeConnectors),
      ])),
    ];
    if (results.some((result) => result.status === "rejected")) {
      lifecycle.resume();
      if (!lifecycle.closing) {
        campaigns.start();
        await heartbeat.resume();
      }
      throw new Error("Some work could not be stopped. Ownership and evidence were retained.");
    }
  }
  async function stop() {
    stopped ??= (async () => {
      await quiesce();
      lifecycle.close();
      preview?.close();
      for (const dispose of disposers) dispose();
      await heartbeat.stop();
      await debuggerService.stop();
      missionControl.stop();
      void changeReviewer.stop();
      healthCheck.dispose();
      automations.reset();
      for (const session of [...streams.keys()]) closeStream(session, "end");
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        // Work is already quiescent. Reconnecting fetch/SSE keepalive sockets
        // must not retain the backend lock after its listener has closed.
        server.closeAllConnections();
      });
      await logs.close();
      await alerts.close();
      usage.close();
      await rm(join(root, "connection.json"), { force: true });
      await release();
      await telemetry.stop();
    })().catch((error) => {
      stopped = undefined;
      throw error;
    });
    return stopped;
  }
  try {
    await serverAccess?.load();
    const bindHost = options.container?.bindHost ?? "127.0.0.1";
    const fixedPort = options.container?.port ?? options.developmentPort;
    const listen = (port: number) =>
      new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, bindHost, () => {
          server.off("error", reject);
          resolve();
        });
      });
    // Without a fixed port, try the loopback port of the last start once, so the origin, and
    // with it remembered LAN devices and bookmarks, survives a restart. A taken
    // port falls back to an ephemeral one at once; there is no retry and no wait.
    const lastPort = fixedPort === undefined ? await readLastPort(root) : undefined;
    if (lastPort?.port) await listen(lastPort.port).catch(() => listen(0));
    else await listen(fixedPort ?? 0);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Could not bind the backend.");
    if (lastPort)
      await saveLastPort(root, address.port, lastPort).catch(
        devTelemetry().swallowed("gateway.last_port_save"),
      );
    const unregister = registerPrivateListener(address.port);
    server.once("close", unregister);
    managementOrigin = `http://127.0.0.1:${address.port}`;
    origin = containerOrigin ? containerOrigin.origin : managementOrigin;
    // The exclusive writer lock is held. Replace only verified dead-owner metadata,
    // using the private storage CAS so an outside change cannot be overwritten.
    const connectionPath = join(root, "connection.json");
    const previousConnection = await readBackendConnection(env, BACKEND_PROTOCOL_VERSION).catch(
      (error) => {
        if (fileCode(error) === "ENOENT") return undefined;
        throw error;
      },
    );
    if (previousConnection) {
      let dead = false;
      try {
        const previousStat = await verifyPrivatePath(connectionPath, false);
        dead = await isLockOwnerDead(
          dirname(root),
          previousConnection.pid,
          previousConnection.owner ?? null,
          previousStat,
        );
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("Unsafe private storage"))
          throw error;
        dead = false;
      }
      if (!dead)
        throw new Error(
          "Backend connection ownership could not be verified. Existing state was preserved.",
        );
    }
    const connectionOwner = await currentProcessLockOwner(dirname(root));
    await writePrivateJson(
      connectionPath,
      {
        version: BACKEND_PROTOCOL_VERSION,
        origin: managementOrigin,
        token,
        pid: process.pid,
        owner: connectionOwner,
      },
      previousConnection,
      4096,
    );
    connectionWritten = true;
    if (
      !options.container &&
      env.CODE60_DEV_CONTAINER !== "1" &&
      assets.has("/index.html") &&
      (options.internetTunnel || tunnelInstalled())
    ) {
      internet = new InternetAccess(
        options.internetTunnel ?? quickTunnel(root),
        (url) => handle(true, () => url, true),
        async () => {
          const revoked = sessions.revoke("internet:");
          internetAttempts.length = 0;
          for (const session of revoked) {
            closeStream(session, "destroy");
            interactions.revokeHandOffs(session);
            await detach(session);
          }
        },
        (scope) => {
          admissions.assertOpen();
          if (lifecycle.connectionChanged) throw connectionChangedError();
          return sessions.connect(scope);
        },
      );
    }
    webServer = new WebServerBeta({
      port: address.port,
      server: (origin) => createServer(handle(true, origin)),
      save: (enabled) => saveSettings({ webServerEnabled: enabled }),
      revoke: revokeLan,
      ...(lanPublisher ? { publisher: lanPublisher } : {}),
      ...(options.lanAddress ? { address: options.lanAddress } : {}),
      ...(options.lanIntervalMs === undefined ? {} : { intervalMs: options.lanIntervalMs }),
      unsupported:
        Boolean(options.container) || (env.CODE60_DEV_CONTAINER === "1" && !lanPublisher),
    });
    if (!coldHold) {
      await application.restore({ prepareDefaultDatabase: true });
      // Mail that waited across the restart is looked at once the conversations are back.
      application.mailbox.start();
      // Messages between agents the mailbox refused before it started are posted now.
      void application.chats.agentMessages.requeue();
      campaigns.start();
      await debuggerService.start();
      await heartbeat.start();
      missionControl.start();
    }
    await webServer.start(options.container ? false : (settings?.webServerEnabled ?? false));
    void pruneDeadLiveSockets(dirname(root)).catch(
      devTelemetry().swallowed("gateway.prune_live_sockets"),
    );
    return {
      origin,
      application,
      scheduler,
      stop,
      proof: () => sessions.proof(serverAccess?.scope),
      get requirePairing() {
        return requirePairing;
      },
    };
  } catch (error) {
    campaigns.stop();
    for (const dispose of disposers) dispose();
    await heartbeat.stop().catch(() => {});
    await debuggerService.stop().catch(() => {});
    missionControl.stop();
    void changeReviewer.stop();
    healthCheck.dispose();
    await Promise.allSettled([scheduler?.stop()]);
    await Promise.allSettled([
      webServer?.close(),
      internet?.close(),
      application.shutdown().finally(closeConnectors),
      logs.close(),
      alerts.close(),
    ]);
    usage.close();
    server.close();
    if (connectionWritten) await rm(join(root, "connection.json"), { force: true }).catch(() => {});
    await release();
    devTelemetry().error("gateway.start_failed", error);
    await telemetry.stop();
    throw error;
  }
}

export async function managementRequest(
  env: Readonly<NodeJS.ProcessEnv>,
  action:
    | "pair"
    | "access"
    | "status"
    | "shutdown"
    | "pairing"
    | "roots"
    | "prepare-database"
    | "usage"
    | "heartbeat"
    | "attention",
  value?:
    | ReturnType<typeof signedCommand>
    | { requirePairing: boolean }
    | RootsManagementRequest
    | { query?: unknown; includeTurns?: boolean; turnLimit?: number }
    | { action: string; mode?: string },
) {
  const sendsBody =
    action === "access" ||
    action === "pairing" ||
    action === "roots" ||
    action === "usage" ||
    action === "heartbeat";
  return requestBackendManagement(env, BACKEND_PROTOCOL_VERSION, action, {
    ...(sendsBody ? { body: value ?? null } : {}),
    timeoutMs: ["shutdown", "heartbeat"].includes(action) ? 90_000 : 5000,
  });
}
