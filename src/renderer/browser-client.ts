import {
  type ApplicationClient,
  type BrowserSession,
  buildMismatchMessage,
  connectionStatusSchema,
  GATEWAY_LIMITS,
  type GatewayFrame,
  lanDeviceForgottenMessage,
  type OperationInput,
  type OperationName,
  type OperationReceiptAnswer,
  type OperationResult,
  parseWebLink,
} from "../bridge/index.js";
import { randomId } from "./browser-platform.js";
import { rendererTelemetry } from "./dev-telemetry.js";
import { genericErrorMessage, UnknownOutcomeError } from "./error-message.js";
import { internetRequest, internetStream } from "./internet-stream.js";
import { PAGE_VERSION } from "./page-version.js";
import { readOnlyMessage } from "./read-only-window.js";

declare global {
  interface Window {
    code60: ApplicationClient;
  }
}

const sessionKey = "code60.browserSession.v1";
function savedBrowserSession(): BrowserSession | null {
  try {
    return JSON.parse(sessionStorage.getItem(sessionKey) ?? "null") as BrowserSession | null;
  } catch {
    return null;
  }
}
/** The saved session, kept only when the backend that issued it ran this page's version. */
export function resumableSession(): BrowserSession | null {
  const saved = savedBrowserSession();
  return saved && !otherBuild(saved.version) ? saved : null;
}
export function saveBrowserSession(session: BrowserSession | null) {
  if (session) sessionStorage.setItem(sessionKey, JSON.stringify(session));
  else sessionStorage.removeItem(sessionKey);
}
/** Shown when the backend cannot be reached; the header's connection status covers it. */
export const backendConnectionMessage = "Connection lost. The action may not have finished.";
const stoppingMessage = "Backend is stopping.";

const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** Whether a reported failure is only the lost connection, which needs no separate error. */
export const isConnectionLoss = (message: string) =>
  message === backendConnectionMessage || message === stoppingMessage;

export const verificationMessage =
  "Email verification is required. Reload this page to sign in again. If the problem continues, open the Desktop link in a regular browser with cookies enabled.";
const temporaryLink = () =>
  typeof location !== "undefined" &&
  location.protocol === "https:" &&
  location.hostname.endsWith(".trycloudflare.com");
export async function browserRequest<T>(
  path: string,
  session: BrowserSession | null,
  value?: unknown,
  withCookies = false,
  signal?: AbortSignal,
): Promise<T> {
  const body = value === undefined ? undefined : JSON.stringify(value);
  if (
    body &&
    typeof value === "object" &&
    value &&
    "operation" in value &&
    value.operation === "orchestration-chat" &&
    new TextEncoder().encode(body).length > GATEWAY_LIMITS.requestBytes
  )
    throw new Error(
      "Message too large. Shorten the message or remove an attachment and try again.",
    );
  const online = temporaryLink();
  const pairing =
    online && (path === "/api/connection" || path === "/api/pair" || path === "/api/control");
  const recovery =
    "Reload the Desktop link in this tab. If the key was already used, generate a new one on Desktop.";
  const send = async () => {
    if (online && typeof window !== "undefined") {
      const reply = await internetRequest(path, session, value, signal);
      if (reply) return reply;
      if (body !== undefined) {
        // A failed upgrade alone says nothing about email verification.
        // Check the public challenge without forwarding the action or key.
        const check = await fetch("/api/connection", {
          ...(signal ? { signal } : {}),
          mode: "same-origin",
          credentials: "same-origin",
          redirect: "manual",
          cache: "no-store",
        });
        if (check.type === "opaqueredirect" || check.status === 401) return check;
        throw Error(backendConnectionMessage);
      }
    }
    return fetch(path, {
      ...(signal ? { signal } : {}),
      method: value === undefined ? "GET" : "POST",
      mode: "same-origin",
      credentials: session?.server || withCookies || online ? "same-origin" : "omit",
      redirect: online ? "manual" : "error",
      cache: "no-store",
      headers: {
        ...(value === undefined ? {} : { "Content-Type": "application/json" }),
        ...(session
          ? {
              "X-Code60-Session": session.token,
              "X-Code60-Generation": String(session.generation),
              ...(session.clientId ? { "X-Code60-Client": session.clientId } : {}),
            }
          : {}),
      },
      ...(body === undefined ? {} : { body }),
    });
  };
  const response = await send().catch(() => {
    if (pairing) throw Error("Could not reach Desktop. " + recovery);
    throw new Error(backendConnectionMessage);
  });
  // Never forward credentials or replay a mutation through the login page.
  if (online && (response.type === "opaqueredirect" || response.status === 401))
    throw Error(verificationMessage);
  const unreadable = Symbol("unreadable");
  const result = await response.json().catch(() => unreadable);
  // A proxy can return HTML or plain text. Never display its contents or
  // imply a one-time key was rejected when the gateway did not say so.
  if (pairing && (result === unreadable || (!response.ok && typeof result?.error !== "string")))
    throw Error(`Could not confirm the Desktop connection (HTTP ${response.status}). ${recovery}`);
  if (
    ((session?.server || online) && response.status >= 500) ||
    (response.ok && result === unreadable)
  )
    throw new Error(backendConnectionMessage);
  if (!response.ok)
    throw new Error(typeof result?.error === "string" ? result.error : genericErrorMessage);
  return result as T;
}
/** Arguments after the operation name: omittable when the operation accepts no value. */
type OperationArgs<K extends OperationName> = [undefined] extends [OperationInput<K>]
  ? [input?: OperationInput<K>]
  : [input: OperationInput<K>];

