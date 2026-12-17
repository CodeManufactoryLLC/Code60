import {
  CHAT_QUEUE_ITEM_ACTIONS,
  type ChatUndoResult,
  chatDeliverySchema,
  chatFileSchema,
  chatPageSchema,
  chatReferenceSchema,
  MAX_CHAT_ATTACHMENTS,
} from "./chat-context.js";
import type { ChatQueueEditResult, QueuedMessage } from "./chat-queue.js";
import { TIMER_ID_PATTERN, type TimerSummary } from "./timers.js";

export {
  type Actor,
  type AgentMessage,
  APPLICATION_CAPABILITIES,
  actorLabel,
  agentActor,
  ariaKeys,
  type BoundCodebaseSearchArgs,
  type BrowserMode,
  type Capability,
  type Chord,
  CODE_MODE_EXECUTE_TOOL,
  CODE_MODE_LIMITS,
  CODE_MODE_SEARCH_TOOL,
  CODE_MODE_SERVER_NAME,
  CODE_MODE_SUPPORT,
  CODE_MODE_TOOL_DEFINITIONS,
  CODEBASE_SEARCH_LIMITS,
  CODEBASE_SEARCH_SERVER_NAME,
  type CodebaseFetchStatus,
  type CodebaseFolderReport,
  type CodebaseIndexedRepository,
  type CodebaseIndexOverview,
  type CodebaseIndexProgress,
  type CodebaseIndexStatus,
  type CodebaseLanguageStat,
  type CodebaseSearchHit,
  type CodebaseSearchResult,
  type CodeModeCall,
  type CodeModeError,
  type CodeModeLimits,
  type CodeModeResult,
  capabilityReference,
  capabilityReferences,
  chordMatches,
  codebaseFolderNotice,
  codebaseSearchToolsForRole,
  codeModeApplies,
  codeModeResultSchema,
  codeModeScriptKey,
  codeModeToolName,
  commandChord,
  commandIdSchema,
  type DefaultBinding,
  defaultableSelections,
  emptyUserKeymap,
  formatChord,
  formatKeys,
  isAllowedBrowserTool,
  isCodebaseSearchTool,
  isKnowledgeRelativePath,
  isKnowledgeTool,
  isProjectTool,
  type KeyConflict,
  type KeyPlatform,
  type KeyPress,
  type KeyScope,
  KNOWLEDGE_LIMITS,
  KNOWLEDGE_SCHEMA_VERSION,
  type KnowledgeNavigation,
  type KnowledgeOwner,
  type KnowledgePanel,
  type KnowledgeReport,
  type KnowledgeTool,
  keysText,
  knowledgeReportSchema,
  MCP_TEXT_LIMITS,
  type McpConnectorConfigurationStatus,
  type McpConnectorDefinition,
  type McpConnectorDocument,
  type McpConnectorSource,
  type McpTextIssue,
  type MessagePart,
  mcpToolsForRole,
  type PageDefinition,
  type ParentPageId,
  PERSON,
  pages,
  parentPageIds,
  parseBrowserRequest,
  parseCodebaseRepoKeyRequest,
  parseCodebaseSearchArgs,
  parseCodebaseStatusArgs,
  parseCodebaseUiSearchRequest,
  parseCodeModeExecuteArgs,
  parseCodeModeSearchArgs,
  parseKeys,
  parseKnowledge,
  parseMcpConnectorDocument,
  parseUserKeymap,
  pressedChord,
  type ResolvedBinding,
  resolveKeymap,
  SEQUENCE_TIMEOUT_MS,
  settingsSections,
  splitProjectArgument,
  systemActor,
  type UserKeymap,
  validateMcpConnectorText,
  withCommandKeys,
} from "../contracts/index.js";
export * from "./alerts.js";
export * from "./automation.js";
export type {
  ChatDelivery,
  ChatFile,
  ChatQueueActionType,
  ChatReference,
  ChatUndoResult,
} from "./chat-context.js";
export { isChatQueueAction } from "./chat-context.js";
export type { ChatQueueEditResult, QueuedMessage } from "./chat-queue.js";
export { MAX_QUEUED_MESSAGES, queuedMessageSchema } from "./chat-queue.js";

/** What an orchestration chat action returns: Undo's restored request or an edited queued item. */
/** The chat a `new` or `restart` made, so the window can show it. */
export interface ChatOpenedResult {
  type: "chat-opened";
  /** The runtime of the project that holds the chat, as `OrchestrationChat.projectId`. */
  projectId: string;
  /** The chat's run ID. */
  id: string;
}
export type OrchestrationChatResult =
  | ChatUndoResult
  | ChatQueueEditResult
  | ChatOpenedResult
  | undefined;
export {
  type ChatPage,
  chatFileSchema,
  chatReferenceSchema,
  MAX_CHAT_ATTACHMENTS,
  MAX_CHAT_FILE_CHARACTERS,
} from "./chat-context.js";
export * from "./code-mode-settings.js";
export * from "./custom-agents.js";
export * from "./database.js";
export * from "./debugger.js";
export * from "./details.js";
export * from "./dev-telemetry.js";
export * from "./github.js";
export * from "./health-check.js";
export * from "./heartbeat.js";
export * from "./logs.js";
export * from "./mission-control.js";
export * from "./model-defaults.js";
export * from "./plans.js";
export * from "./plugins/index.js";
export type { ProjectRequestIdentity } from "./project-identity.js";
export * from "./projects.js";
export * from "./relay.js";
export * from "./relay-files.js";
export * from "./relay-reviews.js";
export * from "./run-delta.js";
export * from "./task-context.js";
export * from "./terminal.js";
export * from "./timers.js";
export * from "./usage.js";
export * from "./web-links.js";

import {
  isAbsoluteLocalPath,
  isWindowsDrivePath,
  isWindowsFileName,
  modeChangeSchema,
} from "../contracts/index.js";
import type { AgentSetupSnapshot, SetupAttempt, SetupBegin, SetupIdentity } from "./agent-setup.js";

export * from "./agent-setup.js";
export * from "./clone-code60.js";
export * from "./git-setup.js";

import { z } from "zod";
import type {
  ProjectSearchIdentity,
  ProjectSearchOpened,
  ProjectSearchOpenRequest,
  ProjectSearchPage,
  ProjectSearchPageRequest,
  ProjectSearchQuery,
} from "../contracts/index.js";
import {
  type ActivitySnapshot,
  boundedString,
  type Command,
  commandNameSchema,
  type DeleteCommand,
  deleteCommandSchema,
  durationSchema,
  operatingContractSchema,
  PROMPT_IDS,
  PROMPT_TEMPLATE_LIMIT,
  type PromptId,
  type PromptTemplate,
  parseValue,
  runIdSchema,
  type SaveCommand,
  saveCommandSchema,
  toolKindSchema,
  validatePromptTemplate,
} from "../contracts/index.js";

export {
  asSentence,
  CONVERSATION_KINDS,
  isSignInRequired,
  type ProjectSearchIdentity,
  type ProjectSearchOpened,
  type ProjectSearchPage,
  type ProjectSearchQuery,
  type ProjectSearchResult,
  type ProjectSearchSource,
  parseProjectSearchIdentity,
  parseProjectSearchOpen,
  parseProjectSearchPage,
  parseProjectSearchQuery,
  SEARCH_SCOPE_KINDS,
  SEARCH_SCOPES,
  type SearchProject,
  type SearchScope,
  signInRequiredMessage,
} from "../contracts/index.js";

import type { GitWorktree, ListedRun, RunEvent, RunView } from "../core/index.js";
import { pairedProjectIdentity, projectRequestFields } from "./project-identity.js";
import type { WebLink } from "./web-links.js";

