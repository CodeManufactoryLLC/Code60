import { createHash } from "node:crypto";
import {
  type AgentApp,
  type ContentBlock,
  client,
  type McpServer,
  methods,
  type NewSessionRequest,
  PROTOCOL_VERSION,
  type PromptResponse,
  RequestError,
  type SessionUpdate,
  type Stream,
} from "@agentclientprotocol/sdk";
import {
  ACP_PROTOCOL_VERSIONS,
  AGENT_NOTICE_LIMITS,
  CODE_MODE_EXECUTE_TOOL,
  CODE_MODE_LIMITS,
  type CompactionStatus,
  codeModeScriptKey,
  compactionStatusSchema,
  emitMissionControlEvent,
  emitUsage,
  type MissionControlEventSink,
  type ModeChange,
  type NoticeSeverity,
  noticeSeveritySchema,
  type SessionState,
  signInRequiredMessage,
  supportsModeChange,
  type UsageAttribution,
  type UsageSink,
  usageLimitMessage,
} from "../contracts/index.js";
import { devTelemetry, telemetryPreview, userErrorMessage } from "../platform/index.js";
import { ImageRedactor } from "./image-redaction.js";
import { mapPlan } from "./plan.js";
import { SessionStateTracker } from "./session-state.js";
import { toolDetails } from "./tool-details.js";
import type { AgentMcpServer } from "./types.js";
import {
  type AgentUpdate,
  type PermissionAnswer,
  type PermissionHandler,
  type PromptImage,
  type RawAcpUpdate,
  type StopReason,
  TOOL_KINDS,
  type ToolKind,
} from "./types.js";
import { SessionUsageCollector } from "./usage-collector.js";

const AUTH_REQUIRED = -32000;
/** JSON-RPC "resource not found"; on restore it means the agent no longer has the session. */
const RESOURCE_NOT_FOUND = -32002;
/** Still unstable in ACP, so the stable SDK entry point types neither the method nor its capability. */
const AUTH_STATUS = "auth/status";

function advertisesAuthStatus(capabilities: unknown): boolean {
  const auth = (capabilities as { auth?: { status?: unknown } | null } | null | undefined)?.auth;
  return auth?.status != null;
}

export interface AcpSession {
  readonly restoreSupported: boolean;
  /** Whether the agent advertises ACP `sessionCapabilities.close`. */
  readonly closeSupported: boolean;
  readonly sessionId: string;
  readonly sessionState: SessionState;
  setMode(change: ModeChange): Promise<void>;
  readonly closed: Promise<void>;
  readonly imageSupported: boolean;
  prompt(text: string, images?: readonly PromptImage[], accepted?: () => void): Promise<StopReason>;
  cancel(): Promise<void>;
  close(): void;
  /**
   * Best-effort ACP `session/close`, bounded by `timeoutMs`. Skipped when the agent does not
   * advertise close, a turn or mode change is running, `timeoutMs <= 0`, or the transport has
   * ended. Never throws.
   */
  shutdown(timeoutMs: number): Promise<void>;
  onUpdate(listener: (update: AgentUpdate) => void): () => void;
  onPermission(handler: PermissionHandler): void;
}

export interface OpenSessionOptions {
  cwd: string;
  agentName: string;
  /** Resolves with an error when the transport is gone, such as when the agent process exits. */
  terminated?: Promise<Error>;
  mcpServers?: readonly AgentMcpServer[];
  /** Sent as ACP `clientInfo` when given. */
  clientVersion?: string;
  /** Optional best-effort sink for quantitative per-turn usage telemetry. */
  usage?: UsageSink;
  /** Optional best-effort sink for live Mission Control event counters. */
  telemetry?: MissionControlEventSink;
  /** Internal attribution metadata attached to usage observations. */
  usageAttribution?: UsageAttribution;
}

export interface RestoreSessionOptions extends OpenSessionOptions {
  sessionId: string;
}

/**
 * Whether a provider error reports the operating system's "file name too long" code. Agents that
 * store sessions under a name derived from the working directory fail this way on a long path.
 * Only the fixed code is read; the rest of the error, which can hold private paths, is discarded.
 */
function nameTooLong(error: unknown): boolean {
  try {
    const text =
      error instanceof Error ? `${error.message} ${JSON.stringify(error)}` : JSON.stringify(error);
    return typeof text === "string" && text.includes("ENAMETOOLONG");
  } catch {
    return false;
  }
}

export class AcpError extends Error {
  constructor(
    message: string,
    readonly authRequired = false,
    /**
     * The provider's own words for the failure, redacted and bounded, for the person
     * only: shown in their transcript, never in `message`, a run's reason, or anything an agent reads.
     */
    readonly detail?: string,
    /** Structured quota refusal, independent of the provider's private diagnostic text. */
    readonly usageLimited = false,
  ) {
    super(message);
    this.name = "AcpError";
  }
}

/**
 * A provider error's own text, as the person may see it: its message and any text it sent with
 * it as JSON-RPC error data, redacted and bounded.
 */
function providerDetail(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const parts = [error.message];
  const data: unknown = (error as { data?: unknown }).data;
  if (typeof data === "string") parts.push(data);
  else if (data && typeof data === "object")
    for (const key of ["message", "details", "detail", "error"]) {
      const value = (data as Record<string, unknown>)[key];
      if (typeof value === "string" && !parts.includes(value)) parts.push(value);
    }
  return userErrorMessage(parts.filter((part) => part.trim() !== "").join("\n"));
}

/** A clock time, with an optional English date before it, as Codex writes when a limit resets. */
const RESET_TIME =
  /\btry again at ((?:[A-Z][a-z]{2} \d{1,2}(?:st|nd|rd|th), \d{4} )?\d{1,2}:\d{2} [AP]M)\b/;

/**
 * Whether a provider refused because the account's usage limit is reached, and when it resets if
 * the provider says so. Kiro and Codex name the cause in a structured field. Droid only marks the
 * request as rejected, so its wording is read too, and only beside that mark: provider text can
 * echo a prompt. The one piece of text returned is a time in a fixed format.
 */
