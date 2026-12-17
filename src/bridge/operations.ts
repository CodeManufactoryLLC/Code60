/**
 * The single typed table of human browser operations posted to `/api/operation`.
 *
 * Each entry names an operation, the parser the gateway runs on its raw value, the
 * value the browser sends, the result it resolves with, and its receipt policy. The
 * gateway's handlers (`OperationHandlers`) and the browser client's `call` are both
 * checked against this table, so a missing handler, a misspelled name or a mismatched
 * argument or result type is a compile error instead of a runtime failure.
 *
 * Adding an operation: add an entry here, implement it in `gateway/operations.ts` (or the
 * gateway's server-owned operations), and map an `ApplicationClient` method to it in
 * `renderer/browser-client.ts`. Names and wire values must stay stable: they are the
 * browser/backend protocol.
 *
 * Parsers defined in the body of `./index.js` are wrapped in arrows: `./index.js`
 * re-exports this module, so reading those bindings while this table is built would hit
 * them before they are initialized. Parsers from other modules (including those `./index.js`
 * only re-exports) are referenced directly.
 */
import {
  mcpBackupSchema,
  mcpMovePreviewSchema,
  mcpMoveSchema,
  mcpRecoveryRequestSchema,
  mcpResetPreviewSchema,
  mcpResetSchema,
  mcpRestoreSchema,
  mcpSaveSchema,
  mcpSaveTextSchema,
  mcpTargetSchema,
  type ProjectSearchOpenRequest,
  type ProjectSearchPageRequest,
  parseCodexSetupIdentity,
  parseGlobalRules,
  parseMcpManagement,
  parseProviderSetupIdentity,
  parseProviderSetupStart,
  parseProviderSetupSubmission,
  parseUserKeymap,
} from "../contracts/index.js";
import {
  parseOpenRouterKeyAction,
  parseProviderAction,
  parseSetupAttempt,
  parseSetupBegin,
  parseSetupSession,
} from "./agent-setup.js";
import { parseAlertRequest } from "./alerts.js";
import { parseCloneCode60Request } from "./clone-code60.js";
import { parseCodeModeOffAction } from "./code-mode-settings.js";
import { parseDatabaseWrite } from "./database.js";
import { parseDebugRequest } from "./debugger.js";
import { parseDecisionCancel, parseDecisionRequest } from "./decision.js";
import { parseDetailIdentity, parseDetailRequest } from "./details.js";
import { parseDevTelemetryIngest } from "./dev-telemetry.js";
import {
  parseGitProject,
  parseGitSetupCommit,
  parseGitSetupFile,
  parseGitSetupIdentity,
} from "./git-setup.js";
import {
  parseGithubConnectionAction,
  parseGithubIssueRequest,
  parseGithubOverviewRequest,
  parseGithubProjectsRequest,
  parseGithubWriteRequest,
} from "./github.js";
import { parseHealthCheckRequest } from "./health-check.js";
import { parseHeartbeatRequest } from "./heartbeat.js";
import type * as Bridge from "./index.js";
import {
  parseAction,
  parseBoolean,
  parseCodebaseRepoKeyRequest,
  parseCodebaseUiSearchRequest,
  parseConfigurationId,
  parseDatabaseMode,
  parseDeleteCommand,
  parseDeliveredText,
  parseDiffIdentity,
  parseDiffRequest,
  parseFileContext,
  parseMemoryExtraction,
  parseMemoryRequestId,
  parseOrchestrationChatAction,
  parseOrchestrationProvider,
  parsePollRequest,
  parsePollSettings,
  parsePollVisibility,
  parseProjectPath,
  parsePromptTemplateId,
  parseSaveCommand,
  parseSaveConfiguration,
  parseSavePromptTemplate,
  parseSearchSummary,
  parseSearchSummaryRequestId,
  parseStart,
} from "./index.js";
import { parseLogClear, parseLogDetail, parseLogQuery } from "./logs.js";
import { parseMemoryAction, parseMemoryBrowse, parseMemoryDetail } from "./memory.js";
import { parseMissionControlQuery } from "./mission-control.js";
import { parseModelDefaultAction } from "./model-defaults.js";
import { parsePlanAction, parsePlanRead } from "./plans.js";
import { type PluginCall, parsePluginCall, parsePluginEnabled } from "./plugins/index.js";
import { parseProjectAction } from "./projects.js";
import { parseRagCancel, parseRagIdentity, parseRagQuery } from "./rag.js";
import { parseReviewAction, parseReviewFileRead, parseReviewRead } from "./reviews.js";
import { parseTaskAction } from "./tasks.js";
import {
  parseTerminalClose,
  parseTerminalOpen,
  parseTerminalResize,
  parseTerminalWrite,
} from "./terminal.js";
import {
  parseUsageClearRequest,
  parseUsageExportRequest,
  parseUsageReportQuery,
  parseUsageTurnsQuery,
} from "./usage.js";
import { parseWebLink } from "./web-links.js";

