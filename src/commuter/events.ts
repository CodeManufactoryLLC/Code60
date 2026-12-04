import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import type * as acp from "@agentclientprotocol/sdk";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";

export type SendUpdate = (update: acp.SessionUpdate) => Promise<void>;

const TOOL_KINDS: Record<string, acp.ToolKind> = {
  read: "read",
  edit: "edit",
  write: "edit",
  bash: "execute",
  powershell: "execute",
  grep: "search",
  find: "search",
  ls: "search",
};

/** File-mutating tools: Code60 snapshots the file so it can send an ACP diff. */
const MUTATING = new Set(["edit", "write"]);

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function clip(s: string, max = 80): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

export function toolTitle(toolName: string, args: Record<string, unknown> | undefined): string {
  const a = args ?? {};
  const path = str(a.path) ?? str(a.file_path);
  switch (toolName) {
    case "read":
      return `Read ${path ?? "file"}`;
    case "edit":
      return `Edit ${path ?? "file"}`;
    case "write":
      return `Write ${path ?? "file"}`;
    case "bash":
    case "powershell":
      return `Run ${clip(str(a.command) ?? toolName)}`;
    case "grep":
      return `Search for ${clip(str(a.pattern) ?? "pattern", 60)}`;
    case "find":
      return `Find ${clip(str(a.pattern) ?? str(a.glob) ?? "files", 60)}`;
    case "ls":
      return `List ${path ?? "directory"}`;
    default:
      return toolName;
  }
}

/**
 * Marks MCP tool calls for clients: `name` carries pi's `mcp__<server>__<tool>` tool name and
 * `_meta.is_mcp_tool_call` flags it. Empty for other tools.
 */
export function mcpMeta(toolName: string | undefined): {
  name?: string;
  _meta?: { is_mcp_tool_call: true };
} {
  return toolName?.startsWith("mcp__") ? { name: toolName, _meta: { is_mcp_tool_call: true } } : {};
}

export function toolKind(toolName: string): acp.ToolKind {
  return TOOL_KINDS[toolName] ?? "other";
}

function resultText(result: unknown): string {
  if (!result || typeof result !== "object") return typeof result === "string" ? result : "";
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (c): c is { type: "text"; text: string } =>
        !!c && typeof c === "object" && (c as { type?: string }).type === "text",
    )
    .map((c) => c.text)
    .join("\n");
}

/**
 * Translates pi `AgentSessionEvent`s into ACP `session/update` notifications.
 *
 * Compaction events are not handled here: `Code60Session` owns them because it needs the
 * compaction id and the client's compaction capability.
 */
export class EventTranslator {
  /** Tool calls already announced to the client (for example by a permission request). */
  readonly announced = new Set<string>();
  private readonly open = new Set<string>();
  /** Tool name per tool call id, so updates carry the same MCP marker as the call. */
  private readonly names = new Map<string, string>();
  private readonly snapshots = new Map<string, { path: string; oldText: string | null }>();

  constructor(
    private readonly send: SendUpdate,
    private readonly cwd: string,
  ) {}

  private absPath(p: string): string {
    return isAbsolute(p) ? p : resolve(this.cwd, p);
  }

  locations(args: Record<string, unknown> | undefined): acp.ToolCallLocation[] | undefined {
    const p = str(args?.path) ?? str(args?.file_path);
    return p ? [{ path: this.absPath(p) }] : undefined;
  }

  /** Announce a tool call before it runs (used by the permission gate). */
  async announce(
    toolCallId: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<acp.ToolCallUpdate> {
    const locations = this.locations(args);
    const call = {
      toolCallId,
      title: toolTitle(toolName, args),
      kind: toolKind(toolName),
      status: "pending" as const,
      rawInput: args,
      ...(locations ? { locations } : {}),
      ...mcpMeta(toolName),
    };
    this.names.set(toolCallId, toolName);
    if (!this.announced.has(toolCallId)) {
      this.announced.add(toolCallId);
      this.open.add(toolCallId);
      await this.send({ sessionUpdate: "tool_call", ...call });
    }
    return call as acp.ToolCallUpdate;
  }

  async handle(event: AgentSessionEvent): Promise<void> {
    switch (event.type) {
      case "message_update": {
        const e = event.assistantMessageEvent;
        if (e.type === "text_delta") {
          await this.send({
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: e.delta },
          });
        } else if (e.type === "thinking_delta") {
          await this.send({
            sessionUpdate: "agent_thought_chunk",
            content: { type: "text", text: e.delta },
          });
        }
        return;
      }
      case "tool_execution_start": {
        const args = (event.args ?? {}) as Record<string, unknown>;
        if (MUTATING.has(event.toolName)) {
          const p = str(args.path);
          if (p) {
            const abs = this.absPath(p);
            const oldText = await readFile(abs, "utf8").catch(() => null);
            this.snapshots.set(event.toolCallId, { path: abs, oldText });
          }
        }
        this.open.add(event.toolCallId);
        this.names.set(event.toolCallId, event.toolName);
        if (this.announced.has(event.toolCallId)) {
          await this.send({
            sessionUpdate: "tool_call_update",
            toolCallId: event.toolCallId,
            status: "in_progress",
            ...mcpMeta(event.toolName),
          } as acp.SessionUpdate);
        } else {
          this.announced.add(event.toolCallId);
          await this.send({
            sessionUpdate: "tool_call",
            toolCallId: event.toolCallId,
            title: toolTitle(event.toolName, args),
            kind: toolKind(event.toolName),
            status: "in_progress",
            rawInput: args,
            locations: this.locations(args),
            ...mcpMeta(event.toolName),
          } as acp.SessionUpdate);
        }
        return;
      }
      case "tool_execution_update": {
        const text = resultText(event.partialResult);
        if (!text) return;
        await this.send({
          sessionUpdate: "tool_call_update",
          toolCallId: event.toolCallId,
          content: [{ type: "content", content: { type: "text", text } }],
          ...mcpMeta(this.names.get(event.toolCallId)),
        } as acp.SessionUpdate);
        return;
      }
      case "tool_execution_end": {
        const content: acp.ToolCallContent[] = [];
        const snap = this.snapshots.get(event.toolCallId);
        this.snapshots.delete(event.toolCallId);
        if (snap && !event.isError) {
          const newText = await readFile(snap.path, "utf8").catch(() => null);
          if (newText !== null)
            content.push({ type: "diff", path: snap.path, oldText: snap.oldText, newText });
        }
        const text = resultText(event.result);
        if (text && content.length === 0)
          content.push({ type: "content", content: { type: "text", text } });
        this.open.delete(event.toolCallId);
        const meta = mcpMeta(this.names.get(event.toolCallId));
        this.names.delete(event.toolCallId);
        await this.send({
          sessionUpdate: "tool_call_update",
          toolCallId: event.toolCallId,
          status: event.isError ? "failed" : "completed",
          content,
          rawOutput: event.result ?? null,
          ...meta,
        } as acp.SessionUpdate);
        return;
      }
      case "session_info_changed":
        await this.send({
          sessionUpdate: "session_info_update",
          title: event.name ?? null,
          updatedAt: new Date().toISOString(),
        });
        return;
      default:
        return;
    }
  }

  /** Give every unfinished tool call a final status (used on cancel and errors). */
  async failOpenToolCalls(): Promise<void> {
    for (const id of this.open) {
      await this.send({
        sessionUpdate: "tool_call_update",
        toolCallId: id,
        status: "failed",
        ...mcpMeta(this.names.get(id)),
      } as acp.SessionUpdate);
    }
    this.open.clear();
    this.names.clear();
    this.snapshots.clear();
  }
}
