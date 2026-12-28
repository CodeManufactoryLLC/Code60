import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  MCP_CALL_TIMEOUT_MS,
  MCP_PROTOCOL_VERSION,
  MCP_PROTOCOL_VERSIONS,
  MCP_ROLES,
  mcpToolsForRole,
} from "../bridge/index.js";
import { CODE60_VERSION } from "../core/index.js";
import { diagnosticText } from "../platform/index.js";

const MAX_LINE_LENGTH = 1_048_576;
const cancellations = new Map<unknown, { abort: AbortController; browser: boolean }>();

type McpRole = (typeof MCP_ROLES)[number];

const currentRole = (): McpRole => {
  const role = process.env.CODE60_MCP_ROLE;
  return MCP_ROLES.find((known) => known === role) ?? "project";
};
const toolDefinitions = () => mcpToolsForRole(currentRole());

/** The `_meta` key Antigravity reads on a listed tool to load it at session start. */
export const ANTIGRAVITY_ALWAYS_LOAD = "antigravity/alwaysLoad";

/**
 * The most one role's eagerly loaded tools may weigh as listed, in bytes: a bound well under
 * Antigravity's eager cap of about 30 KB. When a role goes over, trim its set in
 * {@link ALWAYS_LOADED_TOOLS} first; raise this only while it stays well under that cap.
 */
export const ALWAYS_LOAD_BUDGET_BYTES = 16_500;

/** What every role does in most turns: read its context, start a subagent, keep its place. */
const ORCHESTRATION_CORE = [
  "code60_get_context",
  "code60_dispatch_agent",
  "code60_record_state",
] as const;
/**
 * For a role with an address (Relay, a Work Owner, an assistant in a campaign): a message is how
 * it reaches the others the route table in `agent-routes.ts` opens to it.
 */
const MESSAGING_CORE = [...ORCHESTRATION_CORE, "code60_send"] as const;
/** A campaign's work as well: its tasks, its files and the delivery of its branches. */
const CAMPAIGN_CORE = [
  ...MESSAGING_CORE,
  "code60_tasks",
  "code60_workspace",
  "code60_deliver",
] as const;
/**
 * For a role with no address (a project chat that leads no campaign, a Custom Assistant outside
 * campaigns), whose every `code60_send` is refused: what it does right after a dispatch instead,
 * finding its subagents and reading what one did.
 */
const SUBAGENT_CORE = [...ORCHESTRATION_CORE, "code60_list_agents", "code60_read_agent"] as const;

/**
 * The tools each role's Antigravity session loads eagerly. Antigravity (1.5.26 and later) loads
 * a server's other tools only when the model looks for them, and loads eagerly at most about
 * 30 KB of tool definitions, so each set is a role's few most used tools and is held within
 * {@link ALWAYS_LOAD_BUDGET_BYTES} by a test. The budget assumes the cap counts this server
 * alone. That is not established: Antigravity keeps the person's connectors as servers of their
 * own beside this one, and if the cap is shared across a session, a connector that marks tools
 * of its own takes room from these. With 1.6.4 the marked tools were seen loaded up front and
 * the others called through `call_mcp_tool`. The key sits in the tool's `_meta`, which the MCP
 * specification reserves for additional metadata; no other client was tested with it.
 */
export const ALWAYS_LOADED_TOOLS: Record<McpRole, readonly string[]> = {
  relay: MESSAGING_CORE,
  assistant: SUBAGENT_CORE,
  project: SUBAGENT_CORE,
  "campaign-assistant": CAMPAIGN_CORE,
  "side-chat": CAMPAIGN_CORE,
  "work-owner": CAMPAIGN_CORE,
};