declare const types: unique symbol;

/** One operation: how the gateway parses it, and its type-only wire contract. */
export interface Operation<Argument, Input, Result> {
  /** Runs on the raw request value inside the gateway before the handler. */
  readonly parse: (value: unknown) => Argument;
  /** False excludes the operation from request-ID receipt replay (private progress). */
  readonly replay: boolean;
  /** Type-only; never present at runtime. */
  readonly [types]?: { readonly input: Input; readonly result: Result };
}

interface OperationBuilder<Argument, Input, Result> extends Operation<Argument, Input, Result> {
  /** Overrides the browser-sent type when it differs from the parsed one (defaults, transforms). */
  accepts<Next>(): OperationBuilder<Argument, Next, Result>;
  /** Never replay this operation's result for a reused request ID. */
  noReplay(): OperationBuilder<Argument, Input, Result>;
}

function build<Argument, Input, Result>(
  parse: (value: unknown) => Argument,
  replay: boolean,
): OperationBuilder<Argument, Input, Result> {
  return {
    parse,
    replay,
    accepts: <Next>() => build<Argument, Next, Result>(parse, replay),
    noReplay: () => build<Argument, Input, Result>(parse, false),
  };
}

/** Starts an operation from the parser its gateway handler receives the output of. */
function op<Argument>(parse: (value: unknown) => Argument) {
  return {
    returns: <Result>() => build<Argument, Argument, Result>(parse, true),
  };
}

/** No value accepted: anything but `undefined` (or also `null` when allowed) is rejected. */
function none(message: string, { allowNull = false } = {}) {
  return (value: unknown): undefined => {
    if (allowNull ? value != null : value !== undefined) throw new Error(message);
    return undefined;
  };
}

/** The raw value is ignored entirely, as these operations always have. */
const ignore = (_value: unknown): undefined => undefined;

/** The raw value reaches a handler that validates it itself. */
const unchecked = (value: unknown): unknown => value;

/** Browser-sent envelope of a database-scoped write. */
type EpochWrite<Request> = { request: Request; databaseEpoch?: number | undefined };

/** `{ request, databaseEpoch }` writes: the envelope is checked first, then the request. */
function withEpoch<Request>(parse: (value: unknown) => Request) {
  return (value: unknown) => {
    const { request, databaseEpoch } = parseDatabaseWrite(value);
    return { request: parse(request), databaseEpoch };
  };
}

const mcp =
  <T>(schema: Parameters<typeof parseMcpManagement<T>>[0]) =>
  (value: unknown) =>
    parseMcpManagement(schema, value);