export {
  ACP_ADAPTER_PINS,
  ACTIVITY_LIFETIME_MS,
  ACTIVITY_MESSAGE_MS,
  ACTIVITY_TYPES,
  type ActivityAcknowledgment,
  type ActivityDeclaration,
  type ActivitySnapshot,
  type ActivityState,
  ALL_PROJECT_TASKS_LIMIT,
  type AllProjectTasks,
  assembleOperatingContract,
  availableCommands,
  BUILTIN_COMMANDS,
  BUNDLED_MCP_PACKAGES,
  CHAT_TITLE_GUARDRAIL,
  CODE60_COPYRIGHT,
  COMMAND_LIMIT,
  type Command,
  canRunManually,
  commandFieldsSchema,
  commandSchema,
  DEFAULT_OPERATING_CONTRACT_CLAUSES,
  DEFAULT_PROMPT_TEMPLATES,
  type DeleteCommand,
  type EditablePromptCatalogEntry,
  expandCommand,
  findMcpTableTool,
  GLOBAL_RULES_LIMIT,
  type InternalPromptId,
  incidentBriefWaitingSpecs,
  isActivityTool,
  isIncidentBriefPrompt,
  isMcpControlTool,
  LEGACY_ADAPTER_COMMANDS,
  leadingCommand,
  MCP_ACTIVITY_TOOL_DEFINITIONS,
  MCP_CONTROL_LIMITS,
  MCP_CONTROL_TOOL_DEFINITIONS,
  MCP_PROTOCOL_VERSION,
  MCP_PROTOCOL_VERSIONS,
  MCP_TABLE_TOOL_DEFINITIONS,
  MCP_TABLES,
  MCP_TOOL_DEFINITIONS,
  type McpControlTool,
  type McpTable,
  migrateLegacyAdapterCommand,
  NEW_PROJECT_TASK_STATUS,
  OPERATING_CONTRACT_CLAUSE_IDS,
  OPERATING_CONTRACT_CLAUSES,
  operatingContractClausePromptId,
  PLUGINS,
  type PluginId,
  type PluginSwitches,
  PROJECT_TASK_DESCRIPTION_MAX,
  PROJECT_TASK_LIMIT,
  PROJECT_TASK_MOVE_LABELS,
  PROJECT_TASK_MOVES,
  PROJECT_TASK_NAME_MAX,
  PROJECT_TASK_STATUS_LIST,
  PROJECT_TASK_STATUSES,
  PROJECT_TASK_TAG_LIMIT,
  PROMPT_CATALOG,
  PROMPT_DOMAINS,
  PROMPT_FIELDS,
  PROMPT_IDS,
  PROMPT_TEMPLATE_LIMIT,
  type ProjectTask,
  type ProjectTaskBoard,
  type ProjectTaskIssue,
  type ProjectTaskMove,
  type ProjectTaskStatus,
  type ProjectTaskStatusEntry,
  type PromptDomain,
  type PromptFields,
  type PromptId,
  type PromptTemplate,
  type PromptTemplates,
  parseActivityContextArgs,
  parseActivityReport,
  parseGlobalRules,
  parseValue,
  pinnedAdapterCommand,
  pluginStates,
  pluginSwitchable,
  projectTaskFieldsSchema,
  projectTaskMoves,
  projectTaskSchema,
  projectTaskStatusName,
  projectTaskTagKey,
  QUEUE_FROM_STATUS,
  QUEUE_STATUS,
  RELAY_OPERATING_ADDENDUM,
  type ReadOnlyPromptCatalogEntry,
  renderAssistantRules,
  renderCustomAssistantInstructions,
  renderEpisodicMemoryPrompt,
  renderPageContext,
  renderPrompt,
  renderRelayAcceptedPlanPrompt,
  renderRelayFeedbackPrefix,
  type SaveCommand,
  SEARCH_OVERVIEW_GUARDRAIL,
  SEARCH_QUERY_LIMIT,
  SEARCH_SOURCE_LIMIT,
  type SearchSummarySource,
  STANDARD_AGENT_COMMANDS,
  SWITCHABLE_PLUGINS,
  searchEvidenceExcerpt,
  searchKeywords,
  validatePromptTemplate,
} from "../contracts/index.js";

/** Where a template's effective text comes from, highest priority first. */
export type PromptSource = "database" | "config" | "built-in";

export interface PromptTemplateState {
  id: PromptId;
  fields: readonly string[];
  /** The effective text used by this prompt. */
  template: PromptTemplate;
  source: PromptSource;
  /** What the template returns to when its saved edit is removed. */
  fallback: PromptTemplate;
  fallbackSource: Exclude<PromptSource, "database">;
}

export interface DesktopRun extends ListedRun {
  /** The open project that holds this run; absent for Relay workers, which the app owns. */
  projectId?: string;
  view?: RunView;
  /** Replies waiting to be sent to this worker, oldest first; absent when none are queued. */
  queued?: QueuedMessage[];
  /** The queue waits for the user (after Stop or an app restart) instead of sending by itself. */
  queueHeld?: boolean;
  replies?: { count: number; lastTurn: number };
  historyIncomplete?: boolean;
  /** Application-owned Relay workers are never implicitly bound to the selected project. */
  relay?: {
    conversationId: string;
    generation: number;
    taskId: string;
    targetId: string;
    cwd: string;
    workspaceMode: "direct" | "worktree";
    exploratory?: true;
    reviewId?: string;
  };
}

export interface SequencedEvent {
  revision: number;
  event: RunEvent;
}

export interface ProjectEntry {
  path: string;
  openedAt: string;
  /** The project's stored opaque ID: stable while the project is known, new after forgetting. */
  id: string;
}

export interface WorktreeListing {
  repository: string | null;
  worktrees: GitWorktree[];
}

export const pollKeys = ["history", "config", "configurations", "worktrees", "files"] as const;
export type PollKey = (typeof pollKeys)[number];
export interface PollSetting {
  intervalMs: number | null;
  idleIntervalMs: number | null;
}
export const pollDefaults: Record<PollKey, PollSetting> = {
  history: { intervalMs: 5000, idleIntervalMs: 30000 },
  config: { intervalMs: 15000, idleIntervalMs: null },
  configurations: { intervalMs: null, idleIntervalMs: null },
  worktrees: { intervalMs: 30000, idleIntervalMs: 30000 },
  files: { intervalMs: 5000, idleIntervalMs: 5000 },
};
export const pollRanges: Record<PollKey, readonly [number, number]> = {
  history: [2000, 300000],
  config: [5000, 600000],
  configurations: [30000, 3600000],
  worktrees: [5000, 600000],
  files: [2000, 600000],
};
export type PollSettings = Record<PollKey, PollSetting>;
export type PollSettingsPatch = z.infer<typeof pollSettingsSchema>;
export interface PollResult {
  id: number;
  at: number;
  durationMs: number;
  trigger: "manual" | "timer" | "change";
  ok: boolean;
  error: string | null;
}
export interface PollScope {
  kind: "application" | "database" | "target";
  id: string;
}
export interface PollState {
  key: PollKey;
  scope?: PollScope;
  setting: PollSetting;
  status:
    | "unavailable"
    | "disabled"
    | "paused"
    | "hidden"
    | "idle"
    | "polling"
    | "healthy"
    | "failed";
  effectiveIntervalMs: number | null;
  polledAt: number | null;
  succeededAt: number | null;
  durationMs: number | null;
  nextAt: number | null;
  failures: number;
  lastError: string | null;
  history: PollResult[];
}
export interface Polling {
  paused: boolean;
  /** One source per key: the shared sources, and the project sources of the project a request names. */
  sources: PollState[];
  /** The project sources of every loaded project, each scoped to its project's instance ID. */
  projects?: PollState[];
}
export interface PollVisibility {
  visible: boolean;
  worktrees: boolean;
  files?: boolean | undefined;
}

export interface FileEntry {
  path: string;
  name: string;
  kind: "directory" | "file" | "symlink" | "other";
}
export interface FileDirectory {
  path: string;
  entries: FileEntry[];
  error: string | null;
  truncated: boolean;
}
export interface FilePreview {
  path: string;
  text: string | null;
  size: number | null;
  modifiedAt: string | null;
  error: string | null;
}
export interface FileSnapshot {
  context: FileContext;
  directories: FileDirectory[];
  preview: FilePreview | null;
}
export type FileContext = z.infer<typeof fileContextSchema>;

