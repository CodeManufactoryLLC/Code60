export { TOOL_KINDS } from "../contracts/index.js";

import type {
  AgentPlanEntry,
  CompactionStatus,
  LogInput,
  ModeChange,
  NoticeSeverity,
  SessionState,
  StopReason,
  ToolDetails,
  ToolKind,
  UsageAttribution,
} from "../contracts/index.js";

export type { StopReason, ToolKind };

/** An ACP session update exactly as received, as JSON text clipped to `RAW_UPDATE_LIMIT` bytes. */
export interface RawAcpUpdate {
  type: "acp";
  /** The update's `sessionUpdate` name, such as `plan` or `usage_update`. */
  update: string;
  payload: string;
  /** Size of the complete JSON text in UTF-8 bytes, before clipping. */
  size: number;
  truncated?: true;
}

export type AgentUpdate =
  | { type: "message"; text: string; messageId?: string | null }
  | { type: "thought"; text: string }
  | (ToolDetails & {
      type: "toolCall";
      toolCallId: string;
      title: string;
      kind: ToolKind;
      status: string;
      /** Provider-reported attribution, never a server definition or permission grant. */
      mcp?: { server?: string } | undefined;
      /**
       * Present on a Code Mode script call, with a key derived from the script when the provider
       * sent it. For the run that owns the session only: it is removed before the update is saved.
       */
      codeMode?: { key?: string } | undefined;
    })
  /**
   * An ACP session notice. Its plain text is untrusted agent output: it is never part of the
   * agent's reply, and is shown only as text.
   */
  | { type: "notice"; severity: NoticeSeverity; title: string; description?: string }
  /**
   * The current state of one ACP context compaction, sent again whenever it changes. The summary
   * and error are untrusted agent output, shown only as text.
   */
  | {
      type: "compaction";
      compactionId: string;
      status: CompactionStatus;
      summary?: string;
      error?: string;
    }
  /**
   * The agent's whole plan, replacing the one before (an empty list clears it). Entry text is
   * untrusted agent output, shown only as text; `omitted` counts entries past the cap.
   */
  | { type: "plan"; entries: AgentPlanEntry[]; omitted?: number }
  | { type: "sessionState"; state: SessionState }
  /**
   * An ACP image content block the agent sent in a message or a tool result, base64 as received.
   * Untrusted: the run checks it by signature before showing it, and never saves it in an event.
   */
  | { type: "imageContent"; mimeType: string; data: string }
  | RawAcpUpdate;

/** One choice the agent offered for a permission request. */
interface PermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

export interface PermissionRequest {
  toolCallId: string;
  title: string;
  kind: ToolKind;
  /** Structured adapter-reported MCP attribution, never inferred from free-text titles. */
  mcp?: { server?: string; tool?: string } | undefined;
  /**
   * The script of a Code Mode call, for the person asked to approve it. Held in memory only:
   * it is never saved with the run or written to a log.
   */
  script?: string | undefined;
  /** The choices the agent offered, recorded for review; only "once" options are ever picked. */
  options?: readonly PermissionOption[];
  /**
   * A SHA-256 digest of the request's exact tool input in canonical JSON, so that a session rule
   * matches only the same input. Held in memory only: never saved, logged or sent
   * to the browser. Absent when the agent reported no input.
   */
  inputDigest?: string | undefined;
}

/**
 * Only allow or deny: no caller can name an option, so an always-allow option can never be
 * selected. The ACP client maps the answer to the matching once-only option.
 */
export type PermissionAnswer = "allow" | "deny";

/** Answers one permission request. `signal` aborts when the agent or a cancel withdraws it. */
export type PermissionHandler = (
  request: PermissionRequest,
  signal: AbortSignal,
) => Promise<PermissionAnswer>;

/** Client-provided MCP servers. An omitted type retains the built-in stdio contract. */
export type AgentMcpServer =
  | {
      type?: "stdio";
      name: string;
      command: string;
      args: readonly string[];
      env: readonly { name: string; value: string }[];
    }
  | {
      type: "http" | "sse";
      name: string;
      url: string;
      headers: readonly { name: string; value: string }[];
    };

export interface AgentSpec {
  /** Internal desktop-only correlation. Never transmitted to the provider. */
  diagnostic?: Pick<LogInput, "operationId" | "runId" | "projectId">;
  /** Internal usage attribution. Never transmitted to the provider. */
  usage?: UsageAttribution;
  /** Agent name from the config, used in error messages. */
  name: string;
  command: readonly [string, ...string[]];
  cwd: string;
  env?: Readonly<Record<string, string>>;
  /** MCP servers are supplied only for roles that explicitly request them. */
  mcpServers?: readonly AgentMcpServer[];
}

export interface PromptImage {
  readonly mimeType: "image/png" | "image/jpeg";
  readonly data: string;
}

export interface AgentSession {
  readonly imageSupported?: boolean;
  readonly restoreSupported?: boolean;
  /** ACP session identifier. Persist this to allow an explicit later restore attempt. */
  readonly sessionId: string;
  readonly sessionState?: SessionState;
  setMode?(change: ModeChange): Promise<void>;
  /** PID of the agent process, which is also its process group ID. */
  readonly pid: number;
  /** Resolves when the agent process has exited. */
  readonly exited: Promise<void>;
  /** Starts one turn. Rejects if a turn is already in progress, or if the agent exits or ACP fails. */
  prompt(text: string, images?: readonly PromptImage[], accepted?: () => void): Promise<StopReason>;
  /** Sends `session/cancel` and withdraws pending permission requests. */
  cancel(): Promise<void>;
  /** Stops the agent's whole process group: SIGTERM, then SIGKILL after `graceMs` (default 5 s). */
  stop(graceMs?: number): Promise<void>;
  /** The last 64 KiB of the agent's standard error. */
  stderrTail(): string;
  onUpdate(listener: (update: AgentUpdate) => void): () => void;
  onPermission(handler: PermissionHandler): void;
}

export interface Agents {
  /** Spawns the agent and opens an ACP session rooted at `spec.cwd`. Aborting `signal` stops it. */
  start(spec: AgentSpec, signal?: AbortSignal): Promise<AgentSession>;
  /** Spawns the configured agent and restores an existing ACP session. */
  restore?(spec: AgentSpec, sessionId: string, signal?: AbortSignal): Promise<AgentSession>;
}

/** The agent failed to start or the ACP session could not be opened. */
export class AgentStartError extends Error {
  constructor(
    message: string,
    readonly stderrTail: string,
    readonly authRequired = false,
    readonly restoreUnavailable = false,
    /** The provider's own words, redacted and bounded, for the person only. */
    readonly detail?: string,
  ) {
    super(message);
    this.name = "AgentStartError";
  }
}
