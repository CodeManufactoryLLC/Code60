import type * as acp from "@agentclientprotocol/sdk";
import type { ExtensionFactory, McpServerConfig } from "@earendil-works/pi-coding-agent";

/**
 * Convert an ACP `McpServer` into a pi `mcpServers` entry, or explain why it cannot be used.
 *
 * Tools of client-provided servers are declared to the model directly (`exposure: "direct"`), so
 * each call shows up as its own `mcp__<server>__<tool>` tool call over ACP.
 */
function toPiMcpConfig(server: acp.McpServer): McpServerConfig | string {
  const s = server as acp.McpServer & { type?: string };
  if (s.type === "sse") return "SSE transport is not supported; use streamable HTTP";
  if (s.type === "http") {
    const http = s as acp.McpServerHttp;
    return {
      type: "http",
      url: http.url,
      headers: Object.fromEntries((http.headers ?? []).map((h) => [h.name, h.value])),
      exposure: "direct",
    };
  }
  const stdio = s as acp.McpServerStdio;
  if (!stdio.command) return "missing command";
  return {
    command: stdio.command,
    args: stdio.args ?? [],
    env: Object.fromEntries((stdio.env ?? []).map((e) => [e.name, e.value])),
    exposure: "direct",
  };
}

/**
 * Inline pi extension that registers the MCP servers the ACP client passed in `session/new`,
 * `session/resume` or `session/load`. pi's MCP extension connects them on session start.
 *
 * Problems are logged to stderr by server name only, never with headers or env values.
 */
export function acpMcpServersExtension(servers: readonly acp.McpServer[]): ExtensionFactory {
  return (pi) => {
    for (const server of servers) {
      const config = toPiMcpConfig(server);
      if (typeof config === "string") {
        console.error(`[code60] skipping MCP server "${server.name}": ${config}`);
        continue;
      }
      try {
        pi.registerMcpServer(server.name, config);
      } catch (err) {
        console.error(
          `[code60] could not register MCP server "${server.name}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  };
}

/**
 * The name of Code60's own script server (`CODE_MODE_SERVER_NAME` in `src/contracts`; this
 * module imports no other Code60 module, and a test keeps the two equal).
 */
export const CODE60_SCRIPT_SERVER = "code60-script";

/**
 * Whether a pi tool name is the script tool of Code60's script server (`code60_execute`). A
 * script can call every tool its session holds, so the permission gate asks before one runs, as
 * it does for a command. pi writes the server's name with underscores in a tool name.
 */
export const isCode60ScriptTool = (toolName: string): boolean =>
  toolName.replaceAll("-", "_") ===
  `mcp__${CODE60_SCRIPT_SERVER.replaceAll("-", "_")}__code60_execute`;

/**
 * Whether the ACP client gave this session Code60's script server. Such a session already has
 * one tool that runs scripts, so pi's own is left out: a model offered two would have to choose
 * between them, and a person's own pi servers would hide behind the second one.
 */
export const hasCode60ScriptServer = (servers: readonly acp.McpServer[]): boolean =>
  servers.some((server) => server.name === CODE60_SCRIPT_SERVER);

/** pi's prefix on the name of a tool that comes from an MCP server. */
const MCP_TOOL_PREFIX = "mcp__";

/**
 * The same tools with the MCP servers' tools moved to the end in name order; the agent's own
 * tools keep their places. Names compare by code unit, so the order is the same on every machine.
 */
export function stableToolOrder(names: readonly string[]): string[] {
  const connectors = names.filter((name) => name.startsWith(MCP_TOOL_PREFIX));
  return [
    ...names.filter((name) => !name.startsWith(MCP_TOOL_PREFIX)),
    ...connectors.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  ];
}

/**
 * Inline pi extension that keeps the tool list in one order from session to session. pi adds an
 * MCP server's tools when that server finishes connecting, so two sessions with the same servers
 * can declare the same tools in different orders. A provider caches a prompt up to the first
 * difference and the tool list comes first, so a session whose order differs pays to write the
 * whole prompt again.
 *
 * The order is settled once, before a new session's first prompt. After that the transcript has
 * declared the tools, so a session that already holds a message is left alone: reordering then
 * would change a prompt the provider has cached, and a server that connects later is added at
 * the end, as pi does.
 */
export function stableToolOrderExtension(): ExtensionFactory {
  return (pi) => {
    pi.on("before_agent_start", (_event, ctx) => {
      if (ctx.sessionManager.getEntries().some((entry) => entry.type === "message")) return;
      const active = pi.getActiveTools();
      const ordered = stableToolOrder(active);
      if (!ordered.some((name, index) => name !== active[index])) return;
      // pi keeps the tools that stay active in their old places, so the connectors' tools are
      // taken out and put back in order.
      pi.setActiveTools(active.filter((name) => !name.startsWith(MCP_TOOL_PREFIX)));
      pi.setActiveTools(ordered);
    });
  };
}