export type DatabaseMode = "open" | "create";

/** Versions shown in Settings for inspection and bug reports. */
export interface Versions {
  code60: string;
  databaseSchema: number;
  runRecordFormat: number;
  acpProtocol: number;
  mcpProtocol: string;
  electron: string | null;
  chromium: string | null;
  node: string;
  /** Configured offline model, not a claim that its assets have been loaded. */
  embeddingModel?: { id: string; revision: string; dimensions: number; dtype: string };
  onnxRuntime?: { name: string; version: string | null; execution: string };
}

/** One project's own view: what its detail stream sends to a window showing it. */
export interface ProjectView {
  directory: string | null;
  runs: DesktopRun[];
  events: SequencedEvent[];
  liveIds: string[];
  files: FileSnapshot | null;
  worktrees: WorktreeListing | null;
  reviews?: import("./reviews.js").ReviewSummary[];
  gitReadiness?: import("./git-setup.js").GitReadiness;
}

/**
 * What every window shares: application state, Relay's chats and workers, and summaries of every
 * project. A project's own runs, files and reviews come from its detail stream (`ProjectView`).
 */
export interface Snapshot {
  customAgentError?: string | undefined;
  customAgents?: import("./custom-agents.js").CustomAgentSummary[];
  /** App metadata only. Detail revisions and caches are independent. */
  summaryOnly?: true;
  /** At most 128 active subscription UUIDs, with their last publication revisions. */
  detailRevisions?: Record<string, number>;
  /** Every project the database knows, loaded or not, with its stored ID. */
  knownProjects?: import("./projects.js").KnownProject[];
  databaseEpoch?: number;
  agentSetup?: AgentSetupSnapshot;
  modelDefaults?: import("./model-defaults.js").ModelDefaultsRecord;
  /** Providers the person turned Code Mode off for. */
  codeModeOff?: import("./code-mode-settings.js").CodeModeOff;
  versions: Versions;
  chats: OrchestrationChat[];
  orchestration: OrchestrationProvider;
  revision: number;
  /** Delta broadcasts only. Full snapshot reads have no predecessor. */
  previousRevision?: number;
  /** Transport only: how the run lists relate to earlier frames of the app summary stream. */
  runDelta?: import("./run-delta.js").RunDelta;
  database: string | null;
  databaseError: string | null;
  configurations: RunConfiguration[];
  commands: Command[];
  /** Bumped after every project task write so open views can reload their list. */
  /** Whether each first-party plugin is on; absent in snapshots from before plugins existed. */
  plugins?: Record<import("../contracts/index.js").PluginId, boolean>;
  /** One counter per plugin, bumped after each of its writes so open views reload. */
  pluginRevisions?: Partial<Record<import("../contracts/index.js").PluginId, number>>;
  agents: string[];
  defaultAgent: string;
  maxParallel: number;
  turnTimeout: string;
  /** Relay's workers; a project's workers come from its detail stream and `workerSummaries`. */
  runs: DesktopRun[];
  /** Relay's workers that are running. */
  liveIds: string[];
  active: boolean;
  warnings: string[];
  /** Relay's workers' events. */
  events: SequencedEvent[];
  polling: Polling;
  prompts: PromptTemplateState[];
  /** Runs dispatched by the orchestration chat this launch. */
  workers: string[];
}

export type StartRequest = z.infer<typeof startSchema>;
export type RunSettings = z.infer<typeof runSettingsSchema>;

export interface RunConfiguration {
  id: string;
  name: string;
  settings: RunSettings;
  uses: number;
  lastUsed: string | null;
}

export type SaveConfiguration = z.infer<typeof saveConfigurationSchema>;
export type SavePromptTemplate = z.infer<typeof savePromptTemplateSchema>;
export type Action = z.infer<typeof actionSchema>;

const diffIdentitySchema = z.strictObject({ requestId: z.string().uuid() });
const diffRequestSchema = diffIdentitySchema.extend({ id: runIdSchema });
export type DiffIdentity = z.infer<typeof diffIdentitySchema>;
export type DiffRequest = z.infer<typeof diffRequestSchema>;
export const parseDiffIdentity = (value: unknown) => parseValue(diffIdentitySchema, value);
export const parseDiffRequest = (value: unknown) => parseValue(diffRequestSchema, value);

export type RecoveryActionResult = { type: "restored" } | { type: "handoff-started" };

export type ActionResult =
  | string
  | RunEvent[]
  | RecoveryActionResult
  | ChatQueueEditResult
  | undefined;

export interface ApplicationClient {
  mcpRecovery(
    request: import("./index.js").McpRecoveryRequest,
  ): Promise<import("./index.js").McpRecoveryResponse>;
  mcpRuntime(
    request: import("./index.js").McpRuntimeRequest,
  ): Promise<import("./index.js").McpRuntimeResponse>;
  mcpAuthentication(
    request: import("./index.js").McpAuthenticationRequest,
  ): Promise<import("./index.js").McpAuthenticationResponse>;
  mcpReadText(
    target: import("./index.js").McpTargetAddress,
  ): Promise<import("./index.js").McpTextRead>;
  mcpSaveText(
    request: import("./index.js").McpSaveText,
  ): Promise<import("./index.js").McpManagementResult>;
  mcpBackups(
    target: import("./index.js").McpTargetAddress,
  ): Promise<import("./index.js").McpBackupEntry[]>;
  mcpPreviewBackup(
    request: import("./index.js").McpBackupRequest,
  ): Promise<import("./index.js").McpBackupPreview>;
  mcpRestore(
    request: import("./index.js").McpRestore,
  ): Promise<import("./index.js").McpManagementResult>;
  mcpPreviewReset(
    request: import("./index.js").McpResetSelection,
  ): Promise<import("./index.js").McpResetPreview>;
  mcpReset(
    request: import("./index.js").McpResetRequest,
  ): Promise<import("./index.js").McpManagementResult>;
  mcpTargets(): Promise<import("./index.js").McpManagementTargets>;
  mcpRead(
    target: import("./index.js").McpTargetAddress,
  ): Promise<import("./index.js").McpManagementRead>;
  mcpSave(
    request: import("./index.js").McpSaveRequest,
  ): Promise<import("./index.js").McpManagementResult>;
  mcpPreviewMove(
    request: import("./index.js").McpMovePreviewRequest,
  ): Promise<import("./index.js").McpMovePreview>;
  mcpMove(
    request: import("./index.js").McpMoveRequest,
  ): Promise<import("./index.js").McpManagementResult>;
  onMcpChanged(listener: () => void): () => void;

  cloneCode60?(
    request: import("./clone-code60.js").CloneCode60Request,
  ): Promise<import("./clone-code60.js").CloneCode60Status>;
  webServerStatus?(): Promise<import("./web-server.js").WebServerStatus>;
  setWebServerEnabled?(request: {
    enabled: boolean;
  }): Promise<import("./web-server.js").WebServerStatus>;
  createWebServerCode?(): Promise<import("./web-server.js").WebServerCode>;
  lanDevices?(): Promise<import("./web-server.js").LanDevices>;
  forgetLanDevices?(
    request: import("./web-server.js").LanDeviceForget,
  ): Promise<import("./web-server.js").LanDevices>;
  previewPorts?(): Promise<import("./preview.js").PreviewPorts>;