/** Posts one typed application operation; names, values and results follow `OPERATIONS`. */
export const operationRequest = <K extends OperationName>(
  session: BrowserSession | null,
  operation: K,
  ...[value]: OperationArgs<K>
): Promise<OperationResult<K>> =>
  browserRequest<OperationResult<K>>("/api/operation", session, {
    id: randomId(),
    operation,
    value,
  });
/** Shown when a lost response is confirmed to belong to a request the backend never ran. */
export const notRunMessage = "Connection lost. The action did not run. Try again.";
const reconcileDelays = [0, 250, 500, 1000, 2000, 4000];
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Posts an operation whose lost response must never pass for a refusal. When the connection
 * drops, the backend is asked, by the same request ID, how the request ended: the original
 * result, its refusal, or proof it never ran (the backend then fences that ID). Only when no
 * answer is possible does it throw `UnknownOutcomeError`. Only for operations that keep receipts.
 */
export async function reconciledOperationRequest<K extends OperationName>(
  session: BrowserSession | null,
  operation: K,
  value: OperationInput<K>,
  wait: (ms: number) => Promise<void> = pause,
): Promise<OperationResult<K>> {
  const id = randomId();
  try {
    return await browserRequest<OperationResult<K>>("/api/operation", session, {
      id,
      operation,
      value,
    });
  } catch (cause) {
    if (!(cause instanceof Error) || cause.message !== backendConnectionMessage) throw cause;
  }
  for (const delay of reconcileDelays) {
    await wait(delay);
    let answer: OperationReceiptAnswer;
    try {
      answer = await browserRequest<OperationReceiptAnswer>("/api/operation-receipt", session, {
        id,
      });
    } catch (cause) {
      // Unreachable again: ask later. Any other refusal (a new session or controller) means
      // this page can no longer learn the outcome.
      if (cause instanceof Error && isConnectionLoss(cause.message)) continue;
      break;
    }
    if (answer.status === "done") return answer.result as OperationResult<K>;
    if (answer.status === "failed") throw new Error(answer.error);
    if (answer.status === "missing") throw new Error(notRunMessage);
  }
  throw new UnknownOutcomeError();
}
export function normalizePairingInput(raw: string, lan: boolean): string {
  const compact = raw.replace(/\s+/g, "");
  if (!lan) return compact.toLowerCase();
  const digits = compact.replaceAll("-", "");
  if (/^\d{4,6}$/.test(digits)) return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  if (/^\d{0,3}-?$/.test(compact)) return compact;
  return compact;
}

export function validatePairingCode(
  raw: string,
  lan: boolean,
  complete = false,
  internet = false,
): string | null {
  const compact = raw.replace(/\s+/g, "");
  if (!compact) return null;
  if (lan) {
    const digits = compact.replaceAll("-", "");
    if (/[^0-9]/.test(digits)) return "Enter a 6-digit pairing code (for example, 123-456).";
    if (digits.length > 6 || (complete && digits.length !== 6))
      return "Enter all 6 digits (for example, 123-456).";
    return null;
  }
  if (internet)
    return /[^a-f0-9]/i.test(compact) || compact.length > 32 || (complete && compact.length !== 32)
      ? "Enter the full 32-character access key."
      : null;
  if (/[^a-f0-9]/i.test(compact)) return "Pairing codes use hexadecimal characters (0-9, a-f).";
  if (compact.length > 16 || (complete && compact.length !== 16))
    return "Enter the full 16-character pairing code.";
  return null;
}

