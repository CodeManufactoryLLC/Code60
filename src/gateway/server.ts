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
  collectDraftPlanAlerts,
  collectFactoryAlerts,
  collectFactoryIncidents,
  collectFailedPlanAlerts,
  collectFinishedAlerts,
  collectHealthAlerts,
  collectRunIncidents,
  collectSchedulerExecutionAlerts,
  collectSchedulerIncidents,
  collectSchedulerLiveAlerts,
  collectSignInAlerts,
  collectWorkflowFailureAlert,
  collectWorkflowIncidents,
  collectWorkflowRecordAlerts,
  collectWorkspaceAlerts,
  DebuggerService,
  DesktopAutomations,
  DesktopLogStore,
  DesktopWorkflows,
  dropRetiredGithubToken,
  EscalationRouter,
  factoryAttentionReader,
  factoryChainItems,
  factoryChainStep,
  factoryEscalationSource,
  filePreferences,
  HealthCheckService,
  HeartbeatService,
  INCIDENT_ORIGINS,
  joinFactoryChain,
  type McpRuntimePorts,
  MissionControlService,
  NO_FINISHED_TURNS,
  openProjectDatabase,
  openRouterKeyStore,
  ownerDelivery,
  prepareCodexEnvironment,
  providerAgents,
  questionMailItem,
  runOwnerResolver,
  type SchedulerExecutionEntry,
  type SchedulerExecutionNotice,
  schedulerExecutionAlertKey,
  settleMovedQuestionMail,
  takeEnvironmentKey,
  WorkflowChatTools,
  workflowLiveAlertSync,
  workOwnerItem,
} from "../application/index.js";
import { startSchedulerRuntime } from "../automation/index.js";
import {
  attentionSummary,
  BACKEND_PROTOCOL_VERSION,
  buildMismatchMessage,
  chooserRequestSchema,
  connectionRequestSchema,
  FINISHED_ALERT_PREFIX,
  GATEWAY_LIMITS,
  type GatewayFrame,
  interactionAnswerSchema,
  isOperationName,
  isOwnerAddress,
  lanDeviceForgetSchema,
  lanDeviceForgottenMessage,
  lanDeviceRequestSchema,
  loadedProjects,
  type MissionControlEventSink,
  OPERATIONS,
  type OperationHandlers,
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
  type BackendConnection,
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
  shortTemporaryRoot,
  startDevTelemetry,
  userHome,
  verifyPrivatePath,
  writePrivateJson,
} from "../platform/index.js";
import { UsageStore } from "../usage/index.js";
import {
  factoryReviewer as createFactoryReviewer,
  factoryBuilds,
  startFactoryLoop,
} from "./factory-builds.js";
import { Interactions } from "./interactions.js";
import { LanDevices } from "./lan-devices.js";
import { createLanPublisher } from "./lan-publisher.js";
import { readLastPort, saveLastPort } from "./last-port.js";
import { GatewayLifecycle } from "./lifecycle.js";
import { createMcpBroker } from "./mcp-broker.js";
import { openOAuthCallback } from "./oauth-callback.js";
import { OperationReceipts } from "./operation-receipts.js";
import { applicationOperations, bindOperations } from "./operations.js";
import { ContainerPreview, type PreviewListener } from "./preview.js";
import { publicErrorMessage } from "./public-error.js";
import { computeNextRoots, inspectWorkspaceRoots } from "./roots.js";
import { RunDeltaStreams } from "./run-deltas.js";
import { Sessions, sameSecret } from "./sessions.js";
import { readGatewaySettings, writeGatewaySettings } from "./settings.js";
import { type LanPublisher, WebServerBeta } from "./web-server.js";
import { createWorkflowActionHandler } from "./workflow-automation.js";
import { workstreamDelivery } from "./workstream-delivery.js";