  workflow(request: import("./workflows.js").WorkflowRequest): Promise<unknown>;
  modelDefault?(request: import("./model-defaults.js").ModelDefaultAction): Promise<void>;
  setCodeModeOff?(request: import("./code-mode-settings.js").CodeModeOffAction): Promise<void>;
  openRouterKey?(
    request: import("./agent-setup.js").OpenRouterKeyAction,
  ): Promise<import("./agent-setup.js").OpenRouterKeyState>;
  github?(
    request: import("./github.js").GithubConnectionAction,
  ): Promise<import("./github.js").GithubConnectionState>;
  /** Without a request: the selected project. With one: the open project it names. */
  githubOverview?(
    request?: import("./github.js").GithubOverviewRequest,
  ): Promise<import("./github.js").GithubOverview>;
  /** The open projects' github.com repositories, read locally. */
  githubRepositories?(): Promise<import("./github.js").GithubRepositories>;
  /** Pull requests, merged pull requests and issues of known projects named by stored ID. */
  githubProjects?(
    request: import("./github.js").GithubProjectsRequest,
  ): Promise<import("./github.js").GithubProjects>;
  /** One issue's title and body, of an open project's repository (SEC-4.5.8). */
  githubIssue?(
    request: import("./github.js").GithubIssueRequest,
  ): Promise<import("./github.js").GithubIssueText>;
  /** One change on GitHub to an open project's repository (SEC-4.5.4). */
  githubWrite?(
    request: import("./github.js").GithubWriteRequest,
  ): Promise<import("./github.js").GithubWriteResult>;
  customAgent?(
    request: import("./custom-agents.js").CustomAgentRequest,
  ): Promise<import("./custom-agents.js").CustomAgentResponse>;
  automation(request: import("./automation.js").AutomationUiRequest): Promise<unknown>;
  onAutomationChanged(listener: () => void): () => void;
  openTerminal?(
    request: import("./terminal.js").TerminalOpenRequest,
  ): Promise<import("./terminal.js").TerminalSessionInfo>;
  writeTerminal?(request: import("./terminal.js").TerminalWriteRequest): Promise<void>;
  resizeTerminal?(request: import("./terminal.js").TerminalResizeRequest): Promise<void>;
  closeTerminal?(request: import("./terminal.js").TerminalCloseRequest): Promise<void>;
  listTerminals?(): Promise<import("./terminal.js").TerminalSummary[]>;
  onTerminalEvent?(listener: (event: import("./terminal.js").TerminalEvent) => void): () => void;
  onTerminalsChanged?(listener: () => void): () => void;
  healthCheck?(
    request: import("./health-check.js").HealthCheckRequest,
  ): Promise<import("./health-check.js").HealthSnapshot>;
  onHealthChanged?(
    listener: (snapshot: import("./health-check.js").HealthSnapshot) => void,
  ): () => void;
  alerts?(
    request: import("./alerts.js").AlertRequest,
  ): Promise<import("./alerts.js").AlertSnapshot>;
  onAlertsChanged?(listener: (snapshot: import("./alerts.js").AlertSnapshot) => void): () => void;
  heartbeat?(
    request: import("./heartbeat.js").HeartbeatRequest,
  ): Promise<import("./heartbeat.js").HeartbeatSnapshot>;
  onHeartbeatChanged?(
    listener: (snapshot: import("./heartbeat.js").HeartbeatSnapshot) => void,
  ): () => void;
  debugger?(
    request: import("./debugger.js").DebugRequest,
  ): Promise<import("./debugger.js").DebugSnapshot>;
  onDebuggerChanged?(
    listener: (snapshot: import("./debugger.js").DebugSnapshot) => void,
  ): () => void;
  usageReport?(
    query?: import("./usage.js").UsageReportQuery,
  ): Promise<import("./usage.js").UsageReport>;
  usageTurns?(
    query?: import("./usage.js").UsageTurnsQuery,
  ): Promise<import("./usage.js").UsageTurnPage>;
  usageExport?(
    request: import("./usage.js").UsageExportRequest,
  ): Promise<import("./usage.js").UsageExportResult>;
  usageClear?(): Promise<{ cleared: boolean; deleted: number }>;
  onUsageChanged?(listener: () => void): () => void;
  missionControlSnapshot?(
    query?: import("./mission-control.js").MissionControlQuery,
  ): Promise<import("./mission-control.js").MissionControlSnapshot>;
  memorySnapshot(): Promise<import("../contracts/index.js").MemorySnapshot>;
  browseMemories(
    request: import("../contracts/index.js").MemoryBrowse,
  ): Promise<import("../contracts/index.js").MemoryPage>;
  memoryDetail(request: { id: string }): Promise<import("../contracts/index.js").MemoryDetail>;
  memoryAction(request: import("../contracts/index.js").MemoryAction): Promise<boolean>;
  onMemoryChanged(listener: () => void): () => void;
  subscribeDetails(request: import("./details.js").DetailRequest): Promise<void>;
  readDetails(
    request: import("./details.js").DetailRequest,
  ): Promise<import("./details.js").DetailFrame>;
  unsubscribeDetails(request: import("./details.js").DetailIdentity): Promise<void>;
  setRelayFileContext(context: import("./relay-files.js").RelayFileContext): Promise<void>;
  /** Current renderer generation for presentation-only awareness reports. */
  knowledgeRenderer?(): Promise<string>;
  /** Presentation metadata only; main validates owners and grants no authority. */
  reportKnowledge?(report: import("../contracts/index.js").KnowledgeReport): Promise<void>;
  onDetails(listener: (frame: import("./details.js").DetailFrame) => void): () => void;
  readRelayMessage(
    request: import("./relay.js").RelayMessageRead,
  ): Promise<import("./relay.js").RelayMessageSource>;
  /** One older page of Relay's saved conversation, for scrolling back past the live one. */
  readRelayHistory(
    request: import("./relay.js").RelayHistoryRead,
  ): Promise<import("./relay.js").RelayHistoryPage>;
  relayReview(
    request: import("./relay-reviews.js").RelayReviewRequest,
  ): Promise<import("./relay-reviews.js").RelayReviewResponse>;
  projectAction(request: import("./projects.js").ProjectAction): Promise<void>;
  ragStatus(): Promise<import("./rag.js").RagStatus>;
  rebuildRag(request: import("./rag.js").RagIdentity): Promise<void>;
  retrieveRag(request: import("./rag.js").RagQuery): Promise<import("./rag.js").RagResults>;
  cancelRag(requestId: string): Promise<void>;
  clearRag(request: import("./rag.js").RagIdentity): Promise<boolean>;
  onRagStatus(listener: (status: import("./rag.js").RagStatus) => void): () => void;
  decisionStatus(): Promise<import("./decision.js").DecisionStatus>;
  runDecision(
    request: import("./decision.js").DecisionRequest,
  ): Promise<import("./decision.js").DecisionResult>;
  cancelDecision(requestId: string): Promise<void>;
  codebaseIndexOverview(): Promise<import("../contracts/index.js").CodebaseIndexOverview>;
  codebaseIndexReindex(request: { repoKey: string }): Promise<{ started: boolean }>;
  codebaseIndexAdd(): Promise<{ added: boolean; repoKey?: string }>;
  codebaseIndexRemove(request: { repoKey: string }): Promise<{ removed: boolean }>;
  codebaseIndexSearch(
    request: import("../contracts/index.js").CodebaseUiSearchRequest,
  ): Promise<import("../contracts/index.js").CodebaseSearchResult>;
  onCodebaseIndexChanged(listener: () => void): () => void;
  /** Confirms an HTTP(S) destination natively; false means cancelled or already pending. */
  openWebLink(request: WebLink): Promise<boolean>;
  queryLogs(request: import("./logs.js").LogQuery): Promise<import("./logs.js").LogPage>;
  logDetail(request: { id: string }): Promise<import("./logs.js").LogRecord | null>;
  clearLogs(request: { confirm: true }): Promise<boolean>;
  onLogsChanged(listener: () => void): () => void;
  readPlan(request: import("./plans.js").PlanRead): Promise<import("./plans.js").Plan>;
  planAction(request: import("./plans.js").PlanAction): Promise<void>;
  checkGit(
    request: import("./git-setup.js").GitProject,
  ): Promise<import("./git-setup.js").GitReadiness>;
  beginGitSetup(
    request: import("./git-setup.js").GitProject,
  ): Promise<import("./git-setup.js").GitSetupSession>;
  previewGitSetupFile(
    request: import("./git-setup.js").GitSetupFileRequest,
  ): Promise<FilePreview | null>;
  initializeGit(
    request: import("./git-setup.js").GitSetupIdentity,
  ): Promise<import("./git-setup.js").GitSetupOutcome>;
  commitGitSetup(
    request: import("./git-setup.js").GitSetupCommit,
  ): Promise<import("./git-setup.js").GitSetupOutcome>;
  cancelGitSetup(request: import("./git-setup.js").GitProject): Promise<void>;
  readReview(request: import("./reviews.js").ReviewRead): Promise<import("./reviews.js").Review>;
  taskAction(request: import("./tasks.js").TaskAction): Promise<import("./tasks.js").TaskView>;
  reviewAction(request: import("./reviews.js").ReviewAction): Promise<string>;
  captureReview(request: import("./reviews.js").ReviewRead): Promise<void>;
  readReviewFile(
    request: import("./reviews.js").ReviewFileRead,
  ): Promise<import("./reviews.js").ReviewContent>;
  readDiff(request: DiffRequest): Promise<string>;
  cancelDiff(request: DiffIdentity): Promise<void>;
  providerAction(request: import("./agent-setup.js").ProviderAction): Promise<void>;
  beginAgentSetup(request: SetupBegin): Promise<void>;
  attemptAgentSetup(request: SetupAttempt): Promise<void>;
  installProviderForSetup?(
    request: import("./agent-setup.js").ProviderSetupStart,
  ): Promise<import("./agent-setup.js").CodexSetupStarted>;
  loginProviderForSetup?(
    request: import("./agent-setup.js").ProviderSetupStart,
  ): Promise<import("./agent-setup.js").CodexSetupStarted>;
  readProviderSetup?(
    request: import("./agent-setup.js").ProviderSetupIdentity,
  ): Promise<import("./agent-setup.js").ProviderSetupProgress>;
  submitProviderSetup?(request: import("./agent-setup.js").ProviderSetupSubmission): Promise<void>;
  cancelProviderSetup?(request: import("./agent-setup.js").ProviderSetupIdentity): Promise<void>;
  installCodexForSetup?(
    request: SetupIdentity,
  ): Promise<import("./agent-setup.js").CodexSetupStarted>;
  loginCodexForSetup?(
    request: SetupIdentity,
  ): Promise<import("./agent-setup.js").CodexSetupStarted>;
  readCodexSetup?(
    request: import("./agent-setup.js").CodexSetupIdentity,
  ): Promise<import("./agent-setup.js").CodexSetupProgress>;
  cancelCodexSetup?(request: import("./agent-setup.js").CodexSetupIdentity): Promise<void>;
  cancelAgentSetup(request: SetupIdentity): Promise<void>;
  finishAgentSetup(request: SetupIdentity): Promise<void>;
  abandonAgentSetup(request: SetupIdentity): Promise<void>;
  searchProjects(request: ProjectSearchQuery): Promise<ProjectSearchPage>;
  searchProjectsPage(request: ProjectSearchPageRequest): Promise<ProjectSearchPage>;
  cancelProjectSearch(request: ProjectSearchIdentity): Promise<void>;
  openSearchSource(request: ProjectSearchOpenRequest): Promise<ProjectSearchOpened | null>;
  summarizeSearch(request: SearchSummaryRequest): Promise<SearchSummaryResult>;
  cancelSearchSummary(requestId: string): Promise<void>;
  /**
   * The exact text one prompt delivered to an agent, named by the hash in the prompt's message
   * envelope. Null when no record store this backend has opened holds it.
   */
  deliveredText(sha256: string): Promise<string | null>;
  extractMemory(request: MemoryExtractionRequest): Promise<MemoryExtractionResult>;
  cancelMemoryExtraction(requestId: string): Promise<void>;
  setFileContext(context: FileContext | null): Promise<void>;
  orchestrationChatAction(request: OrchestrationChatAction): Promise<OrchestrationChatResult>;
  snapshot(): Promise<Snapshot>;
  /** Initial app state and gap recovery without transcript/file payloads. */
  appSummary?(): Promise<Snapshot>;
  /** Resolves false when the native picker is cancelled. */
  connectDatabase(mode: DatabaseMode, databaseEpoch?: number): Promise<boolean>;
  /** Resolves to the opened project's runtime ID, or null when the native picker is cancelled. */
  chooseFolder(databaseEpoch?: number): Promise<string | null>;
  /** Resolves to the opened project's runtime ID. */
  openProject(path: string, databaseEpoch?: number): Promise<string>;
  removeProject(path: string, databaseEpoch?: number): Promise<void>;
  /** Asks for confirmation first; resolves false when declined. */
  clearProjects(databaseEpoch?: number): Promise<boolean>;
  poll(
    keys: PollKey[],
    identity?: import("./project-identity.js").ProjectRequestIdentity,
  ): Promise<void>;
  setPollSettings(settings: PollSettingsPatch): Promise<void>;
  setPollingPaused(paused: boolean): Promise<void>;
  setVisibility(visibility: PollVisibility): Promise<void>;
  setOrchestrationAutoApproval(enabled: boolean): Promise<void>;
  /** Settings → Auto-Approve: whether agents' GitHub changes skip the ask. */
  setGithubAutoApproval?(enabled: boolean): Promise<void>;
  /** Settings → Rules: the natural-language rules sent to every agent. */
  readGlobalRules(): Promise<GlobalRulesState>;
  saveGlobalRules(rules: string): Promise<void>;
  /** Settings → Keyboard Shortcuts: the user's changes to the default keymap. */
  readKeybindings(): Promise<import("../contracts/index.js").UserKeymap>;
  saveKeybindings(keymap: import("../contracts/index.js").UserKeymap): Promise<void>;
  setOrchestrationProvider(provider: string | null): Promise<void>;
  testOrchestrationProvider(): Promise<void>;
  cancelOrchestrationTest(): Promise<void>;
  /** New session IDs in batch order; empty when confirmation is declined. */
  start(request: StartRequest): Promise<string[]>;
  saveConfiguration(request: SaveConfiguration, databaseEpoch?: number): Promise<void>;
  saveCommand(request: SaveCommand, databaseEpoch?: number): Promise<void>;
  /** Asks for native confirmation; false when declined. */
  deleteCommand(request: DeleteCommand, databaseEpoch?: number): Promise<boolean>;
  /** Settings → Plugins: turns a first-party plugin on or off for every database. */
  setPluginEnabled(request: import("./plugins/index.js").PluginEnabled): Promise<void>;
  /** Calls method `method` of a first-party plugin. */
  pluginCall<
    P extends import("../contracts/index.js").PluginId,
    M extends import("./plugins/index.js").PluginMethodName<P>,
  >(
    plugin: P,
    method: M,
    input: import("./plugins/index.js").PluginInput<P, M>,
  ): Promise<import("./plugins/index.js").PluginResult<P, M>>;
  deleteConfiguration(id: string, databaseEpoch?: number): Promise<boolean>;
  /** Saves an edited template in the connected database. */
  savePromptTemplate(request: SavePromptTemplate, databaseEpoch?: number): Promise<void>;
  /** Asks for confirmation, then removes the saved edit; resolves false when declined. */
  resetPromptTemplate(id: PromptId, databaseEpoch?: number): Promise<boolean>;
  action(action: Action): Promise<ActionResult>;
  stopAll(): Promise<void>;
  subscribe(listener: (update: Snapshot) => void): () => void;
}