function usageLimit(error: unknown): { resetsAt?: string } | undefined {
  if (!(error instanceof RequestError)) return undefined;
  const data = object(error.data);
  const text =
    typeof data.message === "string" ? `${error.message}\n${data.message}` : error.message;
  const limited =
    data.errorKind === "rate_limit" ||
    data.errorType === "UsageLimitReachedError" ||
    data.codexErrorInfo === "usageLimitExceeded" ||
    (data.reason === "model_request_rejected" && /\busage limit\b/i.test(text));
  if (!limited) return undefined;
  const resetsAt = RESET_TIME.exec(text)?.[1];
  return resetsAt === undefined ? {} : { resetsAt };
}

export class AcpRestoreUnavailableError extends AcpError {
  constructor(message: string) {
    super(message);
    this.name = "AcpRestoreUnavailableError";
  }
}

export type RestoreMethod = "resume" | "load" | undefined;

/** ACP v1 prefers `session/resume`, with `session/load` as the transcript-replaying fallback. */
export function restoreMethod(capabilities: {
  loadSession?: boolean | undefined;
  sessionCapabilities?: { resume?: unknown } | undefined;
}): RestoreMethod {
  if (capabilities.sessionCapabilities?.resume != null) return "resume";
  if (capabilities.loadSession === true) return "load";
  return undefined;
}

export function toToolKind(kind: unknown): ToolKind {
  return typeof kind === "string" && (TOOL_KINDS as readonly string[]).includes(kind)
    ? (kind as ToolKind)
    : "other";
}

interface KnownToolCall extends ReturnType<typeof toolDetails> {
  title: string;
  kind: ToolKind;
  status: string;
  mcp?: { server?: string } | undefined;
  /** A Code Mode script, kept for its permission request; omitted from RunEvents. */
  script?: string | undefined;
  /** Internal structured MCP tool name for permission matching; omitted from RunEvents. */
  mcpTool?: string | undefined;
  /** The digest of the call's latest reported input (`inputDigestOf`); omitted from RunEvents. */
  inputDigest?: string | undefined;
}

/** The same value with every object's keys in sorted order, so equal inputs serialize equally. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return Object.fromEntries(entries.map(([key, item]) => [key, canonical(item)]));
}

/**
 * A SHA-256 digest of a tool call's exact input as canonical JSON, for matching a session rule
 * to the same request only. Undefined when the agent reported no input, so such a
 * request can never match a rule.
 */
function inputDigestOf(rawInput: unknown): string | undefined {
  if (rawInput === undefined || rawInput === null) return undefined;
  let text: string | undefined;
  try {
    text = JSON.stringify(canonical(rawInput));
  } catch {
    return undefined;
  }
  return text === undefined ? undefined : createHash("sha256").update(text).digest("hex");
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Antigravity's provider id, as a session's `agentName` carries it. */
const ANTIGRAVITY = "antigravity";

/**
 * Only documented adapter metadata, programmatic names and the envelope a provider's own MCP
 * call tool carries; never titles or the called tool's arguments.
 */
function mcpAttribution(
  update: { rawInput?: unknown; name?: unknown; _meta?: unknown },
  /** The session's provider, as `agentName` names it. */
  provider?: string,
  /** What is already known of this call, kept when an update repeats less of it. */
  known?: KnownToolCall,
): { mcp: { server?: string } | undefined; mcpTool?: string | undefined } | undefined {
  const meta = object(update._meta);
  const airMcp = object(object(object(meta.jetbrains).air).mcp);
  const claude = object(meta.claudeCode);
  const name = update.name ?? claude.toolName;
  const match = typeof name === "string" ? /^mcp__([^\r\n]+?)__([^\r\n]+)$/.exec(name) : null;
  // Codex ACP marks the call and puts the server and tool beside (never
  // inside) its arguments. Its permission request carries only the call ID.
  const envelope = object(update.rawInput);
  const codex =
    meta.is_mcp_tool_call === true &&
    name === undefined &&
    airMcp.server === undefined &&
    airMcp.tool === undefined &&
    typeof envelope.server === "string" &&
    typeof envelope.tool === "string" &&
    Object.hasOwn(envelope, "arguments")
      ? envelope
      : undefined;
  // Antigravity sends no metadata, only programmatic names, so its two forms are read in its
  // own sessions only: in another provider's session these are ordinary tool names. A tool it
  // loads on demand is called through its own `call_mcp_tool`, which puts the server and tool
  // beside (never inside) the called tool's arguments. A tool it loads up front is named
  // `mcp_<server>_<tool>`; a server name may itself hold an underscore, so that name marks the
  // call and names neither part.
  const ownForms = provider === ANTIGRAVITY;
  const lazy = ownForms && name === "call_mcp_tool";
  const eager =
    ownForms && typeof name === "string" && /^mcp_[^_\r\n][^\r\n]*_[^\r\n]+$/.test(name);
  // An update or a permission request may repeat the name without the envelope: that says
  // nothing new, so what the call's own envelope said stands.
  if (lazy && (update.rawInput === undefined || update.rawInput === null) && known?.mcp)
    return { mcp: known.mcp, mcpTool: known.mcpTool };
  const antigravity =
    lazy &&
    typeof envelope.ServerName === "string" &&
    typeof envelope.ToolName === "string" &&
    Object.hasOwn(envelope, "Arguments")
      ? envelope
      : undefined;
  const reported = airMcp.server ?? match?.[1] ?? codex?.server ?? antigravity?.ServerName;
  const reportedTool = airMcp.tool ?? match?.[2] ?? codex?.tool ?? antigravity?.ToolName;
  const identified =
    meta.is_mcp_tool_call === true ||
    typeof airMcp.tool === "string" ||
    match !== null ||
    lazy ||
    eager;
  if (identified) {
    // Names are display labels, not URLs, credentials or arbitrary payloads.
    const server =
      typeof reported === "string" && /^[a-zA-Z0-9_.-]{1,128}$/.test(reported)
        ? reported
        : undefined;
    const tool =
      typeof reportedTool === "string" && /^[a-zA-Z0-9_.-]{1,128}$/.test(reportedTool)
        ? reportedTool
        : undefined;
    return {
      mcp: server === undefined ? {} : { server },
      ...(tool === undefined ? {} : { mcpTool: tool }),
    };
  }
  // A corrected programmatic name can explicitly replace earlier attribution.
  return typeof name === "string" ? { mcp: undefined, mcpTool: undefined } : undefined;
}

/**
 * The script of a Code Mode call, so the person asked to approve it can read what it will do.
 * It is the only tool argument a permission request carries, and it is never written to a
 * record or a log.
 */
function scriptOf(tool: string | undefined, rawInput: unknown): string | undefined {
  if (tool !== CODE_MODE_EXECUTE_TOOL) return undefined;
  const code = object(rawInput).code;
  return typeof code === "string" && code.length > 0
    ? code.slice(0, CODE_MODE_LIMITS.scriptBytes)
    : undefined;
}

/**
 * Marks a typed tool call update as a Code Mode script call, with a key derived from its script
 * when the provider sent one. The run uses the mark to tie the script's own tool calls to this
 * call and removes it before the update is saved.
 */
function scriptCallMark(call: KnownToolCall): { codeMode?: { key?: string } } {
  if (call.mcpTool !== CODE_MODE_EXECUTE_TOOL) return {};
  return { codeMode: call.script === undefined ? {} : { key: codeModeScriptKey(call.script) } };
}

/** What is known of one context compaction, merged from its patches and summary chunks. */
export interface KnownCompaction {
  status: CompactionStatus;
  summary: string;
  error?: string | undefined;
}

/** Keeps at most `limit` characters, without leaving half of a surrogate pair at the end. */
function clip(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "");
}