export const OPERATIONS = {
  // Telemetry, alerts and usage
  "mission-control-snapshot": op(parseMissionControlQuery)
    .returns<Bridge.MissionControlSnapshot>()
    .accepts<Bridge.MissionControlQuery>(),
  alerts: op(parseAlertRequest).returns<Bridge.AlertSnapshot>(),
  "usage-report": op(parseUsageReportQuery)
    .returns<Bridge.UsageReport>()
    .accepts<Bridge.UsageReportQuery>(),
  "usage-turns": op(parseUsageTurnsQuery)
    .returns<Bridge.UsageTurnPage>()
    .accepts<Bridge.UsageTurnsQuery>(),
  "usage-export": op(parseUsageExportRequest).returns<Bridge.UsageExportResult>(),
  "usage-clear": op(parseUsageClearRequest).returns<{ cleared: boolean; deleted: number }>(),
  "health-check": op(parseHealthCheckRequest).returns<Bridge.HealthSnapshot>(),
  heartbeat: op(parseHeartbeatRequest).returns<Bridge.HeartbeatSnapshot>(),
  debugger: op(parseDebugRequest).returns<Bridge.DebugSnapshot>(),

  // MCP management
  "mcp-recovery": op(mcp(mcpRecoveryRequestSchema)).returns<Bridge.McpRecoveryResponse>(),
  "mcp-runtime": op(unchecked)
    .returns<Bridge.McpRuntimeResponse>()
    .accepts<Bridge.McpRuntimeRequest>(),
  "mcp-authentication": op(unchecked)
    .returns<Bridge.McpAuthenticationResponse>()
    .accepts<Bridge.McpAuthenticationRequest>()
    .noReplay(),
  "mcp-read-text": op(mcp(mcpTargetSchema)).returns<Bridge.McpTextRead>(),
  "mcp-save-text": op(mcp(mcpSaveTextSchema)).returns<Bridge.McpManagementResult>(),
  "mcp-backups": op(mcp(mcpTargetSchema)).returns<Bridge.McpBackupEntry[]>(),
  "mcp-preview-backup": op(mcp(mcpBackupSchema)).returns<Bridge.McpBackupPreview>(),
  "mcp-restore": op(mcp(mcpRestoreSchema)).returns<Bridge.McpManagementResult>(),
  "mcp-preview-reset": op(mcp(mcpResetPreviewSchema)).returns<Bridge.McpResetPreview>(),
  "mcp-reset": op(mcp(mcpResetSchema)).returns<Bridge.McpManagementResult>(),
  "mcp-targets": op(none("Invalid MCP management request.")).returns<Bridge.McpManagementTargets>(),
  "mcp-read": op(mcp(mcpTargetSchema)).returns<Bridge.McpManagementRead>(),
  "mcp-save": op(mcp(mcpSaveSchema)).returns<Bridge.McpManagementResult>(),
  "mcp-preview-move": op(mcp(mcpMovePreviewSchema)).returns<Bridge.McpMovePreview>(),
  "mcp-move": op(mcp(mcpMoveSchema)).returns<Bridge.McpManagementResult>(),

  // Workflows and automation (validated by their services)
  workflow: op(unchecked).returns<unknown>().accepts<Bridge.WorkflowRequest>(),
  automation: op(unchecked).returns<unknown>().accepts<Bridge.AutomationUiRequest>(),

  // Terminals
  "terminal-open": op(parseTerminalOpen).returns<Bridge.TerminalSessionInfo>(),
  "terminal-write": op(parseTerminalWrite).returns<void>().noReplay(),
  "terminal-resize": op(parseTerminalResize).returns<void>().noReplay(),
  "terminal-close": op(parseTerminalClose).returns<void>(),
  "terminal-list": op(none("Invalid terminal list request.")).returns<Bridge.TerminalSummary[]>(),

  // Providers, models and GitHub
  "model-default": op(parseModelDefaultAction).returns<void>(),
  "code-mode-off": op(parseCodeModeOffAction).returns<void>(),
  "openrouter-key": op(parseOpenRouterKeyAction).returns<Bridge.OpenRouterKeyState>(),
  "github-connection": op(parseGithubConnectionAction).returns<Bridge.GithubConnectionState>(),
  "github-overview": op(parseGithubOverviewRequest)
    .returns<Bridge.GithubOverview>()
    .accepts<Bridge.GithubOverviewRequest | undefined>(),
  "github-write": op(parseGithubWriteRequest).returns<Bridge.GithubWriteResult>(),
  "github-issue": op(parseGithubIssueRequest).returns<Bridge.GithubIssueText>(),
  "github-projects": op(parseGithubProjectsRequest).returns<Bridge.GithubProjects>(),
  "github-repositories": op(
    none("Invalid GitHub repositories request.", { allowNull: true }),
  ).returns<Bridge.GithubRepositories>(),
  "custom-agent": op(unchecked)
    .returns<Bridge.CustomAgentResponse>()
    .accepts<Bridge.CustomAgentRequest>(),

  // Diagnostic logs
  "logs-query": op(parseLogQuery).returns<Bridge.LogPage>(),
  "logs-detail": op(parseLogDetail).returns<Bridge.LogRecord | null>(),
  "logs-clear": op(parseLogClear).returns<boolean>(),

  // Snapshots, details and awareness
  snapshot: op(ignore).returns<Bridge.Snapshot>(),
  "snapshot-summary": op(ignore).returns<Bridge.Snapshot>(),
  "detail-subscribe": op(parseDetailRequest).returns<void>(),
  "detail-read": op(parseDetailRequest).returns<Bridge.DetailFrame>(),
  "detail-unsubscribe": op(parseDetailIdentity).returns<void>(),
  "relay-files": op(unchecked).returns<void>().accepts<Bridge.RelayFileContext>(),
  "knowledge-renderer": op(ignore).returns<string>(),
  "knowledge-report": op(unchecked).returns<void>().accepts<Bridge.KnowledgeReport>(),

  // Databases and projects
  database: op(withEpoch((value) => parseDatabaseMode(value))).returns<boolean>(),
  folder: op(withEpoch(none("Invalid request"))).returns<string | null>(),
  project: op(withEpoch((value) => parseProjectPath(value))).returns<string>(),
  "project-action": op(parseProjectAction).returns<void>(),
  "project-remove": op(withEpoch((value) => parseProjectPath(value))).returns<void>(),
  "project-clear": op(withEpoch(none("Invalid request"))).returns<boolean>(),
  files: op((value) => parseFileContext(value)).returns<void>(),
  poll: op((value) => parsePollRequest(value)).returns<void>(),
  "poll-settings": op((value) => parsePollSettings(value)).returns<void>(),
  "poll-paused": op((value) => parseBoolean(value)).returns<void>(),
  visibility: op((value) => parsePollVisibility(value)).returns<void>(),

  // Orchestration and agent setup
  "orchestration-chat": op((value) =>
    parseOrchestrationChatAction(value),
  ).returns<Bridge.OrchestrationChatResult>(),
  "provider-action": op(parseProviderAction).returns<void>(),
  "setup-begin": op(parseSetupBegin).returns<void>(),
  "setup-attempt": op(parseSetupAttempt).returns<void>(),
  "setup-provider-install": op(parseProviderSetupStart).returns<Bridge.CodexSetupStarted>(),
  "setup-provider-login": op(parseProviderSetupStart).returns<Bridge.CodexSetupStarted>(),
  "setup-provider-read": op(parseProviderSetupIdentity)
    .returns<Bridge.ProviderSetupProgress>()
    .noReplay(),
  "setup-provider-submit": op(parseProviderSetupSubmission).returns<void>().noReplay(),
  "setup-provider-cancel": op(parseProviderSetupIdentity).returns<void>(),
  "setup-codex-install": op(parseSetupSession).returns<Bridge.CodexSetupStarted>(),
  "setup-codex-login": op(parseSetupSession).returns<Bridge.CodexSetupStarted>(),
  "setup-codex-read": op(parseCodexSetupIdentity).returns<Bridge.CodexSetupProgress>().noReplay(),
  "setup-codex-cancel": op(parseCodexSetupIdentity).returns<void>(),
  "setup-cancel": op(parseSetupSession).returns<void>(),
  "setup-finish": op(parseSetupSession).returns<void>(),
  "setup-abandon": op(parseSetupSession).returns<void>(),
  "orchestration-auto-approval": op((value) => parseBoolean(value)).returns<void>(),
  "github-auto-approval": op((value) => parseBoolean(value)).returns<void>(),
  "global-rules-read": op(none("Invalid request")).returns<Bridge.GlobalRulesState>(),
  "global-rules-save": op(parseGlobalRules).returns<void>(),
  "keybindings-read": op(none("Invalid request")).returns<Bridge.UserKeymap>(),
  "keybindings-save": op(parseUserKeymap).returns<void>(),
  "orchestration-provider": op((value) => parseOrchestrationProvider(value)).returns<void>(),
  "orchestration-test": op(none("Invalid request")).returns<void>(),
  "orchestration-test-cancel": op(none("Invalid request")).returns<void>(),

  // Memory, RAG and codebase index
  "memory-extract": op((value) =>
    parseMemoryExtraction(value),
  ).returns<Bridge.MemoryExtractionResult>(),
  "memory-cancel": op((value) => parseMemoryRequestId(value)).returns<void>(),
  "memory-snapshot": op(none("Invalid request")).returns<Bridge.MemorySnapshot>(),
  "memory-browse": op(parseMemoryBrowse).returns<Bridge.MemoryPage>(),
  "memory-detail": op(parseMemoryDetail).returns<Bridge.MemoryDetail>(),
  "memory-action": op(parseMemoryAction).returns<boolean>(),
  "rag-status": op(none("Invalid request")).returns<Bridge.RagStatus>(),
  "rag-rebuild": op(parseRagIdentity).returns<void>(),
  "rag-retrieve": op(parseRagQuery).returns<Bridge.RagResults>(),
  "rag-cancel": op(parseRagCancel).returns<void>(),
  "rag-clear": op(parseRagIdentity).returns<boolean>(),
  "decision-status": op(none("Invalid request")).returns<Bridge.DecisionStatus>(),
  "decision-run": op(parseDecisionRequest).returns<Bridge.DecisionResult>(),
  "decision-cancel": op(parseDecisionCancel).returns<void>(),
  "codebase-index-overview": op(ignore).returns<Bridge.CodebaseIndexOverview>(),
  "codebase-index-reindex": op(parseCodebaseRepoKeyRequest).returns<{ started: boolean }>(),
  "codebase-index-add": op(ignore).returns<{ added: boolean; repoKey?: string }>(),
  "codebase-index-remove": op(parseCodebaseRepoKeyRequest).returns<{ removed: boolean }>(),
  "codebase-index-search": op(parseCodebaseUiSearchRequest).returns<Bridge.CodebaseSearchResult>(),

  // Project search (validated by ApplicationHost)
  "project-search": op(unchecked)
    .returns<Bridge.ProjectSearchPage>()
    .accepts<Bridge.ProjectSearchQuery>(),
  "project-search-page": op(unchecked)
    .returns<Bridge.ProjectSearchPage>()
    .accepts<ProjectSearchPageRequest>(),
  "project-search-cancel": op(unchecked).returns<void>().accepts<Bridge.ProjectSearchIdentity>(),
  "project-search-open": op(unchecked)
    .returns<Bridge.ProjectSearchOpened | null>()
    .accepts<ProjectSearchOpenRequest>(),
  "search-summary": op((value) => parseSearchSummary(value)).returns<Bridge.SearchSummaryResult>(),
  "search-summary-cancel": op((value) => parseSearchSummaryRequestId(value)).returns<void>(),
  "delivered-text": op((value) => parseDeliveredText(value)).returns<string | null>(),

  // Runs, configurations, prompts and commands
  start: op((value) => parseStart(value)).returns<string[]>(),
  "configuration-save": op(withEpoch((value) => parseSaveConfiguration(value))).returns<void>(),
  "configuration-delete": op(withEpoch((value) => parseConfigurationId(value))).returns<boolean>(),
  "prompt-save": op(withEpoch((value) => parseSavePromptTemplate(value))).returns<void>(),
  "prompt-reset": op(withEpoch((value) => parsePromptTemplateId(value))).returns<boolean>(),
  "command-save": op(withEpoch((value) => parseSaveCommand(value)))
    .returns<void>()
    .accepts<EpochWrite<Bridge.SaveCommand>>(),
  "command-delete": op(withEpoch((value) => parseDeleteCommand(value))).returns<boolean>(),

  // First-party plugins: the plugin host validates input and result per method
  "plugin-call": op(parsePluginCall).returns<unknown>().accepts<PluginCall>(),
  "plugin-enabled": op(parsePluginEnabled).returns<void>(),

  action: op((value) => parseAction(value)).returns<Bridge.ActionResult>(),
  "stop-all": op(none("Invalid request")).returns<void>(),

  // Git setup, diffs, plans, tasks and reviews
  "git-check": op(parseGitProject).returns<Bridge.GitReadiness>(),
  "git-begin": op(parseGitProject).returns<Bridge.GitSetupSession>(),
  "git-file": op(parseGitSetupFile).returns<Bridge.FilePreview | null>(),
  "git-initialize": op(parseGitSetupIdentity).returns<Bridge.GitSetupOutcome>(),
  "git-commit": op(parseGitSetupCommit).returns<Bridge.GitSetupOutcome>(),
  "git-cancel": op(parseGitProject).returns<void>(),
  "diff-read": op((value) => parseDiffRequest(value)).returns<string>(),
  "diff-cancel": op((value) => parseDiffIdentity(value)).returns<void>(),
  "plan-read": op(parsePlanRead).returns<Bridge.Plan>(),
  "plan-action": op(parsePlanAction).returns<void>(),
  "relay-message": op(unchecked)
    .returns<Bridge.RelayMessageSource>()
    .accepts<Bridge.RelayMessageRead>(),
  "relay-history": op(unchecked)
    .returns<Bridge.RelayHistoryPage>()
    .accepts<Bridge.RelayHistoryRead>(),
  "relay-review": op(unchecked)
    .returns<Bridge.RelayReviewResponse>()
    .accepts<Bridge.RelayReviewRequest>(),
  "task-action": op(parseTaskAction).returns<Bridge.TaskView>(),
  "review-action": op(parseReviewAction).returns<string>(),
  "review-read": op(parseReviewRead).returns<Bridge.Review>(),
  "review-capture": op(parseReviewRead).returns<void>(),
  "review-file": op(parseReviewFileRead).returns<Bridge.ReviewContent>(),

  // Native confirmations
  "web-link": op(parseWebLink).returns<boolean>(),

  // Server-owned operations (implemented by the gateway server, not ApplicationHost)
  "clone-code60": op(parseCloneCode60Request).returns<Bridge.CloneCode60Status>(),
  "backend-stop": op(ignore).returns<boolean>(),
  "web-server-status": op(unchecked).returns<Bridge.WebServerStatus>().accepts<undefined>(),
  "web-server-enabled": op(unchecked)
    .returns<Bridge.WebServerStatus>()
    .accepts<{ enabled: boolean }>(),
  "web-server-code": op(unchecked).returns<Bridge.WebServerCode>().accepts<undefined>().noReplay(),
  "web-server-devices": op(unchecked).returns<Bridge.LanDevices>().accepts<undefined>(),
  "web-server-forget": op(unchecked).returns<Bridge.LanDevices>().accepts<Bridge.LanDeviceForget>(),
  "preview-ports": op(unchecked).returns<Bridge.PreviewPorts>().accepts<undefined>(),
  /** Contributor dev telemetry from the browser (SEC-3.3): write-only, refused while it is off. */
  "dev-telemetry-ingest": op(parseDevTelemetryIngest).returns<void>().noReplay(),
} satisfies Record<string, Operation<unknown, unknown, unknown>>;