const updateActionSchema = z.enum([
  "status",
  "check",
  "download",
  "cancel",
  "install",
  "auto-on",
  "auto-off",
]);
export type UpdateAction = z.infer<typeof updateActionSchema>;
export const parseUpdateAction = (value: unknown): UpdateAction => updateActionSchema.parse(value);

export interface UpdateState {
  revision: number;
  status:
    | "unavailable"
    | "idle"
    | "checking"
    | "available"
    | "downloading"
    | "ready"
    | "installing"
    | "error";
  version: string | null;
  percent: number;
  message: string;
  autoCheck: boolean;
}

/** Settings → Rules: the user's global rules for agents; empty when none are saved. */
export interface GlobalRulesState {
  rules: string;
}

export interface OrchestrationProvider {
  provider: string | null;
  allowAll: boolean;
  /**
   * Agents' changes on GitHub go ahead without asking. Separate from `allowAll`, which never
   * covers them; absent means off.
   */
  githubAutoApproval?: boolean;
  connection: "idle" | "testing" | "connected" | "failed";
  error: string | null;
}

export interface OrchestrationChat {
  customAgentId?: string;
  rewindRevision?: number;
  checkpoint?: { id: string; turn: number; phase: "active" | "undoing" };
  historySaving?: "available" | "unavailable";
  projectId?: string;
  kind?: "relay" | "project";
  conversationId?: string;
  generation?: number;
  /** Constant-size change hint; review collections remain explicit bounded reads. */
  reviewRevision?: number;
  /** Constant-size unread summary, independent of transcript/detail subscriptions. */
  replies?: { count: number; lastTurn: number };
  history?: {
    messages?: {
      id: string;
      role: "human" | "assistant" | "activity";
      at: string;
      text: string;
      partial?: boolean;
      source?: string;
    }[];
    serialized: string;
    characters: number;
    older: boolean;
    incomplete: boolean;
    cursor: string | null;
  };
  restored?: boolean;
  taskId?: string;
  /** Set on a spec chat, the chat beside a spec on the Specs page; `id` once it created its spec. */
  spec?: { id?: string | undefined };
  /** Set on a workflow's assistant chat, the chat beside a workflow in the Ask drawer. */
  workflow?: { id: string };
  title?: string;
  archived?: boolean;
  /** When a project chat was last opened, in milliseconds since the epoch; the most recent shows first. */
  selectedAt?: number;
  plans?: import("./plans.js").PlanSummary[];
  /** Ephemeral live presentation, never reconstructed from transcript history. */
  activity?: ActivitySnapshot;
  /** Current-project workers owned by this conversation, never inferred from process liveness. */
  workers?: string[];
  /** Role names the orchestrator assigned when dispatching, by worker run ID. */
  workerLabels?: Record<string, string>;
  /**
   * Workers this conversation dispatched and no longer owns, after rewinding past their task or
   * restarting. They are listed so the chat list can hide them instead of showing them unowned.
   */
  retiredWorkers?: string[];
  run: RunView | null;
  directory: string | null;
  error: string | null;
  events: SequencedEvent[];
  /** Worker updates waiting to be sent automatically between the chat's turns. */
  updates: { paused: boolean; pending: number };
  /** User messages waiting to be sent one per turn, oldest first; absent when none are queued. */
  queued?: QueuedMessage[];
  /** The queue waits for the user (after Stop or an app restart) instead of sending by itself. */
  queueHeld?: boolean;
  /** Timers the chat set for itself, soonest first; absent when it has none. */
  timers?: TimerSummary[];
}