/** Browser storage a remembered LAN device credential lives in; injectable for tests. */
type DeviceStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
/**
 * Origin-scoped persistent storage for this LAN device's credential. Never a URL,
 * cookie or session storage, and never sent anywhere but the body of `/api/device`.
 */
const lanDeviceKey = "code60.lanDevice.v1";
const deviceStorage = (): DeviceStorage | null => {
  try {
    return localStorage;
  } catch {
    return null;
  }
};
const deviceCredential = /^[a-f0-9]{64}$/;

export const resumeServerDevice = () =>
  browserRequest<BrowserSession | null>("/api/device", null, { version: PAGE_VERSION }, true);
export const pairBrowser = async (code: string, storage = deviceStorage(), remember?: boolean) => {
  const compact = code.replace(/\s+/g, "");
  const digits = compact.replaceAll("-", "");
  const normalized = /^\d{6}$/.test(digits)
    ? `${digits.slice(0, 3)}-${digits.slice(3)}`
    : compact.toLowerCase();
  const { device, ...session } = await browserRequest<BrowserSession>(
    "/api/pair",
    null,
    {
      code: normalized,
      ...(remember === undefined ? {} : { remember }),
      version: PAGE_VERSION,
    },
    remember !== undefined,
  );
  if (device && deviceCredential.test(device)) {
    try {
      storage?.setItem(lanDeviceKey, device);
    } catch {
      // Without persistent storage this tab still works; other tabs ask for a code.
    }
  }
  return session;
};
/**
 * A new tab session for a LAN device that paired before, or null when this browser has no
 * remembered device. A credential the backend no longer knows is removed, so the page asks for
 * a pairing code; any other failure is reported as it is.
 */
export async function resumeLanDevice(storage = deviceStorage()): Promise<BrowserSession | null> {
  let device: string | null = null;
  try {
    device = storage?.getItem(lanDeviceKey) ?? null;
  } catch {
    return null;
  }
  if (!device) return null;
  if (!deviceCredential.test(device)) {
    forgetLanDevice(storage);
    return null;
  }
  try {
    return await browserRequest<BrowserSession>("/api/device", null, {
      device,
      version: PAGE_VERSION,
    });
  } catch (cause) {
    if (!(cause instanceof Error) || cause.message !== lanDeviceForgottenMessage) throw cause;
    forgetLanDevice(storage);
    return null;
  }
}
function forgetLanDevice(storage: DeviceStorage | null) {
  try {
    storage?.removeItem(lanDeviceKey);
  } catch {
    // Nothing more to do: the backend refuses the credential anyway.
  }
}
/** The reload message when the backend runs another Code60 version than this page (VER-3.1.1). */
export const otherBuild = (backend: string | number): string | undefined =>
  backend === PAGE_VERSION ? undefined : buildMismatchMessage(PAGE_VERSION, backend);
/** The backend's pairing policy, refused when the backend runs another Code60 version. */
export async function connectionPolicy() {
  // The authenticated reverse proxy needs its same-origin cookie even before
  // we know whether this is a Server. Code60 still requires separate pairing.
  const policy = connectionStatusSchema.parse(
    await browserRequest("/api/connection", null, undefined, true),
  );
  const mismatch = otherBuild(policy.version);
  if (mismatch) throw new Error(mismatch);
  return policy;
}
export const pairByEmail = () =>
  browserRequest<BrowserSession | null>("/api/email-pair", null, { version: PAGE_VERSION });
export const connectBrowser = () =>
  browserRequest<BrowserSession>("/api/connect", null, { version: PAGE_VERSION });

class BrowserEvents {
  private readonly listeners = new Map<string, Set<(value: unknown) => void>>();
  on<T>(event: string, listener: (value: T) => void) {
    const entry = (value: unknown) => listener(value as T);
    const listeners = this.listeners.get(event) ?? new Set();
    this.listeners.set(event, listeners);
    listeners.add(entry);
    return () => {
      listeners.delete(entry);
    };
  }
  emit(event: string, value?: unknown) {
    for (const listener of this.listeners.get(event) ?? []) listener(value);
  }
}

