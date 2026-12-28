export interface McpGateway {
  readonly url: string;
  readonly token: string;
  close(): Promise<void>;
}

type McpCallHandler = (name: string, args: unknown, signal: AbortSignal) => Promise<unknown>;

/** One tool call as the gateway saw it. The input is named by digest and size, never kept. */
export interface GatewayCall {
  name: string;
  input: { sha256: string; chars: number };
  outcome: "ok" | "error";
  durationMs: number;
  error?: string;
}

/**
 * Opens the private MCP gateway an orchestration chat's sidecar calls. The gateway module owns
 * the loopback listener; application supplies the handler, which authorizes and runs each call.
 * `observe` is told of every call the handler took, after it ended.
 */
export type McpGatewayPort = (
  handler: McpCallHandler,
  observe?: (call: GatewayCall) => void,
) => Promise<McpGateway>;

/**
 * Writes a gateway call to the run of the orchestrator whose agent made it. A chat that has
 * ended has no run to write to; the call was answered either way.
 */
export function recordGatewayCall(
  chat:
    | { runs(): { id: string }[]; toolCalled(runId: string, call: GatewayCall): void }
    | undefined,
  call: GatewayCall,
): void {
  const run = chat?.runs()[0];
  if (!chat || !run) return;
  try {
    chat.toolCalled(run.id, call);
  } catch {
    // The run ended while the call was answered.
  }
}