export type OrchestrationChatAction = z.infer<typeof orchestrationChatActionSchema>;

const objectError = (issue: { code: string }) =>
  issue.code === "unrecognized_keys" ? "Unknown field" : "Expected an object";
const booleanSchema = z.boolean({ error: "Expected a boolean" });
const configurationIdSchema = boundedString("configuration ID", 80).pipe(runIdSchema);
/**
 * A person's answer to a permission ask. "allow-session" also lets Code60 allow the same request
 * again in that agent session, and "revoke" names such a session rule to end it (`SEC-2.2.7`).
 * The agent is still answered only with a once-only option (`SEC-2.2.1`).
 */
const permissionAnswerSchema = z.enum(["allow", "allow-session", "deny", "revoke"], {
  error: "Invalid answer",
});
const permissionIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}#\d+$/, "Invalid permission ID")
  .max(80, "Invalid run ID");
const providerIdSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[\w-]+$/, "Invalid provider ID");
const attachmentLimit = `Attach at most ${MAX_CHAT_ATTACHMENTS} files or code references per message`;
const orchestrationChatActionSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("switch-provider"),
    id: configurationIdSchema,
    provider: providerIdSchema,
  }),
  z.strictObject({
    type: z.literal("undo-request"),
    id: runIdSchema,
    checkpointId: z.string().uuid(),
    replacesDraft: z.boolean(),
  }),
  z.strictObject({
    type: z.literal("history"),
    id: runIdSchema,
    before: z.string().uuid().nullable(),
  }),
  z.strictObject({ type: z.literal("continue-task"), id: runIdSchema, taskId: z.string().uuid() }),
  z.strictObject({ type: z.literal("set-mode"), id: runIdSchema, change: modeChangeSchema }),
  z.strictObject({
    type: z.literal("permission"),
    id: runIdSchema,
    permissionId: permissionIdSchema,
    answer: permissionAnswerSchema,
  }),
  z.strictObject({ type: z.literal("save-model-default"), id: runIdSchema }),
  z.strictObject({
    type: z.literal("new"),
    projectId: z.string().uuid().optional(),
    /** Starts a spec chat: for the spec `id`, or for a spec the chat will create. */
    spec: z.strictObject({ id: z.string().uuid().optional() }).optional(),
    /** Starts the assistant chat of the workflow `id`, which belongs to the project. */
    workflow: z.strictObject({ id: z.string().uuid() }).optional(),
  }),
  /**
   * Reads a chat's history and marks it recently shown, loading its project when needed,
   * without changing what is shown.
   */
  z.strictObject({
    type: z.literal("open"),
    projectId: z.string().uuid(),
    id: configurationIdSchema,
  }),
  z.strictObject({ type: z.literal("archive"), id: configurationIdSchema }),
  z.strictObject({
    type: z.literal("rename"),
    id: configurationIdSchema,
    title: boundedString("chat title", 120).refine(
      (title) =>
        title.trim().length > 0 &&
        [...title].every(
          (character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127,
        ),
      "Use a nonempty, single-line title",
    ),
  }),
  z
    .strictObject({
      type: z.literal("send"),
      id: configurationIdSchema,
      command: commandNameSchema.optional(),
      references: z
        .array(chatReferenceSchema)
        .max(MAX_CHAT_ATTACHMENTS, attachmentLimit)
        .optional(),
      files: z.array(chatFileSchema).max(MAX_CHAT_ATTACHMENTS, attachmentLimit).optional(),
      /** The page the person sent it from; Relay and Custom Assistants read it, chats ignore it. */
      page: chatPageSchema.optional(),
      text: boundedString("message", 1_000_000),
      /** Used only while a turn runs; a busy chat defaults to `queue`. */
      delivery: chatDeliverySchema.optional(),
    })
    .refine(
      (request) =>
        (request.references?.length ?? 0) + (request.files?.length ?? 0) <= MAX_CHAT_ATTACHMENTS,
      attachmentLimit,
    )
    .refine(
      (request) =>
        request.text.trim().length > 0 || !!request.references?.length || !!request.files?.length,
      "The message is empty",
    ),
  z.strictObject({
    type: z.literal("resume-updates"),
    id: configurationIdSchema,
  }),
  z.strictObject({
    type: z.enum(CHAT_QUEUE_ITEM_ACTIONS),
    id: configurationIdSchema,
    itemId: z.string().uuid(),
  }),
  z.strictObject({ type: z.enum(["clear-queue", "resume-queue"]), id: configurationIdSchema }),
  /** Cancels a timer a project chat set for itself with `code60_set_timer`. */
  z.strictObject({
    type: z.literal("cancel-timer"),
    id: runIdSchema,
    timerId: z.string().regex(TIMER_ID_PATTERN),
  }),
  z.strictObject({
    type: z.enum(["restart", "stop", "cancel"]),
    id: configurationIdSchema.nullable(),
    /** The open project whose current chat a request without a chat ID addresses. */
    projectId: z.string().uuid().optional(),
  }),
]);
const stringList = (label: string, max: number) =>
  z.array(boundedString(label, 128), { error: `Invalid ${label}` }).max(max, `Invalid ${label}`);