export type OperationName = keyof typeof OPERATIONS;
type Types<K extends OperationName> = NonNullable<(typeof OPERATIONS)[K][typeof types]>;
/** What the browser sends for operation `K`. */
export type OperationInput<K extends OperationName> = Types<K>["input"];
/** What the gateway handler for `K` receives after parsing. */
export type OperationArgument<K extends OperationName> = ReturnType<
  (typeof OPERATIONS)[K]["parse"]
>;
/** What operation `K` resolves with. */
export type OperationResult<K extends OperationName> = Types<K>["result"];

/** Operations implemented by the gateway server itself rather than application services. */
export const SERVER_OPERATIONS = [
  "clone-code60",
  "backend-stop",
  "web-server-status",
  "web-server-enabled",
  "web-server-code",
  "web-server-devices",
  "web-server-forget",
  "preview-ports",
  "dev-telemetry-ingest",
] as const satisfies readonly OperationName[];
export type ServerOperationName = (typeof SERVER_OPERATIONS)[number];

/** Per-request facts a handler may need beyond its argument. */
export interface OperationContext {
  /** True for LAN (non-loopback) browser sessions. */
  readonly remote: boolean;
  /** Throws when this browser page lost control while the operation ran. */
  assertPage(): void;
}

type OperationHandler<K extends OperationName> = (
  argument: OperationArgument<K>,
  context: OperationContext,
) => OperationResult<K> | Promise<OperationResult<K>>;

/** Exactly one handler per operation: a missing or extra name fails to compile. */
export type OperationHandlers = { readonly [K in OperationName]: OperationHandler<K> };

export const operationNames = Object.keys(OPERATIONS) as OperationName[];

export function isOperationName(name: string): name is OperationName {
  return Object.hasOwn(OPERATIONS, name);
}