/** The plain text of content blocks; other kinds of content are not shown. */
function plainText(blocks: readonly ContentBlock[]): string {
  return blocks.map((block) => (block.type === "text" ? block.text : "")).join("");
}

function compactionUpdate(compactionId: string, known: KnownCompaction): AgentUpdate {
  return {
    type: "compaction",
    compactionId,
    status: known.status,
    ...(known.summary.trim() ? { summary: known.summary } : {}),
    ...(known.error?.trim() ? { error: known.error } : {}),
  };
}

/**
 * Translates a notice. Its text is untrusted agent output: it is kept apart from the agent's
 * messages, clipped, and only ever shown as text.
 */
function mapNotice(update: {
  severity?: unknown;
  title?: unknown;
  description?: unknown;
}): AgentUpdate | undefined {
  const title = typeof update.title === "string" ? update.title.trim() : "";
  if (!title) return undefined;
  const parsed = noticeSeveritySchema.safeParse(update.severity);
  const severity: NoticeSeverity = parsed.success ? parsed.data : "info";
  const description =
    typeof update.description === "string" && update.description.trim()
      ? clip(update.description, AGENT_NOTICE_LIMITS.description)
      : undefined;
  return {
    type: "notice",
    severity,
    title: clip(title, AGENT_NOTICE_LIMITS.title),
    ...(description === undefined ? {} : { description }),
  };
}

/** Upper bound on one raw update's stored JSON text, in UTF-8 bytes. */
export const RAW_UPDATE_LIMIT = 256 * 1024;

/** Keeps an ACP update verbatim, clipping its JSON text so one update cannot grow the log unbounded. */
export function rawUpdate(update: SessionUpdate): RawAcpUpdate {
  const payload = JSON.stringify(update, (_key, value) =>
    value?.type === "image" ? { ...value, data: "[image omitted]" } : value,
  );
  const bytes = new TextEncoder().encode(payload);
  const name = (update as { sessionUpdate?: unknown }).sessionUpdate;
  const raw = {
    type: "acp" as const,
    update: typeof name === "string" ? name : "unknown",
    size: bytes.length,
  };
  if (bytes.length <= RAW_UPDATE_LIMIT) return { ...raw, payload };
  // Streaming decode omits an incomplete trailing code point without dropping literal U+FFFD.
  const clipped = new TextDecoder().decode(bytes.subarray(0, RAW_UPDATE_LIMIT), { stream: true });
  return { ...raw, payload: clipped, truncated: true };
}

/**
 * The image content blocks of one ACP update: an agent message chunk that is an image, or the
 * images in a tool call's content. `seen` holds the images each tool call already showed, because
 * a tool call update resends its whole content.
 */