const startFieldsSchema = z.strictObject(
  {
    projectId: z.string().uuid().optional(),
    databaseEpoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    prompt: boundedString("prompt", 1_000_000).optional(),
    agents: stringList("agents", 32),
    parallel: boundedString("parallel", 256).optional(),
    base: boundedString("base", 256).optional(),
    turnTimeout: boundedString("turnTimeout", 256).optional(),
    allow: stringList("permissions", 11),
    allowAll: z.boolean({ error: "Invalid allowAll" }),
    configurationId: configurationIdSchema.optional(),
  },
  { error: objectError },
);

// Omit absent optional properties, preserving the exact optional request contract.
const startSchema = startFieldsSchema
  .transform(
    ({
      prompt,
      parallel,
      base,
      turnTimeout,
      configurationId,
      projectId,
      databaseEpoch,
      ...required
    }) => ({
      ...required,
      ...(projectId === undefined ? {} : { projectId }),
      ...(databaseEpoch === undefined ? {} : { databaseEpoch }),
      ...(prompt === undefined ? {} : { prompt }),
      ...(parallel === undefined ? {} : { parallel }),
      ...(base === undefined ? {} : { base }),
      ...(turnTimeout === undefined ? {} : { turnTimeout }),
      ...(configurationId === undefined ? {} : { configurationId }),
    }),
  )
  .refine(
    (request) => (request.projectId === undefined) === (request.databaseEpoch === undefined),
    "Project identity and database epoch must be supplied together",
  );

const runSettingsSchema = startFieldsSchema
  .omit({ prompt: true, configurationId: true, projectId: true, databaseEpoch: true })
  .extend({
    agents: stringList("agents", 32).refine(
      (names) => names.length > 0 && names.every((name) => name.trim().length > 0),
      "Select at least one provider",
    ),
    parallel: boundedString("parallel", 256)
      .refine(
        (value) => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)),
        "Invalid parallel count",
      )
      .optional(),
    base: boundedString("base", 256)
      .refine((value) => value.trim().length > 0 && !value.includes("\0"), "Invalid base revision")
      .optional(),
    allow: stringList("permissions", 11).refine(
      (kinds) => kinds.every((kind) => toolKindSchema.safeParse(kind).success),
      "Invalid permission kind",
    ),
    turnTimeout: boundedString("turnTimeout", 256)
      .refine((value) => durationSchema.safeParse(value).success, "Invalid turn timeout")
      .optional(),
  })
  .refine(
    (value) =>
      value.agents.length !== 1 || value.parallel === undefined || Number(value.parallel) <= 32,
    "Invalid parallel count",
  )
  .transform(({ parallel, base, turnTimeout, ...required }) => ({
    ...required,
    ...(parallel === undefined ? {} : { parallel }),
    ...(base === undefined ? {} : { base }),
    ...(turnTimeout === undefined ? {} : { turnTimeout }),
  }));