export const gatewayRoot = (env: Readonly<NodeJS.ProcessEnv>) => code60Paths(env).gateway;
type GatewayConnection = BackendConnection;
export interface ContainerGatewayOptions {
  port: number;
  bindHost: "0.0.0.0" | "127.0.0.1";
  origin: string;
}
export interface GatewayOptions {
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

/** Use the same owner snapshot for the Supervisor's cases and the person's Inbox. */
export function factoryReport(
  lists: {
    attention: Parameters<typeof collectFactoryIncidents>[0];
    waiting: Parameters<typeof collectFactoryIncidents>[1];
  },
  chain: ReturnType<typeof factoryChainItems>,
  workflows: Pick<DesktopWorkflows, "deliveryRetries">,
) {
  const withRetries = (spec: (typeof lists.attention)[number]) => {
    if (!spec.workflowId || !spec.step) return spec;
    const retries = workflows.deliveryRetries(spec.workflowId, spec.step);
    return retries === undefined ? spec : { ...spec, retries };
  };
  const report = collectFactoryIncidents(
    lists.attention.map(withRetries),
    lists.waiting.map(withRetries),
    new Date().toISOString(),
    (specId) => factoryChainStep(chain, specId, "question"),
    (specId) => factoryChainStep(chain, specId, "attention"),
  );
  const alerts = collectFactoryAlerts(
    lists.attention.filter(
      (spec) => factoryChainStep(chain, spec.specId, "attention") === "person",
    ),
  );
  return { ...report, alerts };
}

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
  let lanGeneration = 0;
  const pairAttempts: number[] = [];
  let settingWrites: Promise<unknown> = Promise.resolve();
  const lifecycle = new GatewayLifecycle();
  let stopped: Promise<void> | undefined;
  let shutdownRequested = false;
  let pairingChange: Promise<void> | undefined;
  let attachedController: string | undefined;
  let connectionWritten = false;
  const closeStream = (session: string, mode: "end" | "destroy", expected?: ServerResponse) => {
    const response = streams.get(session);
    if (!response || (expected && response !== expected)) return;
    streams.delete(session);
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
      return;
    }
    const frame: GatewayFrame = { sequence: ++sequence, event, value };
    const text = `data: ${json(frame)}\n\n`;
    if (
      Buffer.byteLength(text) > GATEWAY_LIMITS.streamBytes ||
      response.writableLength > GATEWAY_LIMITS.streamBytes
    ) {
      closeStream(session, "destroy", response);
      return;
    }
    response.write(text);
  };
  // Half the frame limit leaves room for the rest of a live frame.
  const runDeltas = new RunDeltaStreams(GATEWAY_LIMITS.streamBytes / 2);
  /** Streams whose page asked for run-list patches; any other client keeps complete frames. */
  const patchedStreams = new WeakSet<ServerResponse>();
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
  // A record held back in an earlier session is not held now: its alert returns if it fails again.
  await alerts.syncSource(ALERT_PREFIXES.workflowRecord, []);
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
  const application = new ApplicationHost(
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
    env,
    interactions,
    {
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
  // Scheduled Jobs and Workflows read the rules the application host keeps (Settings → Rules).
  const globalRules = () => application.providers.globalRules.text();
  const workflowBaseDeps = options.deps ?? defaultDeps(undefined, usage.sink, telemetrySink);
  const workflowAgents = providerAgents(workflowBaseDeps.agents, env, openRouterKeys);
  // The Factory reviewer's turns are kept with the other helpers'.
  recordHelperTurns(
    workflowAgents,
    createHelperLedger(workflowBaseDeps.fs, code60Paths(env).helperTurns),
  );
  const workflows = new DesktopWorkflows(
    env,
    {
      // Sockets an agent's tools open in its temporary folder need a short path.
      workflowScratchRoot: shortTemporaryRoot(env),
      ...workflowBaseDeps,
      agents: workflowAgents,
      globalRules,
    },
    {
      list: () => application.workflowProviders(),
      resolve: (providerId, cwd) => application.resolveWorkflowProvider(providerId, cwd),
    },
    {
      sessionResources: (repository, files) =>
        application.codebaseSessionResources(repository, files),
      trackRepository: (repository) => application.codebase.trackRepository(repository),
    },
  );
  application.chatTools.attachWorkflowTools(new WorkflowChatTools(workflows));
  application.chats.factoryTurns.begin = (specId) => workflows.beginSpecTurn(specId, "owner");
  application.runs.factoryTurns.begin = (specId) => workflows.beginSpecTurn(specId, "delegate");
  // One chat per spec coordinates its build and hears where the Factory moves it.
  workflows.attachSpecCoordinator((target, decision) =>
    application.specChatDecision(target, decision),
  );
  // A Needs attention stop reaches the Work Owner through the escalation router instead.
  application.plugins.attachSpecChatNotes((project, specId, status, ...note) => {
    if (status !== "factory-attention")
      void application.specChatMoved(project, specId, status, ...note);
  });
  // A workflow's question, and a spec's Needs attention stop, go to the recorded owner first,
  // then along one chain to the person (REQ-3.1, REQ-4.1): on every workflow change, every
  // Factory check and once a minute, once startup is done.
  const escalations = new EscalationRouter(
    [
      {
        records: () => workflows.escalationRecords(),
        save: (workflowId, saved) => workflows.saveEscalations(workflowId, saved),
      },
      factoryEscalationSource({
        tasks: () => application.plugins.factoryEscalations(),
        save: (...saved) => application.plugins.saveFactoryEscalation(...saved),
      }),
    ],
    ownerDelivery({
      chat: (target, question, current) => application.workflowQuestion(target, question, current),
      // Relay hears of a Factory build's question, after its Work Owner's step, through the
      // Supervisor's case for the spec: the brief is the delivery, under Relay's limits (REQ-5.2).
      conversation: (address, question, current) => {
        const origin = workflows.workflowOrigin(question.workflowId);
        return address === "relay" && origin?.kind === "factory"
          ? Promise.resolve(debuggerService.relayReach(origin.specId))
          : application.escalation.conversations().workflowQuestion(address, question, current);
      },
      attention: (repository, { itemId, specId, stage, note }, current) =>
        application
          .specChatMoved(repository, specId, "factory-attention", stage, note, current, itemId)
          .then((reach) => reach ?? "unreachable"),
      // The Supervisor's Factory case is how Relay hears of a stop, under the same limits.
      relayCase: (specId) => debuggerService.relayReach(specId),
    }),
  );
  /** Every Factory spec's open items on their owner chains, with who holds each now. */
  const factoryChain = () =>
    factoryChainItems({
      workflows: () => workflows.escalationRecords(),
      specOf: (workflowId) => {
        const origin = workflows.workflowOrigin(workflowId);
        return origin?.kind === "factory" ? origin.specId : undefined;
      },
      factory: () => application.plugins.factoryEscalations(),
      holderOf: (itemId) => escalations.holderOf(itemId),
    });
  /**
   * The Factory's cases as they stand now: a waiting build, and a Needs attention stop, has none
   * at its Work Owner's step. The router looks first, so a stop that just happened is with its
   * Work Owner before its case could open.
   */
  const factoryIncidents = (lists: Parameters<typeof factoryReport>[0]) => {
    escalations.sweep();
    return factoryReport(lists, factoryChain(), workflows);
  };
  // Before `start` the router does nothing, so no question moves on while startup is running.
  workflows.subscribeChanges(() => escalations.sweep());
  // A workflow's question mail is kept only at its holder now (REQ-4.3); a question whose mail
  // tries are spent goes back to the router, which moves it to the next step (REQ-4.4).
  const settleQuestionMail = () => {
    try {
      settleMovedQuestionMail(
        application.mailbox,
        workflows.escalationRecords(),
        (itemId) => escalations.holderOf(itemId)?.holder,
      );
    } catch {
      /* The mailbox is off or not started yet: the next move settles it. */
    }
  };
  // On turn completion the router re-reads the source. Answered questions and cleared
  // stops disappear. Only a blocker still held by this Work Owner advances to Relay.
  application.mailbox.attachDelivered((message) => escalations.ownerTurnEnded(message));
  application.mailbox.attachSpent(async (message) => {
    const item = questionMailItem(message);
    if (item && isOwnerAddress(item.holder)) {
      escalations.release(item.itemId, item.holder);
      return "handled";
    }
    // A Work Owner's own item is withdrawn, never passed to Relay: a decision's default applies,
    // a line gate asks again later, and a note or Relay message is the Work Owner's only.
    return workOwnerItem(message) ? "handled" : "default";
  });
  // Workflows saved before owners existed get theirs from who the conversations are (REQ-2.1).
  workflows.attachOwnerDirectory(() => application.ownerDirectory());
  // So are worker runs saved before owners existed, as their records are read.
  attachRunOwnerResolver(runOwnerResolver(() => application.ownerDirectory()));
  const factoryReviewer = createFactoryReviewer(
    workflowAgents,
    (provider, cwd) => application.resolveWorkflowProvider(provider, cwd),
    () => application.workflowProviders().defaultProvider,
    (workflowId) => workflows.beginReview(workflowId),
    expose,
  );
  application.plugins.attachFactoryBuilds(
    factoryBuilds(
      workflows,
      () => application.workflowProviders().defaultProvider,
      {
        pushFactoryBranch: (...input) => application.githubPage.pushFactoryBranch(...input),
        fetchFactoryBase: (...input) => application.githubPage.fetchFactoryBase(...input),
        openFactoryPullRequest: (...input) =>
          application.githubPage.openFactoryPullRequest(...input),
        commentFactoryPullRequest: (...input) =>
          application.githubPage.commentFactoryPullRequest(...input),
        reviewing: factoryReviewer.reviewing,
        review: factoryReviewer.review,
        factoryPull: (...input) => application.githubPage.factoryPull(...input),
        factoryCommitChecks: (...input) => application.githubPage.factoryCommitChecks(...input),
        factoryRerun: (...input) => application.githubPage.factoryRerun(...input),
        factoryRepository: (...input) => application.githubPage.factoryRepository(...input),
        factoryStageLabel: (...input) => application.githubPage.factoryStageLabel(...input),
        factoryMerge: (...input) => application.githubPage.factoryMerge(...input),
      },
      () => application.workflowProviders().providers,
      usage,
      // Spec chats of every project, open or closed, so their turns count for their spec.
      () => application.specChatIds(),
      () => application.snapshots.workingSpecAgents(),
    ),
  );
  application.plugins.workstreams.attachDelivery(
    workstreamDelivery({
      github: application.githubPage,
      git: workflowBaseDeps.git,
      review: factoryReviewer.review,
      usage,
    }),
  );
  // The line's system gates have the spec's Work Owner write its next step, queued behind its
  // current turn and shown as automatic, not as a person's. Relay never writes gate steps.
  application.plugins.attachSpecWriter((request) => application.specChatGateRequest(request));
  let stopFactoryLoop = () => {};
  let resolveAppReady!: () => void;
  const appReady = new Promise<void>((resolve) => {
    resolveAppReady = resolve;
  });
  // Scheduler dependencies intentionally have no application diagnostic sink.
  let scheduler: Awaited<ReturnType<typeof startSchedulerRuntime>> | undefined;
  let schedulerError: string | null = null;
  try {
    const schedulerDeps = options.deps ?? defaultDeps(undefined, usage.sink, telemetrySink);
    scheduler = await startSchedulerRuntime(
      env,
      {
        ...schedulerDeps,
        agents: providerAgents(schedulerDeps.agents, env, openRouterKeys),
        globalRules,
      },
      {
        codeTools: (repository) => application.codebaseSessionResources(repository),
        onRepositoryActive: (repository) => application.codebase.trackRepository(repository),
        // Conversation schedules reach Relay, assistants and project chats through the hub.
        signals: application.schedules,
        handlers: [
          createWorkflowActionHandler({
            deps: schedulerDeps,
            workflows,
            resolveProvider: (providerId, cwd) =>
              application.resolveWorkflowProvider(providerId, cwd),
            ready: appReady,
          }),
        ],
      },
    );
    const running = scheduler;
    application.schedules.attach({ request: (request) => running.scheduler.request(request) });
  } catch {
    schedulerError = "Scheduled jobs are unavailable. Check scheduler storage and ownership.";
    application.schedules.fail(
      "Schedules are unavailable. Check the Scheduling Service in System → Services.",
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
    schedulerStatus: async () => {
      let recentLowDiskCount = 0;
      let recentFailedCount = 0;
      if (scheduler) {
        try {
          const history = await scheduler.request({ action: "history", limit: 20 });
          const executions = Array.isArray(history)
            ? (history as Array<{ status: string; reason: string | null }>)
            : [];
          for (const item of executions) {
            if (item.reason === "low_disk") recentLowDiskCount++;
            if (item.status === "failed" || item.status === "interrupted") recentFailedCount++;
          }
        } catch {
          /* Best-effort execution rollup only. */
        }
      }
      return {
        status: {
          nativeState: scheduler ? ("running" as const) : ("unavailable" as const),
          service: scheduler?.scheduler.status() ?? null,
        },
        error: schedulerError,
        recentLowDiskCount,
        recentFailedCount,
      };
    },
    providers: () => application.health.providers(),
    refreshPath: (signal) => application.health.refreshPath(signal),
    detectProvider: (id, signal) => application.health.detectProvider(id, signal),
    probeProvider: (id, signal) => application.health.probeProvider(id, signal),
    projectGitStatuses: () => application.health.projectGitStatuses(),
    memorySnapshot: () => application.memory.snapshot(),
    embeddingModelRoot: () => application.health.ragModelRoot(),
    mcpSummary: () => application.mcpOperations.healthSummary(),
    logStatus: () => logs.status(),
  });
  const heartbeatDeps = options.deps ?? defaultDeps(logs.sink, usage.sink, telemetrySink);
  const heartbeat = new HeartbeatService({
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
          providerName:
            automation.action.type === "prompt"
              ? automation.action.agent
              : automation.action.provider,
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
        for (const wt of workflows.pinnedWorktrees()) worktrees.add(wt);
        for (const wt of scheduler?.scheduler.pinnedWorktrees() ?? []) worktrees.add(wt);
        return { worktrees, runIds: appPins.runIds };
      },
      inspectWedgedRuns: () => application.heartbeat.inspectWedgedRuns(),
      recoverWedgedRun: (runId) => application.heartbeat.recoverWedgedRun(runId),
      healRuntime: (opts) => application.heartbeat.healRuntime(opts),
    },
  });
  application.knowledgeModel.knowledge.setHeartbeatStatus(() => heartbeat.redactedStatus());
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
    ownerChainEnded: () =>
      new Set(
        factoryChain()
          .filter((item) => item.holder === null)
          .map((item) => item.specId),
      ),
    runDirectRepair: async (repairId, subject) => {
      // The spec comes only from the case: Relay names a case, never a spec or a column.
      if (repairId === "requeue-spec" && subject.kind === "spec" && subject.id) {
        if (lifecycle.stopping) throw new Error("Code60 is stopping.");
        return application.plugins.factoryRequeue(
          subject.id,
          application.snapshot(true, true).databaseEpoch,
        );
      }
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
  application.escalation.conversations().attachBriefs({
    open: (caseIds) => debuggerService.briefCaseOpen(caseIds),
    counted: (caseIds) => debuggerService.briefCounted(caseIds),
  });
  // Workflow questions have their own switch and share the daily budget with Debugger reports.
  application.escalation.conversations().attachSystemTurns({
    open: () => debuggerService.systemTurnsOpen(),
    spend: () => debuggerService.spendSystemTurn(),
  });
  // The router and the Supervisor read one answer for a Factory spec: a question that moved to
  // Relay's step or the person's opens or moves its case now, and a case that reached a person
  // ends Relay's step of the chain (REQ-5.1, REQ-5.2).
  joinFactoryChain({
    router: escalations,
    supervisor: debuggerService,
    chain: factoryChain,
    incidents: () => {
      try {
        return factoryIncidents({
          attention: application.plugins.factoryAttention(),
          waiting: application.plugins.factoryWaiting(),
        });
      } catch {
        // No database can be read: the cases stay as they are.
        return undefined;
      }
    },
    failed: devTelemetry().swallowed("gateway.factory_incidents"),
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
    if (origin === INCIDENT_ORIGINS.factory) {
      try {
        return factoryIncidents({
          attention: application.plugins.factoryAttention(),
          waiting: application.plugins.factoryWaiting(),
        });
      } catch {
        // No database can be read: the cases stay as they are.
        return undefined;
      }
    }
    for (const recordId of workflows.workflowIds()) {
      if (INCIDENT_ORIGINS.workflow(recordId) !== origin) continue;
      const snapshot = workflows.workflowSnapshot(recordId);
      if (!snapshot) return undefined;
      const name = workflows.workflowName(recordId) ?? "Workflow";
      return collectWorkflowIncidents(
        recordId,
        name,
        snapshot,
        new Date().toISOString(),
        workflows.workflowOrigin(recordId),
      );
    }
    return undefined;
  };
  const missionControl = new MissionControlService({
    readDiskUsedPercent: () => readDiskUsedPercent(stateHome(env)),
    runningAgents: () =>
      application.snapshots.runningAgentCount() +
      workflows.runningAgentCount() +
      (scheduler?.scheduler.activePromptExecutionCount() ?? 0),
    workingAgents: () =>
      application.snapshots.workingAgentCount() +
      workflows.runningAgentCount() +
      (scheduler?.scheduler.activePromptExecutionCount() ?? 0),
    openDebugCases: () => debuggerService.snapshot().metrics.open,
    usageTokens: (windowStartMs, windowEndMs, bucketMs, bucketCount) =>
      usage.cumulativeTokenSeries(windowStartMs, windowEndMs, bucketMs, bucketCount),
  });
  recordTelemetryEvent = missionControl.eventSink;
  // Listener, pairing and container workspace-root policy belongs to the gateway rather
  // than ApplicationHost, so these operations are implemented here.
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
      if (
        await interactions.confirm(
          "stop-backend",
          "Interactive agents, scheduled jobs, and active workflows will stop. Unfinished workflows resume when Code60 restarts. History and worktrees are kept. Start Code60 again the same way you started it.",
        )
      )
        shutdownRequested = true;
      return shutdownRequested;
    },
    "web-server-status": async (input, { remote }) => {
      if (!webServer) throw new Error("Remote Access Beta is unavailable.");
      if (input != null) throw new Error("Unexpected server status arguments.");
      return webServer.status(!remote);
    },
    "web-server-enabled": async (input, { remote, assertPage }) => {
      if (!webServer) throw new Error("Remote Access Beta is unavailable.");
      if (remote) throw new Error("Manage Remote Access Beta from the localhost browser.");
      const next = webServerEnabledSchema.parse(input);
      await webServer.set(next.enabled);
      assertPage();
      return webServer.status(true);
    },
    "web-server-code": async (input, { remote }) => {
      if (!webServer) throw new Error("Remote Access Beta is unavailable.");
      if (remote) throw new Error("Manage Remote Access Beta from the localhost browser.");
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
      workflows,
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
  let holderRevision = 0;
  const readFactoryAttention = factoryAttentionReader(application.plugins);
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
          await alerts.syncSource(ALERT_PREFIXES.planDraft, collectDraftPlanAlerts(current));
          await alerts.syncSource(ALERT_PREFIXES.workspace, collectWorkspaceAlerts(current));
          await alerts.syncSource(ALERT_PREFIXES.signIn, collectSignInAlerts(current));
          const factoryLists = readFactoryAttention(current.databaseEpoch, holderRevision);
          if (factoryLists) {
            // A stop belongs in the Inbox only after Relay's step, like a workflow question.
            const report = factoryIncidents(factoryLists);
            await alerts.syncSource(ALERT_PREFIXES.factory, report.alerts);
            void debuggerService
              .observeEvents(INCIDENT_ORIGINS.factory, report.events, report.settled)
              .catch(devTelemetry().swallowed("gateway.factory_incidents"));
          }
          const finished = collectFinishedAlerts(finishedTurns, current);
          finishedTurns = finished.state;
          await alerts.syncSource(
            FINISHED_ALERT_PREFIX,
            alerts.notifications.finished ? finished.alerts : [],
          );
          for (const failed of collectFailedPlanAlerts(current)) {
            await alerts.publish(failed);
          }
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
  // Workflow needs input is raised only once a question is at the person (REQ-6.3): read when a
  // workflow changes and when the router moves a question, and never before the router knows
  // the holders, so an alert saved before a restart is kept (REQ-4.6).
  const workflowAlerts = workflowLiveAlertSync({
    workflowIds: () => workflows.workflowIds(),
    snapshot: (recordId) => workflows.workflowSnapshot(recordId),
    name: (recordId) => workflows.workflowName(recordId),
    holderOf: (itemId) => escalations.holderOf(itemId),
    sync: (prefix, live) => alerts.syncSource(prefix, live),
    failed: devTelemetry().swallowed("gateway.workflow_alerts"),
  });
  const disposers = [
    escalations.onChange(() => {
      workflowAlerts.moved();
      // The router may move a stop before its new holder is written to the Factory.
      holderRevision++;
      syncApplicationAlerts(application.snapshot(false, true));
    }),
    escalations.onChange(settleQuestionMail),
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
    workflows.subscribeChanges((recordId, workflowSnapshot) => {
      const name = workflows.workflowName(recordId) ?? "Workflow";
      void (async () => {
        await workflowAlerts.changed(recordId, workflowSnapshot);
        const failure = collectWorkflowFailureAlert(recordId, name, workflowSnapshot);
        if (failure) await alerts.publish(failure);
        const report = collectWorkflowIncidents(
          recordId,
          name,
          workflowSnapshot,
          new Date().toISOString(),
          workflows.workflowOrigin(recordId),
        );
        void debuggerService
          .observeEvents(INCIDENT_ORIGINS.workflow(recordId), report.events, report.settled)
          .catch(devTelemetry().swallowed("gateway.workflow_incidents"));
      })().catch(devTelemetry().swallowed("gateway.workflow_alerts"));
    }),
    workflows.subscribeRecordProblems((recordId, problem) => {
      void alerts
        .syncSource(
          ALERT_PREFIXES.workflowRecordPrefix(recordId),
          collectWorkflowRecordAlerts(
            recordId,
            workflows.workflowName(recordId) ?? "Workflow",
            problem?.issue ?? null,
          ),
        )
        .catch(devTelemetry().swallowed("gateway.workflow_record_alerts"));
    }),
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
    workflows.reset();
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
    (remote: boolean, expectedOrigin: () => string) =>
    (request: IncomingMessage, response: ServerResponse) => {
      if (preview?.owns(request.headers.host)) {
        // Preview origins are dispatched by exact Host before any
        // Code60 route and never through the LAN ingress.
        if (remote || lifecycle.closing) {
          response.writeHead(remote ? 403 : 503, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ error: "Preview is unavailable." }));
        } else preview.handle(request, response);
        return;
      }
      const origin = expectedOrigin();
      const scope = remote ? `lan:${lanGeneration}:${origin}` : "local";
      /** A LAN page's listener or activation changed since this request began. */
      const lanAccessChanged = () =>
        remote &&
        (webServer?.status().state !== "listening" || scope !== `lan:${lanGeneration}:${origin}`);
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
          remote &&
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
            respond(response, {
              version: CODE60_VERSION,
              requirePairing: remote || requirePairing,
              ...(!remote && devTelemetry().enabled ? { devTelemetry: true } : {}),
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
            if (remote) {
              const now = Date.now();
              while (pairAttempts.length && (pairAttempts[0] ?? 0) <= now - 60_000)
                pairAttempts.shift();
              if (pairAttempts.length >= 10) {
                respond(response, { error: "Too many pairing attempts. Wait one minute." }, 429);
                return;
              }
              pairAttempts.push(now);
            }
            const value = pairingRequestSchema.parse(await body(request));
            if (value.version !== CODE60_VERSION) {
              respond(
                response,
                { error: buildMismatchMessage(value.version, CODE60_VERSION) },
                409,
              );
              return;
            }
            const paired = sessions.pair(value.code, scope);
            // A LAN device that paired with a code is remembered, so its new tabs and a
            // restarted backend need no new code. The credential is only in this
            // reply's body.
            const device = remote
              ? await lanDevices
                  .remember(origin, request.headers["user-agent"])
                  .catch(devTelemetry().swallowed("gateway.lan_device_remember"))
              : undefined;
            if (device) sessions.bindDevice(paired.token, device.id);
            respond(response, device ? { ...paired, device: device.credential } : paired);
            return;
          }
          if (path === "/api/device" && request.method === "POST") {
            if (!remote) {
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
            if (lanAccessChanged()) throw connectionChangedError();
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
            respond(response, sessions.describe(session, scope));
            return;
          }
          if (path === "/api/control" && request.method === "POST") {
            if (lifecycle.controlTransferBlocked)
              throw new Error("Backend control is busy. Try again.");
            const endTransfer = lifecycle.beginChange("control-transfer");
            try {
              const previous = sessions.controlling ?? attachedController;
              if (previous && previous !== session) await detach(previous, session);
              const next = sessions.takeControl(session, scope);
              attachedController = session;
              if (previous && previous !== session) {
                send(previous, "control-lost");
                closeStream(previous, "end");
              }
              respond(response, next.session);
            } finally {
              endTransfer();
            }
            return;
          }
          sessions.assertController(session, generation, scope);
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
              if (lifecycle.connectionChanged || lanAccessChanged()) throw connectionChangedError();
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
              const timer = setTimeout(() => {
                if (!streams.has(session))
                  void detach(session).catch(devTelemetry().swallowed("gateway.detach"));
              }, 1500);
              timer.unref();
            });
            return;
          }
          const assertPage = () => {
            sessions.assertController(session, generation, scope);
            if (
              lanAccessChanged() ||
              lifecycle.connectionChanged ||
              typeof client !== "string" ||
              clients.get(session) !== client
            )
              throw connectionChangedError();
          };
          assertPage();
          if (request.method !== "POST") {
            respond(response, { error: "Unknown operation." }, 404);
            return;
          }
          if (path === "/api/interaction") {
            await interactions.answer(owner, interactionAnswerSchema.parse(await body(request)));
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
            return interactions.run(owner, () => operation(value.value, { remote, assertPage }));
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
    if (preview?.owns(request.headers.host) && !lifecycle.closing)
      preview.upgrade(request, socket, head);
    else socket.destroy();
  });
  async function quiesce() {
    lifecycle.quiesce();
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
        application.shutdown().finally(closeConnectors),
        workflows.close(),
      ])),
    ];
    if (results.some((result) => result.status === "rejected")) {
      lifecycle.resume();
      if (!lifecycle.closing) await heartbeat.resume();
      throw new Error("Some work could not be stopped. Ownership and evidence were retained.");
    }
  }
  async function stop() {
    stopped ??= (async () => {
      await quiesce();
      lifecycle.close();
      preview?.close();
      for (const dispose of disposers) dispose();
      escalations.stop();
      await heartbeat.stop();
      await debuggerService.stop();
      missionControl.stop();
      stopFactoryLoop();
      void factoryReviewer.stop();
      void factoryReviewer.stop();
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
    await application.restore({ prepareDefaultDatabase: true });
    // Mail that waited across the restart is looked at once the conversations are back.
    application.mailbox.start();
    // Messages between agents the mailbox refused before it started are posted now.
    void application.chats.agentMessages.requeue();
    resolveAppReady();
    await workflows
      .reconcileOnStartup()
      .catch(devTelemetry().swallowed("gateway.workflow_reconcile"));
    await debuggerService.start();
    escalations.start();
    settleQuestionMail();
    workflowAlerts.started();
    await heartbeat.start();
    missionControl.start();
    const factoryLoop = startFactoryLoop(async () => {
      await application.plugins.factoryTick(
        readOpenProjectPaths(),
        application.snapshot(true, true).databaseEpoch,
      );
      // A spec that just stopped in Needs attention goes to its Work Owner now.
      escalations.sweep();
    });
    stopFactoryLoop = factoryLoop.stop;
    // A person's play or Pull now acts at once, not at the loop's next interval.
    application.plugins.attachFactoryWake(factoryLoop.wake);
    await webServer.start(options.container ? false : (settings?.webServerEnabled ?? false));
    void pruneDeadLiveSockets(dirname(root)).catch(
      devTelemetry().swallowed("gateway.prune_live_sockets"),
    );
    return {
      origin,
      application,
      scheduler,
      stop,
      proof: () => sessions.proof(),
      get requirePairing() {
        return requirePairing;
      },
    };
  } catch (error) {
    for (const dispose of disposers) dispose();
    escalations.stop();
    await heartbeat.stop().catch(() => {});
    await debuggerService.stop().catch(() => {});
    missionControl.stop();
    stopFactoryLoop();
    void factoryReviewer.stop();
    healthCheck.dispose();
    resolveAppReady();
    await Promise.allSettled([scheduler?.stop()]);
    await Promise.allSettled([
      webServer?.close(),
      application.shutdown().finally(closeConnectors),
      workflows.close(),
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
    | "status"
    | "shutdown"
    | "pairing"
    | "roots"
    | "prepare-database"
    | "usage"
    | "heartbeat"
    | "attention",
  value?:
    | { requirePairing: boolean }
    | RootsManagementRequest
    | { query?: unknown; includeTurns?: boolean; turnLimit?: number }
    | { action: string; mode?: string },
) {
  const sendsBody =
    action === "pairing" || action === "roots" || action === "usage" || action === "heartbeat";
  return requestBackendManagement(env, BACKEND_PROTOCOL_VERSION, action, {
    ...(sendsBody ? { body: value ?? null } : {}),
    timeoutMs: ["shutdown", "heartbeat"].includes(action) ? 90_000 : 5000,
  });
}
