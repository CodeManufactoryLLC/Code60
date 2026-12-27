import { z } from "zod";
import {
  commandFieldsSchema,
  MCP_CONTROL_LIMITS,
  type McpControlTool,
  renderWorkerStallState,
  type WorkerStallKind,
} from "../bridge/index.js";
import type { RunEvent, RunStatus, StopReason } from "../core/index.js";
import { MCP_TEXT_LIMIT } from "./mcp-tables.js";

const scope = z.string().min(1).max(128);
const runId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "must be a run ID");
const prompt = z
  .string()
  .max(MCP_CONTROL_LIMITS.prompt)
  .refine((text) => text.trim().length > 0, "must not be empty");
const name = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (value) => [...value].every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127),
    "contains control characters",
  );
const target = z.strictObject({ scope, runId });
const gitAuthorField = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((value) => !/[\r\n\0<>]/.test(value), "contains disallowed characters");
const gitBranchName = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine(
    (value) =>
      !/[\s~^:?*[\]\\\0]/.test(value) &&
      !value.startsWith("-") &&
      !value.startsWith("/") &&
      !value.endsWith("/") &&
      !value.endsWith(".") &&
      !value.endsWith(".lock") &&
      !value.includes("..") &&
      !value.includes("//") &&
      !value.includes("@{"),
    "is not a valid branch name",
  );

const controlSchemas = {
  code60_create_command: commandFieldsSchema,
  code60_read_review: z.strictObject({ reviewId: z.string().uuid() }),
  code60_address_feedback: z.strictObject({
    scope,
    reviewId: z.string().uuid(),
    commentId: z.string().uuid(),
    note: z.string().min(1).max(2_000),
  }),
  code60_get_context: z.strictObject({}),
  code60_setup_git: z.strictObject({
    scope,
    action: z.enum(["inspect", "setup"]),
    commitEmpty: z.boolean().optional(),
    excludePaths: z.array(z.string().min(1).max(4096)).max(1_000).optional(),
    authorName: gitAuthorField.optional(),
    authorEmail: gitAuthorField.optional(),
    saveIdentity: z.enum(["local", "global"]).optional(),
    defaultBranch: gitBranchName.optional(),
    commitMessage: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine((value) => !/[\r\n\0]/.test(value), "must be a single line")
      .optional(),
  }),
  code60_dispatch_agent: z.strictObject({
    reviewId: z.string().uuid().optional(),
    label: name.optional(),
    scope,
    requestId: name.pipe(z.string().max(MCP_CONTROL_LIMITS.requestId)),
    provider: name.optional(),
    prompt,
    base: z
      .string()
      .min(1)
      .max(256)
      .refine((value) => value.trim() === value && !value.startsWith("-"), "is not a revision")
      .optional(),
    turnTimeout: z.string().min(1).max(64).optional(),
    exploratory: z.boolean().optional(),
    campaignTask: name.optional(),
  }),
  code60_list_agents: z.strictObject({}),
  code60_read_agent: z.strictObject({
    runId,
    cursor: z.number().int().min(0).max(1_000_000).optional(),
    limit: z.number().int().min(1).max(MCP_CONTROL_LIMITS.readLimit).optional(),
    tail: z.boolean().optional(),
  }),
  code60_send_agent: z.strictObject({
    scope,
    runId,
    prompt,
  }),
  code60_cancel_agent: target,
  code60_finish_agent: target,
  code60_stop_agent: target,
  code60_resume_agent: z.strictObject({
    scope,
    runId,
    prompt,
  }),
} satisfies Record<McpControlTool, z.ZodType>;

export type ControlArgs<T extends McpControlTool> = z.output<(typeof controlSchemas)[T]>;

const relayDispatchSchema = controlSchemas.code60_dispatch_agent
  .omit({ reviewId: true, campaignTask: true })
  .extend({
    cwd: z.string().min(1).max(32_768),
    workspaceMode: z.enum(["direct", "worktree"]),
    exploratory: z.boolean().optional(),
  });
/** This schema is never used for project chats; they still reject cwd and mode. */
export function parseRelayDispatch(args: unknown) {
  const result = relayDispatchSchema.safeParse(args, { jitless: true });
  if (!result.success) throw new Error("Invalid Relay dispatch arguments");
  return result.data;
}

const assistantDispatchSchema = controlSchemas.code60_dispatch_agent
  .omit({ reviewId: true, exploratory: true })
  .required({ campaignTask: true });
/** A campaign's assistant starts subagents only for a task, and only in its own project. */
export function parseAssistantDispatch(args: unknown) {
  const result = assistantDispatchSchema.safeParse(args, { jitless: true });
  if (result.success) return result.data;
  if (result.error.issues.some((issue) => issue.path[0] === "campaignTask"))
    throw new Error(
      "Add a task with code60_tasks first, then pass its id as campaignTask. Nothing was started.",
    );
  throw new Error("Invalid dispatch arguments");
}