const saveConfigurationSchema = z
  .strictObject(
    {
      id: configurationIdSchema.optional(),
      name: boundedString("configuration name", 128)
        .trim()
        .refine(
          (name) =>
            name.length > 0 &&
            [...name].every(
              (character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127,
            ),
          "Invalid configuration name",
        ),
      settings: runSettingsSchema.optional(),
      launchId: configurationIdSchema.optional(),
    },
    { error: objectError },
  )
  .refine(
    (value) => (value.settings === undefined) !== (value.launchId === undefined),
    "Supply settings or a launched batch",
  )
  .refine(
    (value) => value.id === undefined || value.launchId === undefined,
    "Cannot overwrite from a launch",
  );

const promptIdSchema = z.enum(PROMPT_IDS as [PromptId, ...PromptId[]], {
  error: "Unknown prompt template",
});
const savePromptTemplateSchema = z
  .strictObject(
    {
      id: promptIdSchema,
      template: z.union([
        boundedString("prompt template", PROMPT_TEMPLATE_LIMIT),
        operatingContractSchema,
      ]),
    },
    { error: objectError },
  )
  .superRefine(({ id, template }, ctx) => {
    const problem = validatePromptTemplate(id, template);
    if (problem) ctx.addIssue({ code: "custom", message: `Template ${problem}` });
  });

/**
 * The open project that holds a run. Run ids are unique in practice but not across projects, so
 * an action may name the project; it must when the id exists in more than one open project.
 */
const runProject = { projectId: z.string().uuid().optional() };
const actionSchema = z.discriminatedUnion(
  "type",
  [
    z.strictObject({
      type: z.literal("set-mode"),
      id: runIdSchema,
      change: modeChangeSchema,
      ...runProject,
    }),
    z.strictObject({ type: z.literal("save-model-default"), id: runIdSchema, ...runProject }),
    z.strictObject(
      {
        type: z.literal("reply"),
        id: runIdSchema,
        text: boundedString("prompt", 1_000_000),
        /** Used only while a turn runs; a busy worker defaults to `queue`. */
        delivery: chatDeliverySchema.optional(),
        ...runProject,
      },
      { error: objectError },
    ),
    z.strictObject(
      {
        type: z.literal("continue"),
        id: runIdSchema,
        text: boundedString("prompt", 1_000_000),
        ...runProject,
      },
      { error: objectError },
    ),
    z.strictObject(
      {
        type: z.enum(CHAT_QUEUE_ITEM_ACTIONS),
        id: runIdSchema,
        itemId: z.string().uuid(),
        ...runProject,
      },
      { error: objectError },
    ),
    z.strictObject(
      { type: z.enum(["clear-queue", "resume-queue"]), id: runIdSchema, ...runProject },
      { error: objectError },
    ),
    z.strictObject(
      {
        type: z.enum(["finish", "cancel", "diff", "discard", "stop", "events"]),
        id: runIdSchema,
        ...runProject,
      },
      { error: objectError },
    ),
    z.strictObject(
      {
        type: z.literal("permission"),
        id: permissionIdSchema,
        answer: permissionAnswerSchema,
        ...runProject,
      },
      { error: objectError },
    ),
  ],
  { error: "Unknown action" },
);

const pollKeysSchema = z
  .array(z.enum(pollKeys), { error: "Invalid polling sources" })
  .min(1, "Invalid polling sources")
  .max(pollKeys.length, "Invalid polling sources")
  .refine((keys) => new Set(keys).size === keys.length, "Invalid polling sources");
const pollRequestSchema = z
  .strictObject({
    keys: pollKeysSchema,
    ...projectRequestFields,
  })
  .refine(
    (request) => request.projectId === undefined || request.databaseEpoch !== undefined,
    "Project polling requires a database epoch",
  );

function pollSettingSchema(key: PollKey) {
  const [min, max] = pollRanges[key];
  const interval = z
    .number({ error: `Invalid ${key} interval` })
    .int()
    .min(min)
    .max(max)
    .nullable()
    .refine((value) => key !== "history" || value !== null, "History polling cannot be disabled");
  return z
    .strictObject({ intervalMs: interval, idleIntervalMs: interval }, { error: objectError })
    .nullable()
    .optional();
}
const pollSettingsSchema = z
  .strictObject(
    {
      history: pollSettingSchema("history"),
      config: pollSettingSchema("config"),
      configurations: pollSettingSchema("configurations"),
      worktrees: pollSettingSchema("worktrees"),
      files: pollSettingSchema("files"),
    },
    { error: objectError },
  )
  .refine(
    (settings) => Object.values(settings).every((setting) => setting !== undefined),
    "Expected an object",
  );
const visibilitySchema = z.strictObject(
  { visible: booleanSchema, worktrees: booleanSchema, files: booleanSchema.optional() },
  { error: objectError },
);
const databaseModeSchema = z.enum(["open", "create"], { error: "Invalid database mode" });
const projectPathSchema = boundedString("project path", 4096).refine(
  (value) => !value.includes("\0") && isAbsoluteLocalPath(value),
  "Invalid project path",
);

const relativeFilePathSchema = z
  .string()
  .max(4096)
  .refine(
    (path) =>
      path === "" ||
      (!path.includes("\\") &&
        !path.includes("\0") &&
        path.split("/").every((part) => part !== "" && part !== "." && part !== "..")),
    "Expected a relative file path without traversal",
  );
const fileContextSchema = z
  .strictObject({
    projectId: z.string().uuid().optional(),
    databaseEpoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    active: z.boolean().optional(),
    project: projectPathSchema,
    root: projectPathSchema,
    directories: z
      .array(relativeFilePathSchema)
      .min(1)
      .max(64)
      .refine(
        (paths) => paths.includes("") && new Set(paths).size === paths.length,
        "Invalid folders",
      ),
    preview: relativeFilePathSchema.refine((path) => path !== "", "Expected a file").nullable(),
  })
  .refine(
    (context) => (context.projectId === undefined) === (context.databaseEpoch === undefined),
    "Project identity and database epoch are required together",
  )
  .refine(
    // Under a Windows root, every name must be one Windows can give a file or folder.
    (context) =>
      !isWindowsDrivePath(context.root) ||
      [...context.directories, context.preview ?? ""]
        .flatMap((path) => (path === "" ? [] : path.split("/")))
        .every(isWindowsFileName),
    "Expected names Windows allows",
  );
export const parseFileContext = (value: unknown) => parseValue(fileContextSchema.nullable(), value);

export const parseBoolean = (value: unknown) => parseValue(booleanSchema, value);
export const parseOrchestrationChatAction = (value: unknown) =>
  parseValue(orchestrationChatActionSchema, value);
export const parseOrchestrationProvider = (value: unknown): string | null =>
  parseValue(
    boundedString("orchestration provider", 128)
      .refine(
        (name) =>
          name.trim().length > 0 &&
          [...name].every(
            (character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127,
          ),
        "Invalid provider",
      )
      .nullable(),
    value,
  );
export const parsePollKeys = (value: unknown) => parseValue(pollKeysSchema, value);
export const parsePollRequest = (value: unknown) => parseValue(pollRequestSchema, value);
export const parsePollSettings = (value: unknown) => parseValue(pollSettingsSchema, value);
export const parsePollVisibility = (value: unknown) => parseValue(visibilitySchema, value);
export const parseStart = (value: unknown) => parseValue(startSchema, value);
export const parseConfigurationId = (value: unknown) => parseValue(configurationIdSchema, value);
export const parseRunSettings = (value: unknown) => parseValue(runSettingsSchema, value);
export const parseSaveConfiguration = (value: unknown) =>
  parseValue(saveConfigurationSchema, value);
export const parseSaveCommand = (value: unknown) => parseValue(saveCommandSchema, value);
export const parseDeleteCommand = (value: unknown) => parseValue(deleteCommandSchema, value);
export const parsePromptTemplateId = (value: unknown) => parseValue(promptIdSchema, value);
export const parseSavePromptTemplate = (value: unknown) =>
  parseValue(savePromptTemplateSchema, value);
export const parseDatabaseMode = (value: unknown) => parseValue(databaseModeSchema, value);
export const parseProjectPath = (value: unknown) => parseValue(projectPathSchema, value);
export const parseAction = (value: unknown) => parseValue(actionSchema, value);

export type {
  MemoryAction,
  MemoryBrowse,
  MemoryCandidate,
  MemoryDetail,
  MemoryGeneration,
  MemoryPage,
  MemoryRecord,
  MemorySettings,
  MemorySnapshot,
  MemorySource,
} from "../contracts/index.js";
export {
  DEFAULT_EPISODIC_MEMORY_PROMPT,
  DEFAULT_MEMORY_SETTINGS,
  MEMORY_TYPES,
  memoryRecordSchema,
  memorySettingsSchema,
  memorySourceSchema,
} from "../contracts/index.js";
export * from "./decision.js";
export * from "./memory.js";
export * from "./rag.js";

const memoryRequestIdSchema = z.string().uuid();
const memoryExtractionSchema = z
  .strictObject({
    requestId: memoryRequestIdSchema,
    ...projectRequestFields,
    directory: boundedString("project path", 4096).min(1),
    prompt: boundedString("extraction prompt", 8_000).refine(
      (text) => text.trim().length > 0,
      "Enter an extraction prompt",
    ),
    runs: z
      .array(
        z.strictObject({
          id: runIdSchema,
          count: z.number().int().min(1).max(10_000),
        }),
      )
      .min(1)
      .max(10_000),
  })
  .refine(pairedProjectIdentity, "Name the project instance with its database epoch")
  .refine(
    (request) => new Set(request.runs.map((run) => run.id)).size === request.runs.length,
    "Duplicate session IDs",
  )
  .refine(
    (request) => request.runs.reduce((sum, run) => sum + run.count, 0) <= 10_000,
    "Extraction supports at most 10,000 events",
  );
export type MemoryExtractionRequest = z.infer<typeof memoryExtractionSchema>;
export interface MemoryExtractionResult {
  statements: string[];
  eventCount: number;
}
export const parseMemoryExtraction = (value: unknown): MemoryExtractionRequest =>
  parseValue(memoryExtractionSchema, value);
export const parseMemoryRequestId = (value: unknown): string =>
  parseValue(memoryRequestIdSchema, value);

const searchSummarySchema = z.strictObject({
  requestId: memoryRequestIdSchema,
  searchId: memoryRequestIdSchema,
  databaseEpoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
export type SearchSummaryRequest = z.infer<typeof searchSummarySchema>;
export interface SearchSummaryResult {
  requestId: string;
  text: string;
  sources: import("../contracts/index.js").ProjectSearchSource[];
}
export const parseSearchSummary = (value: unknown): SearchSummaryRequest =>
  parseValue(searchSummarySchema, value);
export const parseSearchSummaryRequestId = (value: unknown): string =>
  parseValue(memoryRequestIdSchema, value);
const deliveredTextSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const parseDeliveredText = (value: unknown): string =>
  parseValue(deliveredTextSchema, value);

export type {
  McpAuthenticationRequest,
  McpAuthenticationResponse,
  McpRuntimeRequest,
  McpRuntimeResponse,
} from "../contracts/index.js";
export {
  decodeMcpText,
  encodeMcpText,
  MCP_COMPLETION_SCHEMA,
  MCP_CONNECTOR_TEMPLATES,
  MCP_EMPTY_TEXT,
  type McpBackupEntry,
  type McpBackupPreview,
  type McpBackupRequest,
  type McpFailure,
  type McpManagementRead,
  type McpManagementResult,
  type McpManagementTarget,
  type McpManagementTargets,
  type McpMovePreview,
  type McpMovePreviewRequest,
  type McpMoveRequest,
  type McpRecoveryRequest,
  type McpRecoveryResponse,
  type McpRecoveryReview,
  type McpResetPreview,
  type McpResetRequest,
  type McpResetSelection,
  type McpRestore,
  type McpSaveRequest,
  type McpSaveText,
  type McpTargetAddress,
  type McpTextRead,
  type McpTroubleshootingReport,
  mcpAuthenticationRequestSchema,
  mcpBackupSchema,
  mcpFailure,
  mcpFailureGuidance,
  mcpMovePreviewSchema,
  mcpMoveSchema,
  mcpRecoveryRequestSchema,
  mcpResetPreviewSchema,
  mcpResetSchema,
  mcpRestoreSchema,
  mcpRuntimeRequestSchema,
  mcpSaveSchema,
  mcpSaveTextSchema,
  mcpTargetSchema,
  mcpTroubleshootingReportSchema,
  parseMcpDefinitionText,
  parseMcpManagement,
} from "../contracts/index.js";
export * from "./gateway.js";
export * from "./operations.js";
export * from "./preview.js";
export * from "./reviews.js";
export { parseTaskAction, type TaskAction, type TaskView } from "./tasks.js";
export * from "./web-server.js";
export * from "./workflows.js";