export function imageContents(
  update: SessionUpdate,
  seen: Set<string> = new Set(),
): Extract<AgentUpdate, { type: "imageContent" }>[] {
  const image = (block: unknown) => {
    const value = block as { type?: unknown; data?: unknown; mimeType?: unknown } | null;
    // Data that is not base64, such as a redaction marker, is never shown.
    return value?.type === "image" &&
      typeof value.data === "string" &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(value.data)
      ? { type: "imageContent" as const, mimeType: String(value.mimeType ?? ""), data: value.data }
      : undefined;
  };
  if (update.sessionUpdate === "agent_message_chunk") {
    const found = image(update.content);
    return found ? [found] : [];
  }
  if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update")
    return [];
  const found: Extract<AgentUpdate, { type: "imageContent" }>[] = [];
  for (const item of update.content ?? []) {
    const block = item.type === "content" ? image(item.content) : undefined;
    if (!block) continue;
    const key = `${update.toolCallId}\u0000${createHash("sha256").update(block.data).digest("hex")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(block);
  }
  return found;
}

/** Translates one ACP session update. Returns undefined for updates the tool does not use. */
export function mapUpdate(
  update: SessionUpdate,
  toolCalls: Map<string, KnownToolCall>,
  compactions: Map<string, KnownCompaction> = new Map(),
  /** The session's provider; some attribution forms belong to one provider only. */
  provider?: string,
): AgentUpdate | undefined {
  switch (update.sessionUpdate) {
    case "notice":
      return mapNotice(update);
    case "compaction_update": {
      // `summary` and `error` are patches: omitted keeps the stored value, null clears it.
      const known = compactions.get(update.compactionId) ?? {
        status: "in_progress",
        summary: "",
      };
      const status = compactionStatusSchema.safeParse(update.status);
      const next: KnownCompaction = {
        ...known,
        status: status.success ? status.data : "in_progress",
      };
      if (update.summary !== undefined)
        next.summary = clip(plainText(update.summary ?? []), AGENT_NOTICE_LIMITS.summary);
      if (update.error !== undefined) {
        if (typeof update.error === "string" && update.error.trim())
          next.error = clip(update.error, AGENT_NOTICE_LIMITS.description);
        else delete next.error;
      }
      compactions.set(update.compactionId, next);
      return compactionUpdate(update.compactionId, next);
    }
    case "compaction_summary_chunk": {
      const text = plainText([update.content]);
      const known = compactions.get(update.compactionId);
      if (known) {
        // The summary is shown with the compaction's next status, not once per chunk.
        known.summary = clip(known.summary + text, AGENT_NOTICE_LIMITS.summary);
        return undefined;
      }
      // A first-seen ID starts an in-progress compaction.
      const created: KnownCompaction = {
        status: "in_progress",
        summary: clip(text, AGENT_NOTICE_LIMITS.summary),
      };
      compactions.set(update.compactionId, created);
      return compactionUpdate(update.compactionId, created);
    }
    case "plan":
      return mapPlan(update);
    case "agent_message_chunk":
    case "agent_thought_chunk": {
      if (update.content.type !== "text") return undefined;
      if (update.sessionUpdate === "agent_message_chunk") {
        return {
          type: "message",
          text: update.content.text,
          ...(update.messageId !== undefined ? { messageId: update.messageId } : {}),
        };
      }
      return { type: "thought", text: update.content.text };
    }
    case "tool_call": {
      const call: KnownToolCall = {
        title: update.title,
        kind: toToolKind(update.kind),
        status: update.status ?? "pending",
        ...mcpAttribution(update, provider),
      };
      if (call.mcp === undefined) delete call.mcp;
      if (call.mcpTool === undefined) delete call.mcpTool;
      const script = scriptOf(call.mcpTool, update.rawInput);
      if (script !== undefined) call.script = script;
      const digest = inputDigestOf(update.rawInput);
      if (digest !== undefined) call.inputDigest = digest;
      Object.assign(call, toolDetails(update, undefined, call.mcpTool === CODE_MODE_EXECUTE_TOOL));
      toolCalls.set(update.toolCallId, call);
      const { mcpTool: _tool, script: _script, inputDigest: _digest, ...emitted } = call;
      const codeMode = scriptCallMark(call);
      return { type: "toolCall", toolCallId: update.toolCallId, ...emitted, ...codeMode };
    }
    case "tool_call_update": {
      const known = toolCalls.get(update.toolCallId);
      const call: KnownToolCall = {
        title: update.title ?? known?.title ?? update.toolCallId,
        kind: update.kind != null ? toToolKind(update.kind) : (known?.kind ?? "other"),
        status: update.status ?? known?.status ?? "pending",
        ...(known?.mcp === undefined ? {} : { mcp: known.mcp }),
        ...(known?.mcpTool === undefined ? {} : { mcpTool: known.mcpTool }),
        ...mcpAttribution(update, provider, known),
      };
      if (call.mcp === undefined) delete call.mcp;
      if (call.mcpTool === undefined) delete call.mcpTool;
      const script =
        scriptOf(call.mcpTool, update.rawInput) ??
        (call.mcpTool === CODE_MODE_EXECUTE_TOOL ? known?.script : undefined);
      if (script !== undefined) call.script = script;
      Object.assign(call, toolDetails(update, known, call.mcpTool === CODE_MODE_EXECUTE_TOOL));
      const digest = inputDigestOf(update.rawInput) ?? known?.inputDigest;
      if (digest !== undefined) call.inputDigest = digest;
      toolCalls.set(update.toolCallId, call);
      const { mcpTool: _tool, script: _script, inputDigest: _digest, ...emitted } = call;
      const codeMode = scriptCallMark(call);
      return { type: "toolCall", toolCallId: update.toolCallId, ...emitted, ...codeMode };
    }
    default:
      return undefined;
  }
}

/**
 * Forgets a tool call once it has completed or failed, with the keys of the images it showed.
 * ACP sends nothing more for a finished call, and a Code Mode entry holds its whole script, so a
 * long session would otherwise keep every call it ever made (#685). Should an agent still send a
 * late update or permission request for a finished call, it is named by its raw id and carries no
 * script; that is intended.
 */
export function forgetFinishedToolCall(
  update: SessionUpdate,
  toolCalls: Map<string, unknown>,
  shownImages: Set<string>,
): void {
  if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return;
  if (update.status !== "completed" && update.status !== "failed") return;
  toolCalls.delete(update.toolCallId);
  const prefix = `${update.toolCallId}\u0000`;
  for (const key of shownImages) if (key.startsWith(prefix)) shownImages.delete(key);
}

/**
 * Races each request against the promises that end a session. `Promise.race` would leave one
 * reaction per request on promises that stay pending for the session's life, and each reaction
 * keeps the settled request's result reachable until the session ends (#685).
 */
export function sessionRace(
  ends: readonly Promise<never>[],
): <T>(promise: Promise<T>) => Promise<T> {
  const waiting = new Set<(error: unknown) => void>();
  let ended = false;
  for (const end of ends)
    end.catch((error: unknown) => {
      ended = true;
      for (const reject of waiting) reject(error);
      waiting.clear();
    });
  return <T>(promise: Promise<T>) => {
    // Once the session has ended, every request fails at once, as before.
    if (ended) return Promise.race([promise, ...ends]);
    return new Promise<T>((resolve, reject) => {
      waiting.add(reject);
      promise.then(
        (value) => {
          waiting.delete(reject);
          resolve(value);
        },
        (error: unknown) => {
          waiting.delete(reject);
          reject(error);
        },
      );
    });
  };
}

function isAuthError(error: unknown): boolean {
  return error instanceof RequestError && error.code === AUTH_REQUIRED;
}

function authMessage(agentName: string): string {
  return signInRequiredMessage(agentName);
}

const CANCELLED = { outcome: { outcome: "cancelled" as const } };

function acpMcpServers(
  servers: readonly AgentMcpServer[] | undefined,
): NewSessionRequest["mcpServers"] {
  return (servers ?? []).map((server) =>
    "command" in server
      ? {
          name: server.name,
          command: server.command,
          args: [...server.args],
          env: server.env.map(({ name, value }) => ({ name, value })),
        }
      : {
          name: server.name,
          type: server.type,
          url: server.url,
          headers: server.headers.map(({ name, value }) => ({ name, value })),
        },
  ) satisfies McpServer[];
}

export const ACP_PROTOCOL_VERSION: number = PROTOCOL_VERSION;

/** Initializes ACP over `target` and creates a session rooted at `cwd`. */
export async function openSession(
  target: Stream | AgentApp,
  options: OpenSessionOptions,
): Promise<AcpSession> {
  return connectSession(target, options);
}

/** Initializes ACP and restores a previously saved session, without creating a new one. */
export async function restoreSession(
  target: Stream | AgentApp,
  options: RestoreSessionOptions,
): Promise<AcpSession> {
  return connectSession(target, options, options.sessionId);
}

async function connectSession(
  target: Stream | AgentApp,
  options: OpenSessionOptions,
  restoreId?: string,
): Promise<AcpSession> {
  const listeners = new Set<(update: AgentUpdate) => void>();
  const toolCalls = new Map<string, KnownToolCall>();
  const compactions = new Map<string, KnownCompaction>();
  const shownToolImages = new Set<string>();
  const pendingPermissions = new Set<AbortController>();
  let permissionHandler: PermissionHandler | undefined;
  let sessionId: string | undefined;
  let rejectStartupAuth: (error: Error) => void = () => {};
  const startupAuth = new Promise<never>((_, reject) => {
    rejectStartupAuth = reject;
  });
  startupAuth.catch(() => {});
  let busy = false;
  let imageCapable = false;
  let modelAllowsImages = true;
  let imageTurn = false;
  // Created by the first image prompt and kept for the session's life: the provider holds the
  // image in context, so any later output can echo it, even after a cancelled turn.
  let redactor: ImageRedactor | undefined;
  let acknowledge: (() => void) | undefined;
  function trackModel(options: readonly { id: string; _meta?: unknown }[] | null | undefined) {
    const model = options?.find((option) => option.id === "model");
    if (model) modelAllowsImages = object(object(model._meta).code60).image !== false;
  }
  let turnCancelled = false;
  let suppressUpdates = false;
  const state = new SessionStateTracker();
  const usageCollector = options.usage
    ? new SessionUsageCollector(options.agentName, options.usageAttribution)
    : undefined;
  const baseTelemetryMeta = (activeSessionId?: string) => ({
    agent: options.agentName,
    surface: options.usageAttribution?.surface,
    sessionId: activeSessionId ?? sessionId,
  });
  let modeRequest: AbortController | undefined;
  let modeRevision = 0;
  const early: { sessionId: string; update: SessionUpdate }[] = [];
  let earlyBytes = 0;
  const startupRaw: RawAcpUpdate[] = [];
  let startupRawBytes = 0;
  const retainRaw = (raw: RawAcpUpdate) => {
    const bytes = new TextEncoder().encode(raw.payload).length;
    if (startupRaw.length < 128 && startupRawBytes + bytes <= RAW_UPDATE_LIMIT) {
      startupRaw.push(raw);
      startupRawBytes += bytes;
    }
  };
  const publishState = (previous: SessionState) => {
    if (JSON.stringify(previous) === JSON.stringify(state.state)) return;
    for (const listener of listeners) listener({ type: "sessionState", state: state.state });
  };
  const trackState = (update: SessionUpdate) => {
    const previous = state.state;
    state.update(update);
    if (update.sessionUpdate === "config_option_update") trackModel(update.configOptions);
    if (
      update.sessionUpdate === "config_option_update" ||
      update.sessionUpdate === "current_mode_update"
    )
      modeRevision++;
    if (!suppressUpdates) publishState(previous);
  };

  /** Publishes text a redactor held back at a chunk boundary, before the turn ends. */
  function flushRedacted() {
    for (const tail of redactor?.finish() ?? []) publishUpdate(tail);
  }

  /** Publishes one update, already redacted when this session has sent an image. */
  function publishUpdate(safe: SessionUpdate, original: SessionUpdate = safe) {
    trackState(safe);
    // Tool-call state must track replayed history even when the replay itself is suppressed.
    // Permission matching and script attribution need the exact original input.
    const source =
      "rawInput" in original && safe !== original ? { ...safe, rawInput: original.rawInput } : safe;
    const update = mapUpdate(source as SessionUpdate, toolCalls, compactions, options.agentName);
    if (suppressUpdates) {
      if (safe.sessionUpdate === "usage_update") {
        usageCollector?.observeUpdate(safe, 0);
      }
      forgetFinishedToolCall(safe, toolCalls, shownToolImages);
      return;
    }
    // Raw events also go to disk. Never duplicate a Code Mode script or its
    // echoed output there. Attribution and permission handling keep the original.
    const raw = rawUpdate(
      update?.type === "toolCall" &&
        update.codeMode &&
        (safe.sessionUpdate === "tool_call" || safe.sessionUpdate === "tool_call_update")
        ? { ...safe, rawInput: undefined, rawOutput: undefined, content: [] }
        : safe,
    );
    usageCollector?.observeUpdate(safe, raw.size);
    const isToolCall = safe.sessionUpdate === "tool_call";
    const isThought = !isToolCall && update?.type === "thought";
    const baseMeta = baseTelemetryMeta();
    emitMissionControlEvent(options.telemetry, "acp_payload", {
      ...baseMeta,
      updateType: raw.update,
      sizeBytes: raw.size,
      summary: `${raw.update}, ${raw.size.toLocaleString("en-US")} B`,
      recordInStream: !isToolCall && !isThought,
    });
    if (safe.sessionUpdate === "tool_call") {
      const toolTitle = update?.type === "toolCall" ? update.title : safe.title;
      const toolStatus = update?.type === "toolCall" ? update.status : (safe.status ?? "pending");
      const toolKind = update?.type === "toolCall" ? update.kind : toToolKind(safe.kind);
      emitMissionControlEvent(options.telemetry, "tool_call", {
        ...baseMeta,
        updateType: raw.update,
        toolName: toolTitle,
        toolKind,
        status: toolStatus,
        summary: `${toolTitle || toolKind}${toolStatus ? `, ${toolStatus}` : ""}`,
      });
    } else if (isThought) {
      emitMissionControlEvent(options.telemetry, "thought", {
        ...baseMeta,
        updateType: raw.update,
        summary: update.text,
      });
    }
    if (listeners.size === 0) retainRaw(raw);
    // Image blocks come from the original update, under the redacted tool call id: fragment
    // redaction would corrupt unrelated images. An echo of an image the person sent is dropped
    // whole, so it is never shown or saved again.
    const images = imageContents(
      "toolCallId" in safe
        ? ({ ...original, toolCallId: safe.toolCallId } as SessionUpdate)
        : original,
      shownToolImages,
    ).filter((image) => !redactor?.sent(image.data));
    for (const listener of listeners) {
      listener(raw);
      if (update !== undefined) listener(update);
      for (const image of images) listener(image);
    }
    forgetFinishedToolCall(safe, toolCalls, shownToolImages);
  }

  const app = client({ name: "code60" })
    .onNotification(methods.client.session.update, ({ params }) => {
      if (sessionId === undefined) {
        // A new session may report state before its ID is returned. Retain only bounded
        // state notifications, and only apply them after matching the response's ID.
        if (
          [
            "available_commands_update",
            "usage_update",
            "config_option_update",
            "current_mode_update",
            "session_info_update",
          ].includes(params.update.sessionUpdate)
        ) {
          const bytes = new TextEncoder().encode(JSON.stringify(params)).length;
          if (early.length < 128 && earlyBytes + bytes <= RAW_UPDATE_LIMIT) {
            early.push(params);
            earlyBytes += bytes;
          }
        }
        return;
      }
      if (params.sessionId !== sessionId) return;
      // A message, thought or plan may just explain a subsequent refusal.
      // Some adapters report a native tool only through its update.
      if (
        params.update.sessionUpdate === "tool_call" ||
        params.update.sessionUpdate === "tool_call_update"
      )
        acknowledge?.();
      publishUpdate(redactor?.update(params.update) ?? params.update, params.update);
    })
    .onRequest(methods.client.elicitation.create, async () => {
      // Login belongs to explicit provider setup, never a connection probe or agent run.
      if (!sessionId && options.agentName === "droid")
        rejectStartupAuth(new AcpError(authMessage(options.agentName), true));
      return { action: "decline" as const };
    })
    .onRequest(methods.client.session.requestPermission, async ({ params, signal }) => {
      if (params.sessionId !== sessionId || permissionHandler === undefined) return CANCELLED;
      acknowledge?.();
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal.addEventListener("abort", abort, { once: true });
      pendingPermissions.add(controller);
      try {
        const { toolCall } = params;
        // What the person reads. Matching uses the request exactly as the agent sent it.
        const display = (value: string) => redactor?.text(value) ?? value;
        // Tool calls are recorded under the id as redacted in their updates, so the request
        // finds its call and names it the same way. The answer sent back carries the agent's own
        // option id, chosen below from its unredacted options.
        const shownId = display(toolCall.toolCallId);
        const known = toolCalls.get(shownId);
        const attr = mcpAttribution(
          toolCall as { name?: unknown; _meta?: unknown },
          options.agentName,
          known,
        );
        const mcpServer = attr !== undefined ? attr.mcp?.server : known?.mcp?.server;
        const mcpTool = attr !== undefined ? attr.mcpTool : known?.mcpTool;
        const mcp =
          mcpServer !== undefined || mcpTool !== undefined
            ? {
                ...(mcpServer === undefined ? {} : { server: mcpServer }),
                ...(mcpTool === undefined ? {} : { tool: mcpTool }),
              }
            : undefined;
        // A request names its script itself, or the tool call it follows did.
        const script =
          scriptOf(mcpTool, toolCall.rawInput) ??
          (mcpTool === CODE_MODE_EXECUTE_TOOL ? known?.script : undefined);
        // The request's own input, or the input of the tool call it follows.
        const inputDigest = inputDigestOf(toolCall.rawInput) ?? known?.inputDigest;
        const answer = await new Promise<PermissionAnswer | undefined>((resolve, reject) => {
          controller.signal.addEventListener("abort", () => resolve(undefined), { once: true });
          (permissionHandler as PermissionHandler)(
            {
              toolCallId: shownId,
              title: toolCall.title != null ? display(toolCall.title) : (known?.title ?? shownId),
              kind: toolCall.kind != null ? toToolKind(toolCall.kind) : (known?.kind ?? "other"),
              ...(mcp === undefined ? {} : { mcp }),
              ...(script === undefined ? {} : { script: display(script) }),
              ...(inputDigest === undefined ? {} : { inputDigest }),
              options: params.options.map((option) => ({
                optionId: display(option.optionId),
                name: display(option.name),
                kind: option.kind,
              })),
            },
            controller.signal,
          ).then(resolve, reject);
        });
        if (answer === undefined || controller.signal.aborted) return CANCELLED;
        // Only once-only options are ever selected, also for a request a session
        // rule of Code60's own allows; without one, cancel.
        const option = params.options.find(
          (o) => o.kind === (answer === "allow" ? "allow_once" : "reject_once"),
        );
        if (option === undefined) return CANCELLED;
        return { outcome: { outcome: "selected" as const, optionId: option.optionId } };
      } finally {
        signal.removeEventListener("abort", abort);
        pendingPermissions.delete(controller);
      }
    });

  const connection = app.connect(target as Stream);
  const ctx = connection.agent;
  // Contributor dev telemetry: each ACP request with its parameters and result.
  // Every argument (including request options with an abort signal) passes through unchanged.
  const request = ((method: string, params: unknown, ...rest: unknown[]) => {
    const pending = (
      ctx.request as (method: string, params: unknown, ...rest: unknown[]) => Promise<unknown>
    ).call(ctx, method, params, ...rest);
    const telemetry = devTelemetry();
    if (!telemetry.enabled || (imageTurn && method === methods.agent.session.prompt))
      return pending;
    const span = telemetry.span(
      "acp.request",
      { agent: options.agentName, method, params: telemetryPreview(params, 64 * 1024) },
      sessionId ? { sessionId } : undefined,
    );
    pending.then(
      (result) => span.end({ result: telemetryPreview(result, 64 * 1024) }),
      (error: unknown) => span.fail(error),
    );
    return pending;
  }) as typeof ctx.request;
  const terminated = new Promise<never>((_, reject) => {
    options.terminated?.then(reject);
    connection.closed.then(
      () => reject(new AcpError("the ACP connection closed")),
      () => reject(new AcpError("ACP transport failed")),
    );
  });
  // Callers only see this through races below; keep it from surfacing as unhandled.
  let transportEnded = false;
  terminated.catch(() => {
    transportEnded = true;
  });

  const raceSession = sessionRace([terminated, startupAuth]);
  const call = async <T>(promise: Promise<T>): Promise<T> => {
    try {
      return await raceSession(promise);
    } catch (error) {
      // The user sees a fixed message below; the contributor's agent sees the original error.
      if (!imageTurn)
        devTelemetry().error("acp.request_failed", error, { agent: options.agentName });
      // Before the sign-in check: Kiro reports a used-up allowance with the sign-in error code.
      const limit = usageLimit(error);
      if (limit)
        throw new AcpError(
          usageLimitMessage(options.agentName, limit.resetsAt),
          false,
          imageTurn ? undefined : providerDetail(error),
          true,
        );
      if (isAuthError(error)) throw new AcpError(authMessage(options.agentName), true);
      if (error instanceof AcpError) throw error;
      // Keep the SDK's fixed closure diagnostic and our own numeric process-exit context.
      if (error instanceof Error && error.message === "ACP connection closed")
        throw new AcpError("the ACP connection closed");
      if (error instanceof Error && /^agent exited with code \d+$/.test(error.message))
        throw new AcpError(error.message);
      // Provider errors can echo private prompts, tool payloads, or credentials, so the message,
      // which runs and agents report, is fixed. The path cause named here is recognized
      // by its error code alone. The provider's own words go only to the person, redacted.
      if (nameTooLong(error))
        throw new AcpError(
          `agent '${options.agentName}' could not use this working folder because its path is too long; move the project or Code60's data folder to a shorter path`,
        );
      throw new AcpError(
        "ACP request failed; check the agent's connection and configuration",
        false,
        imageTurn ? undefined : providerDetail(error),
      );
    }
  };

  let restoreSupported = false;
  let closeSupported = false;
  // Only the fixed error code is read; the provider's message can hold private paths.
  const restoreGone = (error: unknown): never => {
    if (error instanceof RequestError && error.code === RESOURCE_NOT_FOUND)
      throw new AcpRestoreUnavailableError(
        `agent '${options.agentName}' no longer has this session`,
      );
    throw error;
  };
  try {
    const init = await call(
      request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          // Notices and compactions arrive as their own updates, so an agent never has to write
          // them into its reply text.
          session: { notices: {}, compaction: {} },
          ...(options.agentName === "droid" ? { elicitation: { url: {} } } : {}),
        },
        ...(options.clientVersion === undefined
          ? {}
          : { clientInfo: { name: "code60", version: options.clientVersion } }),
      }),
    );
    if (!ACP_PROTOCOL_VERSIONS.includes(init.protocolVersion)) {
      // Per ACP, the agent answers with the requested version when it supports it.
      throw new AcpError(
        `agent '${options.agentName}' answered ACP protocol version ${Number(init.protocolVersion)}; Code60 supports ${ACP_PROTOCOL_VERSIONS.join(", ")}. Update Code60 or use a provider release that supports ACP v${PROTOCOL_VERSION}.`,
      );
    }
    imageCapable = init.agentCapabilities?.promptCapabilities?.image === true;
    restoreSupported = restoreMethod(init.agentCapabilities ?? {}) !== undefined;
    // `{}` advertises support; null or omitted does not.
    closeSupported = init.agentCapabilities?.sessionCapabilities?.close != null;
    for (const server of options.mcpServers ?? []) {
      if (
        (server.type === "http" || server.type === "sse") &&
        init.agentCapabilities?.mcpCapabilities?.[server.type] !== true
      ) {
        throw new AcpError(
          `agent '${options.agentName}' does not advertise support for ${server.type.toUpperCase()} MCP servers; use a provider that advertises this transport or change mcpServers in config.json`,
        );
      }
    }
    // Some adapters open a session while signed out and refuse only the first prompt, so a
    // connection check would pass. Trust the structured state they advertise instead.
    if (advertisesAuthStatus(init.agentCapabilities)) {
      const status = await call(request<{ state?: unknown } | null>(AUTH_STATUS, {}));
      if (status?.state === "unauthenticated")
        throw new AcpError(authMessage(options.agentName), true);
    }
    if (restoreId === undefined) {
      const session = await call(
        request(methods.agent.session.new, {
          cwd: options.cwd,
          mcpServers: acpMcpServers(options.mcpServers),
        }),
      );
      sessionId = session.sessionId;
      for (const entry of early)
        if (entry.sessionId === sessionId) {
          trackState(entry.update);
          const raw = rawUpdate(entry.update);
          usageCollector?.observeUpdate(entry.update, raw.size);
          retainRaw(raw);
        }
      early.length = 0;
      state.setup(session);
      trackModel(session.configOptions);
    } else {
      const method = restoreMethod(init.agentCapabilities ?? {});
      if (method === undefined) {
        throw new AcpRestoreUnavailableError(
          `agent '${options.agentName}' does not advertise ACP session restore`,
        );
      }
      sessionId = restoreId;
      if (method === "resume") {
        const response = await call(
          request(methods.agent.session.resume, {
            sessionId: restoreId,
            cwd: options.cwd,
            mcpServers: acpMcpServers(options.mcpServers),
          }).catch(restoreGone),
        );
        state.setup(response);
        trackModel(response.configOptions);
      } else {
        // session/load replays the full prior transcript before responding. Those notifications
        // are already present in the append-only run log, so do not append them again.
        suppressUpdates = true;
        try {
          const response = await call(
            request(methods.agent.session.load, {
              sessionId: restoreId,
              cwd: options.cwd,
              mcpServers: acpMcpServers(options.mcpServers),
            }).catch(restoreGone),
          );
          state.setup(response);
          trackModel(response.configOptions);
        } finally {
          suppressUpdates = false;
        }
      }
    }
  } catch (error) {
    connection.close();
    throw error;
  }
  const id = sessionId;

  return {
    sessionId: id,
    restoreSupported,
    closeSupported,
    get sessionState() {
      return state.state;
    },
    async setMode(change) {
      if (busy || modeRequest) throw new Error("the session is busy");
      if (!supportsModeChange(state.state, change))
        throw new Error("This session option is no longer available");
      const controller = new AbortController();
      modeRequest = controller;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 15_000);
      const revision = modeRevision;
      try {
        const requestOptions = { cancellationSignal: controller.signal, stopWaitingOnCancel: true };
        if (change.source === "config") {
          const response = await call(
            request(
              methods.agent.session.setConfigOption,
              {
                sessionId: id,
                configId: change.configId,
                value: change.value,
              },
              requestOptions,
            ),
          );
          const previous = state.state;
          trackModel(response.configOptions);
          state.config(response.configOptions);
          publishState(previous);
        } else {
          await call(
            request(
              methods.agent.session.setMode,
              { sessionId: id, modeId: change.value },
              requestOptions,
            ),
          );
          // A notification received during the request is newer authority than its empty response.
          if (modeRevision === revision) {
            const previous = state.state;
            state.confirmLegacy(change.value);
            publishState(previous);
          }
        }
      } catch (error) {
        if (timedOut) {
          const previous = state.state;
          state.unconfirmed();
          publishState(previous);
          throw new Error(
            "Session option change timed out; the current value is unconfirmed. Retry to confirm it.",
          );
        }
        throw error;
      } finally {
        clearTimeout(timer);
        if (modeRequest === controller) modeRequest = undefined;
      }
    },
    closed: connection.closed,
    get imageSupported() {
      return imageCapable && modelAllowsImages && !transportEnded;
    },
    async prompt(text, images, accepted) {
      if (images?.length && (!imageCapable || !modelAllowsImages || transportEnded))
        throw new Error("This session cannot receive images.");
      if (busy) throw new Error("a turn is already in progress");
      if (modeRequest) throw new Error("the session is busy");
      busy = true;
      imageTurn = !!images?.length;
      if (images?.length) {
        redactor ??= new ImageRedactor();
        redactor.add(images);
      }
      // Output that arrived after the previous turn ended may still hold a split tail.
      flushRedacted();
      acknowledge = accepted;
      turnCancelled = false;
      emitMissionControlEvent(options.telemetry, "turn_started", {
        ...baseTelemetryMeta(id),
        status: "started",
        summary: `Prompt dispatched (${text.length.toLocaleString("en-US")} chars)`,
      });
      usageCollector?.startTurn(text);
      let stopReason = "error";
      let rawResponse: unknown;
      try {
        const response = await call(
          request<PromptResponse>(methods.agent.session.prompt, {
            sessionId: id,
            prompt: [
              ...(text || !images?.length ? [{ type: "text" as const, text }] : []),
              ...(images ?? []).map(({ mimeType, data }) => ({
                type: "image" as const,
                mimeType,
                data,
              })),
            ],
          }),
        );
        if (response.stopReason !== "refusal" && response.stopReason !== "cancelled")
          acknowledge?.();
        rawResponse = response;
        stopReason = response.stopReason;
        return response.stopReason;
      } catch (error) {
        if (turnCancelled) stopReason = "cancelled";
        throw error;
      } finally {
        busy = false;
        imageTurn = false;
        acknowledge = undefined;
        flushRedacted();
        emitMissionControlEvent(options.telemetry, "turn_ended", {
          ...baseTelemetryMeta(id),
          status: stopReason,
          summary: `Turn ${stopReason}`,
        });
        const observation = usageCollector?.finishTurn({
          sessionId: id,
          model: state.state.model?.id ?? null,
          stopReason,
          rawResponse,
        });
        if (observation) emitUsage(options.usage, observation);
      }
    },
    async cancel() {
      if (busy) turnCancelled = true;
      for (const controller of pendingPermissions) controller.abort();
      await Promise.race([ctx.notify(methods.agent.session.cancel, { sessionId: id }), terminated]);
    },
    close() {
      modeRequest?.abort();
      connection.close();
    },
    async shutdown(timeoutMs) {
      if (!closeSupported || busy || modeRequest || !(timeoutMs > 0) || transportEnded) return;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve();
        }, timeoutMs);
      });
      try {
        const closing = request(
          methods.agent.session.close,
          { sessionId: id },
          { cancellationSignal: controller.signal, stopWaitingOnCancel: true },
        );
        closing.catch(() => {});
        await Promise.race([closing, timeout, terminated]);
      } catch {
        // Close is best effort; the caller stops the process regardless.
      } finally {
        clearTimeout(timer);
      }
    },
    onUpdate(listener) {
      listeners.add(listener);
      for (const raw of startupRaw.splice(0)) listener(raw);
      startupRawBytes = 0;
      return () => listeners.delete(listener);
    },
    onPermission(handler) {
      permissionHandler = handler;
    },
  };
}