export function createBrowserClient(
  session: BrowserSession,
  onFrame: (frame: GatewayFrame) => void,
  requestWebLink: (url: string) => Promise<boolean>,
) {
  session.clientId = randomId();
  let ready!: () => void;
  const connected = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const events = new BrowserEvents();
  const abort = new AbortController();
  let frozen = false;
  const online = temporaryLink();
  const remote = Boolean(session.server) || online;
  let offline = remote;
  const blocked = () =>
    frozen
      ? readOnlyMessage
      : offline
        ? "Disconnected. Wait for Code60 to refresh before making changes."
        : undefined;
  const call = <K extends OperationName>(operation: K, ...input: OperationArgs<K>) =>
    blocked()
      ? Promise.reject(new Error(blocked()))
      : rendererTelemetry.operation(operation, operationRequest(session, operation, ...input));
  rendererTelemetry.setTransport((records) =>
    operationRequest(session, "dev-telemetry-ingest", { records }),
  );
  const api: ApplicationClient = {
    mcpRecovery: (request) => call("mcp-recovery", request),
    mcpRuntime: (request) => call("mcp-runtime", request),
    mcpAuthentication: (request) => call("mcp-authentication", request),
    mcpReadText: (request) => call("mcp-read-text", request),
    mcpSaveText: (request) => call("mcp-save-text", request),
    mcpBackups: (request) => call("mcp-backups", request),
    mcpPreviewBackup: (request) => call("mcp-preview-backup", request),
    mcpRestore: (request) => call("mcp-restore", request),
    mcpPreviewReset: (request) => call("mcp-preview-reset", request),
    mcpReset: (request) => call("mcp-reset", request),
    mcpTargets: () => call("mcp-targets"),
    mcpRead: (target) => call("mcp-read", target),
    mcpSave: (request) => call("mcp-save", request),
    mcpPreviewMove: (request) => call("mcp-preview-move", request),
    mcpMove: (request) => call("mcp-move", request),
    onMcpChanged: (listener) => events.on("mcp-changed", listener),

    webServerStatus: () => call("web-server-status"),
    setWebServerEnabled: (request) => call("web-server-enabled", request),
    decideDesktopRequest: (decision) => call("internet-approval", decision),
    setInternetAccess: (request) => call("internet-access", request),
    createWebServerCode: (target) => call("web-server-code", target),
    lanDevices: () => call("web-server-devices"),
    forgetLanDevices: (request) => call("web-server-forget", request),
    previewPorts: () => call("preview-ports"),
    modelDefault: (request) => call("model-default", request),
    setCodeModeOff: (request) => call("code-mode-off", request),
    openRouterKey: (request) => call("openrouter-key", request),
    github: (request) => call("github-connection", request),
    githubOverview: (request) => call("github-overview", request),
    githubRepositories: () => call("github-repositories"),
    githubProjects: (request) => call("github-projects", request),
    githubWrite: (request) => call("github-write", request),
    customAgent: (request) => call("custom-agent", request),
    archiveList: () => call("archive-list"),
    archiveRestore: (request) => call("archive-restore", request),
    archiveDelete: (request) => call("archive-delete", request),
    automation: (request) => call("automation", request),
    onAutomationChanged: (listener) => {
      return events.on("automation-changed", listener);
    },
    openTerminal: (request) => call("terminal-open", request),
    writeTerminal: (request) => call("terminal-write", request),
    resizeTerminal: (request) => call("terminal-resize", request),
    closeTerminal: (request) => call("terminal-close", request),
    listTerminals: () => call("terminal-list"),
    onTerminalEvent: (listener) => events.on("terminal-event", listener),
    onTerminalsChanged: (listener) => events.on("terminals-changed", listener),
    healthCheck: (request) => call("health-check", request),
    onHealthChanged: (listener) => events.on("health-changed", listener),
    alerts: (request) => call("alerts", request),
    onAlertsChanged: (listener) => events.on("alerts-changed", listener),
    heartbeat: (request) => call("heartbeat", request),
    onHeartbeatChanged: (listener) => events.on("heartbeat-changed", listener),
    debugger: (request) => call("debugger", request),
    onDebuggerChanged: (listener) => events.on("debugger-changed", listener),
    usageReport: (query) => call("usage-report", query ?? {}),
    usageTurns: (query) => call("usage-turns", query ?? {}),
    usageExport: (request) => call("usage-export", request),
    usageClear: () => call("usage-clear", { confirm: true }),
    onUsageChanged: (listener) => events.on("usage-changed", listener),
    headerMetrics: () => call("header-metrics"),
    workerSlots: () => call("worker-slots"),
    missionControlSnapshot: (query) => call("mission-control-snapshot", query ?? {}),
    memorySnapshot: () => call("memory-snapshot"),
    browseMemories: (request) => call("memory-browse", request),
    readMailbox: (request) => call("mailbox-read", request),
    memoryDetail: (request) => call("memory-detail", request),
    memoryAction: (request) => call("memory-action", request),
    onMemoryChanged: (listener) => {
      return events.on("memory-changed", listener);
    },
    codebaseIndexOverview: () => call("codebase-index-overview"),
    codebaseIndexReindex: (request) => call("codebase-index-reindex", request),
    codebaseIndexAdd: () => call("codebase-index-add"),
    codebaseIndexRemove: (request) => call("codebase-index-remove", request),
    codebaseIndexSearch: (request) => call("codebase-index-search", request),
    onCodebaseIndexChanged: (listener) => events.on("codebase-index-changed", listener),
    openWebLink: async (request) => requestWebLink(parseWebLink(request).url),
    queryLogs: (request) => call("logs-query", request),
    logDetail: (request) => call("logs-detail", request),
    clearLogs: (request) => call("logs-clear", request),
    onLogsChanged: (listener) => {
      return events.on("logs-changed", listener);
    },
    checkGit: (request) => call("git-check", request),
    beginGitSetup: (request) => call("git-begin", request),
    previewGitSetupFile: (request) => call("git-file", request),
    initializeGit: (request) => call("git-initialize", request),
    commitGitSetup: (request) => call("git-commit", request),
    cancelGitSetup: (request) => call("git-cancel", request),
    readRelayMessage: (request) => call("relay-message", request),
    readRelayHistory: (request) => call("relay-history", request),
    relayReview: (request) => call("relay-review", request),
    readReview: (request) => call("review-read", request),
    taskAction: (request) => call("task-action", request),
    reviewAction: (request) => call("review-action", request),
    captureReview: (request) => call("review-capture", request),
    readReviewFile: (request) => call("review-file", request),
    readDiff: (request) => call("diff-read", request),
    cancelDiff: (request) => call("diff-cancel", request),
    providerAction: (request) => call("provider-action", request),
    beginAgentSetup: (request) => call("setup-begin", request),
    attemptAgentSetup: (request) => call("setup-attempt", request),
    installProviderForSetup: (request) => call("setup-provider-install", request),
    loginProviderForSetup: (request) => call("setup-provider-login", request),
    readProviderSetup: (request) => call("setup-provider-read", request),
    submitProviderSetup: (request) => call("setup-provider-submit", request),
    cancelProviderSetup: (request) => call("setup-provider-cancel", request),
    installCodexForSetup: (request) => call("setup-codex-install", request),
    loginCodexForSetup: (request) => call("setup-codex-login", request),
    readCodexSetup: (request) => call("setup-codex-read", request),
    cancelCodexSetup: (request) => call("setup-codex-cancel", request),
    cancelAgentSetup: (request) => call("setup-cancel", request),
    finishAgentSetup: (request) => call("setup-finish", request),
    abandonAgentSetup: (request) => call("setup-abandon", request),
    searchProjects: (request) => call("project-search", request),
    searchProjectsPage: (request) => call("project-search-page", request),
    cancelProjectSearch: (request) => call("project-search-cancel", request),
    openSearchSource: (request) => call("project-search-open", request),
    summarizeSearch: (request) => call("search-summary", request),
    cancelSearchSummary: (requestId) => call("search-summary-cancel", requestId),
    deliveredText: (sha256) => call("delivered-text", sha256),
    readShownImage: (sha256) => call("shown-image", sha256),
    claimCampaignHome: (claim) => call("campaign-home-claim", claim),
    // A lost reply to an accepted chat action must not read as a refusal: the draft would be
    // restored for a resend, or content taken out of the queue would be lost.
    orchestrationChatAction: (request) =>
      blocked()
        ? Promise.reject(new Error(blocked()))
        : rendererTelemetry.operation(
            "orchestration-chat",
            reconciledOperationRequest(session, "orchestration-chat", request),
          ),
    snapshot: () => call("snapshot"),
    appSummary: () => call("snapshot-summary"),
    subscribeDetails: (request) => call("detail-subscribe", request),
    readDetails: (request) => call("detail-read", request),
    setRelayFileContext: (request) => call("relay-files", request),
    knowledgeRenderer: () => call("knowledge-renderer"),
    reportKnowledge: (request) => call("knowledge-report", request),
    unsubscribeDetails: (request) => call("detail-unsubscribe", request),
    onDetails: (listener) => {
      return events.on("detail", listener);
    },
    connectDatabase: (request, databaseEpoch) => call("database", { request, databaseEpoch }),
    chooseFolder: (databaseEpoch) => call("folder", { request: undefined, databaseEpoch }),
    openProject: (request, databaseEpoch) => call("project", { request, databaseEpoch }),
    projectAction: (request) => call("project-action", request),
    removeProject: (request, databaseEpoch) => call("project-remove", { request, databaseEpoch }),
    clearProjects: (databaseEpoch) => call("project-clear", { request: undefined, databaseEpoch }),
    setFileContext: (context) => call("files", context),
    openWithApps: (request) => call("open-with-apps", request),
    openWith: (request) => call("open-with", request),
    htmlPreview: (request) => call("html-preview", request),
    poll: (keys, identity) =>
      call("poll", {
        keys,
        projectId: identity?.projectId,
        databaseEpoch: identity?.databaseEpoch,
      }),
    setPollSettings: (settings) => call("poll-settings", settings),
    setPollingPaused: (paused) => call("poll-paused", paused),
    setVisibility: (visibility) => call("visibility", visibility),
    setOrchestrationAutoApproval: (enabled) => call("orchestration-auto-approval", enabled),
    setGithubAutoApproval: (enabled) => call("github-auto-approval", enabled),
    readGlobalRules: () => call("global-rules-read"),
    saveGlobalRules: (rules) => call("global-rules-save", rules),
    readKeybindings: () => call("keybindings-read"),
    saveKeybindings: (keymap) => call("keybindings-save", keymap),
    setOrchestrationProvider: (provider) => call("orchestration-provider", provider),
    testOrchestrationProvider: () => call("orchestration-test"),
    cancelOrchestrationTest: () => call("orchestration-test-cancel"),
    start: (request) => call("start", request),
    savePromptTemplate: (request, databaseEpoch) => call("prompt-save", { request, databaseEpoch }),
    saveCommand: (request, databaseEpoch) => call("command-save", { request, databaseEpoch }),
    deleteCommand: (request, databaseEpoch) => call("command-delete", { request, databaseEpoch }),
    pluginCall: (plugin, method, input) => call("plugin-call", { plugin, method, input }) as never,
    resetPromptTemplate: (request, databaseEpoch) =>
      call("prompt-reset", { request, databaseEpoch }),
    action: (action) => call("action", action),
    stopAll: () => call("stop-all"),
    subscribe: (listener) => {
      return events.on("update", listener);
    },
  };
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retry = 250;
  let sequence = 0;
  /**
   * Whether the backend answered and no longer knows this session, as after a restart. Every
   * gateway error is a 400, so the stream's refusal alone cannot say; an unreachable backend is
   * not a forgotten session, and the stream keeps retrying.
   */
  const forgotten = async () => {
    try {
      const current = await browserRequest<BrowserSession>(
        "/api/session",
        session,
        undefined,
        false,
        remote ? AbortSignal.timeout(15_000) : undefined,
      );
      // A Server tab may have missed a takeover while its proxy was down. Bootstrap
      // again to learn its new authority instead of retrying a stale generation.
      return Boolean(
        remote &&
          (current.controlling !== session.controlling ||
            current.generation !== session.generation),
      );
    } catch (cause) {
      if (online && errorText(cause) === verificationMessage) return "verify";
      return !abort.signal.aborted && !isConnectionLoss(errorText(cause));
    }
  };
  const stream = async () => {
    let refused = false;
    const attempt = new AbortController();
    const interrupt = () => attempt.abort();
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const resetWatchdog = () => {
      if (!remote) return;
      clearTimeout(watchdog);
      // Three missed 15-second gateway heartbeats also cover half-open proxy sockets.
      watchdog = setTimeout(interrupt, 45_000);
    };
    if (remote) window.addEventListener("offline", interrupt);
    resetWatchdog();
    try {
      const signal = remote ? AbortSignal.any([abort.signal, attempt.signal]) : abort.signal;
      const response = online
        ? internetStream(session, signal)
        : await fetch("/api/events", {
            mode: "same-origin",
            credentials: session.server ? "same-origin" : "omit",
            redirect: "error",
            cache: "no-store",
            headers: {
              "X-Code60-Session": session.token,
              "X-Code60-Generation": String(session.generation),
              ...(session.clientId ? { "X-Code60-Client": session.clientId } : {}),
              // This page rebuilds run lists from patches; without it frames stay complete.
              "X-Code60-Run-Deltas": "1",
            },
            signal,
          });
      if (!response.ok || !response.body) {
        refused = !response.ok;
        throw new Error("Connection lost. Pair again if the backend restarted.");
      }
      const reader = response.body.getReader();
      // A bad frame, an oversized stream or a throwing handler ends this attempt; cancel the
      // reader so its connection closes before the next attempt opens another.
      try {
        const decoder = new TextDecoder();
        let buffer = "";
        retry = 250;
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          resetWatchdog();
          buffer += decoder.decode(chunk.value, { stream: true });
          if (buffer.length > GATEWAY_LIMITS.streamBytes)
            throw new Error("Event stream exceeded its limit.");
          for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
            const line = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            if (!line.startsWith("data: ")) continue;
            const frame = JSON.parse(line.slice(6)) as GatewayFrame;
            if (remote && frame.event === "resync") {
              // Do not admit new actions until the current controller has refreshed its state.
              const snapshot = await browserRequest<OperationResult<"snapshot-summary">>(
                "/api/operation",
                session,
                { operation: "snapshot-summary", id: randomId() },
                false,
                signal,
              );
              if (abort.signal.aborted) return;
              if (attempt.signal.aborted) throw Error(backendConnectionMessage);
              events.emit("update", snapshot);
              offline = false;
              void api
                .alerts?.({ action: "list" })
                .then((value) => events.emit("alerts-changed", value))
                .catch(() => {});
            } else if (frame.event === "resync" || (sequence && frame.sequence !== sequence + 1)) {
              void api
                .appSummary?.()
                .then((snapshot) => events.emit("update", snapshot))
                .catch(() => {});
              void api
                .alerts?.({ action: "list" })
                .then((snapshot) => events.emit("alerts-changed", snapshot))
                .catch(() => {});
            }
            if (frame.event === "resync") ready();
            sequence = frame.sequence;
            events.emit(frame.event, frame.value);
            onFrame(frame);
          }
        }
      } finally {
        void reader.cancel().catch(() => {});
      }
    } catch {
      // A failed read and a clean EOF from a proxy both lose the live connection.
    } finally {
      clearTimeout(watchdog);
      if (remote) window.removeEventListener("offline", interrupt);
    }
    if (!abort.signal.aborted) {
      offline = remote;
      onFrame({ sequence, event: "disconnected" });
    }
    // A restarted backend forgets every session; retrying the old one would never connect.
    // The page drops it and connects again, or asks to pair when pairing is required.
    const reset = (refused || online) && !abort.signal.aborted && (await forgotten());
    if (reset && !abort.signal.aborted) {
      onFrame({ sequence, event: reset === "verify" ? "verify-email" : "session-reset" });
      return;
    }
    if (!abort.signal.aborted) {
      retryTimer = setTimeout(() => void stream(), retry);
      retry = Math.min(5000, retry * 2);
    }
  };
  window.code60 = api;
  void stream();
  return {
    api,
    ready: connected,
    stop() {
      abort.abort();
      clearTimeout(retryTimer);
    },
    /**
     * Keeps this client's page on screen after another window took control: its event stream
     * stops, and every later call fails here without reaching the backend.
     */
    freeze() {
      frozen = true;
      abort.abort();
      clearTimeout(retryTimer);
    },
  };
}