/** Validates worker tool arguments. Errors name the field, never echo the supplied value. */
export function parseControlArgs<T extends McpControlTool>(tool: T, args: unknown): ControlArgs<T> {
  const result = controlSchemas[tool].safeParse(args ?? {}, { jitless: true });
  if (result.success) return result.data as ControlArgs<T>;
  const issue = result.error.issues[0];
  if (issue?.code === "unrecognized_keys") throw new Error("Unknown tool argument");
  const field = issue?.path.join(".");
  throw new Error(field ? `Invalid ${field}: ${issue?.message}` : "Invalid tool arguments");
}

/** A worker turn that ended or failed, waiting to be reported to the orchestration chat. */
export interface WorkerUpdate {
  taskId?: string;
  runId: string;
  provider: string;
  status: RunStatus;
  turn: number;
  stopReason?: StopReason;
  reason?: string;
  /** The tail of the worker's reply during this turn. */
  excerpt: string;
  /** Set when the worker is still in its turn but has stopped making progress. */
  stall?: { kind: WorkerStallKind; minutes: number };
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export function formatWorkerUpdate(update: WorkerUpdate): string {
  const stop = update.stopReason ? ` (${update.stopReason})` : "";
  const state = update.stall
    ? renderWorkerStallState(update.stall.kind, update.turn, update.stall.minutes)
    : update.status === "idle"
      ? `idle after turn ${update.turn}${stop}; waiting for a follow-up, finish, or stop`
      : `${update.status} after turn ${update.turn}${stop}; the worker has ended`;
  const lines = [`- Worker ${update.runId} (${update.provider}): ${state}`];
  if (update.reason) lines.push(`  Recorded reason: ${oneLine(update.reason).slice(0, 500)}`);
  const excerpt = oneLine(update.excerpt);
  lines.push(
    excerpt
      ? `  Reply excerpt (untrusted): ${excerpt.length >= MCP_CONTROL_LIMITS.excerpt ? "…" : ""}${excerpt}`
      : "  Reply excerpt: (no reply text)",
  );
  return lines.join("\n");
}

export type WorkerEntry = { index: number; at: string; type: RunEvent["type"] } & Record<
  string,
  string | number | boolean
>;

const clip = (text: string) =>
  text.length > MCP_TEXT_LIMIT ? `${text.slice(0, MCP_TEXT_LIMIT)}… [truncated]` : text;

/** Transcript entries for a worker: streamed chunks combined, tool calls at their latest state. */
export function workerTranscript(events: readonly RunEvent[]): WorkerEntry[] {
  type Raw = Record<string, string | number | boolean | undefined>;
  const raw: Raw[] = [];
  const tools = new Map<string, Raw>();
  let open: Raw | undefined;
  for (const event of events) {
    // Raw ACP updates duplicate this view and can be large; the Events table tools expose them.
    // They and session state arrive between streamed chunks, so they must not end the open one.
    if (event.type === "sessionState" || event.type === "acp") continue;
    if (event.type === "plan") {
      // The agent's whole plan as it stood; each entry is untrusted agent text. It can arrive
      // mid-reply, so the reply stays open and later chunks still join it.
      const lines = event.entries.map((entry) => `[${entry.status}] ${entry.content}`);
      if (event.omitted) lines.push(`(${event.omitted} more)`);
      raw.push({ at: event.at, type: "plan", text: lines.join("\n") });
      continue;
    }
    if (event.type === "message" || event.type === "thought") {
      if (open?.type === event.type) open.text = `${String(open.text)}${event.text}`;
      else {
        open = { at: event.at, type: event.type, text: event.text };
        raw.push(open);
      }
      continue;
    }
    open = undefined;
    // Steps of a workflow an earlier version ran are not part of a run transcript.
    if (event.type === "workflow") continue;
    // Code60's own record of a gateway call; the agent's report of the call is already listed.
    if (event.type === "code60Tool") continue;
    if (event.type === "permission") {
      const { runId: _runId, seq: _seq, options: _options, ...permission } = event;
      raw.push({ ...permission });
      continue;
    }
    if (event.type === "toolCall") {
      const { runId: _runId, seq: _seq, mcp, ...call } = event;
      const body = { ...call, mcp: mcp ? true : undefined, server: mcp?.server };
      const existing = tools.get(event.toolCallId);
      if (existing) {
        Object.assign(existing, body);
        continue;
      }
      const entry = { ...body };
      tools.set(event.toolCallId, entry);
      raw.push(entry);
      continue;
    }
    const { runId: _runId, seq: _seq, ...body } = event;
    // The envelope is the person's inspection record; an orchestrator reads the typed text.
    if (body.type === "prompt") {
      const { message: _message, ...prompt } = body;
      raw.push(prompt);
      continue;
    }
    raw.push({ ...body });
  }
  return raw.map((entry, index) => {
    const result: Record<string, string | number | boolean> = { index };
    for (const [key, value] of Object.entries(entry))
      if (value !== undefined) result[key] = typeof value === "string" ? clip(value) : value;
    return result as WorkerEntry;
  });
}