interface RpcRequest {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function send(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function errorResponse(id: unknown, code: number, message: string): void {
  send({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
}

function toolResponse(id: unknown, result: unknown, isError = false): void {
  send({
    jsonrpc: "2.0",
    id,
    result: {
      content: [{ type: "text", text: JSON.stringify(result) }],
      isError,
    },
  });
}

function gatewayConfiguration(): { url: string; token: string } {
  const url = process.env.CODE60_MCP_GATEWAY_URL;
  const token = process.env.CODE60_MCP_GATEWAY_TOKEN;
  if (!url || !token) throw new Error("Code60 MCP gateway configuration is missing");
  const parsed = new URL(url);
  if (
    parsed.protocol !== "http:" ||
    parsed.hostname !== "127.0.0.1" ||
    parsed.pathname !== "/v1/call"
  )
    throw new Error("Invalid Code60 MCP gateway address");
  return { url, token };
}

async function callGateway(name: string, args: unknown, signal: AbortSignal): Promise<unknown> {
  if (!toolDefinitions().some((tool) => tool.name === name)) throw new Error("Unknown Code60 tool");
  const gateway = gatewayConfiguration();
  const response = await fetch(gateway.url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${gateway.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ name, arguments: args }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(MCP_CALL_TIMEOUT_MS + 5_000)]),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error =
      isObject(payload) && typeof payload.error === "string"
        ? payload.error
        : "Code60 table request failed";
    throw new Error(error);
  }
  if (!isObject(payload) || !Object.hasOwn(payload, "result"))
    throw new Error("Invalid response from Code60");
  return payload.result;
}

export async function handleMcpRequest(request: RpcRequest): Promise<void> {
  if (request.jsonrpc !== "2.0" || typeof request.method !== "string") {
    if (request.id !== undefined) errorResponse(request.id, -32600, "Invalid request");
    return;
  }
  if (request.method === "notifications/initialized") return;
  if (request.method === "notifications/cancelled") {
    if (isObject(request.params)) cancellations.get(request.params.requestId)?.abort.abort();
    return;
  }
  if (request.id === undefined) return;
  if (request.method === "initialize") {
    const protocolVersion =
      isObject(request.params) &&
      typeof request.params.protocolVersion === "string" &&
      (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(request.params.protocolVersion)
        ? request.params.protocolVersion
        : MCP_PROTOCOL_VERSION;
    send({
      jsonrpc: "2.0",
      id: request.id,
      result: {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "code60", version: CODE60_VERSION },
      },
    });
    return;
  }
  if (request.method === "ping") {
    send({ jsonrpc: "2.0", id: request.id, result: {} });
    return;
  }
  if (request.method === "tools/list") {
    const role = currentRole();
    const alwaysLoaded = ALWAYS_LOADED_TOOLS[role];
    send({
      jsonrpc: "2.0",
      id: request.id,
      result: {
        tools: mcpToolsForRole(role).map((tool) => ({
          name: tool.name,
          title: tool.title,
          description: tool.description,
          inputSchema: tool.inputSchema,
          annotations: {
            readOnlyHint: tool.readOnly,
            destructiveHint: tool.destructive,
            idempotentHint: tool.readOnly,
            openWorldHint: tool.kind === "browser" || tool.kind === "github",
          },
          ...(alwaysLoaded.includes(tool.name)
            ? { _meta: { [ANTIGRAVITY_ALWAYS_LOAD]: true } }
            : {}),
        })),
      },
    });
    return;
  }
  if (request.method === "tools/call") {
    if (!isObject(request.params) || typeof request.params.name !== "string") {
      toolResponse(request.id, { error: "Invalid tool call" }, true);
      return;
    }
    // Unknown tools are protocol errors in every MCP revision; tool failures stay isError results.
    const requested = request.params.name;
    if (!toolDefinitions().some((tool) => tool.name === requested)) {
      errorResponse(request.id, -32602, "Unknown tool");
      return;
    }
    if (cancellations.has(request.id)) {
      errorResponse(request.id, -32600, "Duplicate request ID");
      return;
    }
    const cancellation = new AbortController();
    cancellations.set(request.id, {
      abort: cancellation,
      browser: request.params.name === "code60_browser",
    });
    try {
      const result = await callGateway(
        request.params.name,
        request.params.arguments ?? {},
        cancellation.signal,
      );
      if (
        request.params.name === "code60_browser" &&
        isObject(result) &&
        isObject(result.result) &&
        Array.isArray(result.result.content)
      ) {
        // Preserve Playwright image content and tool errors rather than JSON-encoding images.
        send({ jsonrpc: "2.0", id: request.id, result: result.result });
        return;
      }
      toolResponse(request.id, result);
    } catch (error) {
      toolResponse(
        request.id,
        {
          error:
            error instanceof Error ? diagnosticText(error.message) : "Code60 table request failed",
        },
        true,
      );
    } finally {
      cancellations.delete(request.id);
    }
    return;
  }
  errorResponse(request.id, -32601, "Method not found");
}

/**
 * Splits stdin into newline-delimited messages. A line longer than `maxLength` is reported once
 * and skipped through its terminating newline, even when it arrives across many chunks, so its
 * tail is never parsed as a separate message.
 */
export function mcpLineReader(
  maxLength: number,
  onLine: (line: string) => void,
  onOversized: () => void,
): (chunk: string) => void {
  let pending = "";
  let discarding = false;
  return (chunk) => {
    let data = chunk;
    if (discarding) {
      const newline = data.indexOf("\n");
      if (newline === -1) return;
      discarding = false;
      data = data.slice(newline + 1);
    }
    pending += data;
    for (;;) {
      const newline = pending.indexOf("\n");
      if (newline === -1) break;
      const line = pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      if (line.length > maxLength) onOversized();
      else onLine(line);
    }
    if (pending.length > maxLength) {
      pending = "";
      discarding = true;
      onOversized();
    }
  };
}

/** Runs the MCP stdio transport. Stdout is reserved exclusively for JSON-RPC messages. */
export function serveMcpStdio(): void {
  let inFlight = 0;
  process.stdin.setEncoding("utf8");
  process.stdin.once("end", () => {
    for (const cancellation of cancellations.values())
      if (cancellation.browser) cancellation.abort.abort();
  });
  const handleLine = (line: string) => {
    let value: unknown;
    try {
      value = JSON.parse(line) as unknown;
    } catch {
      errorResponse(null, -32700, "Parse error");
      return;
    }
    if (!isObject(value)) {
      errorResponse(null, -32600, "Invalid request");
      return;
    }
    if (inFlight >= 8) {
      if (Object.hasOwn(value, "id")) errorResponse(value.id, -32000, "Too many requests");
      return;
    }
    inFlight++;
    void handleMcpRequest(value as RpcRequest)
      .catch(() => {
        if (Object.hasOwn(value, "id")) errorResponse(value.id, -32603, "Internal error");
      })
      .finally(() => {
        inFlight--;
      });
  };
  process.stdin.on(
    "data",
    mcpLineReader(MAX_LINE_LENGTH, handleLine, () =>
      errorResponse(null, -32700, "Message too large"),
    ),
  );
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    gatewayConfiguration();
    serveMcpStdio();
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? diagnosticText(error.message) : "Could not start Code60 MCP server"}\n`,
    );
    process.exitCode = 1;
  }
}
