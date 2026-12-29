import { randomUUID } from "node:crypto";
import { ndJsonStream } from "@agentclientprotocol/sdk";
import {
  emitLog,
  type LogSink,
  logInputSchema,
  type MissionControlEventSink,
  type UsageSink,
} from "../contracts/index.js";
import { diagnosticMessage } from "../platform/index.js";
import { AcpError, AcpRestoreUnavailableError, openSession, restoreSession } from "./acp-client.js";
import { describeExit, spawnAgent } from "./process.js";
import { type AgentSession, type AgentSpec, AgentStartError, type Agents } from "./types.js";

export { connectMcpUpstream } from "./mcp-transport.js";
export type * from "./types.js";
export { AgentStartError, TOOL_KINDS } from "./types.js";

/**
 * The provider's own words for a failed start or turn, redacted and bounded, for the person
 * only; undefined when the error carries none. Never for a run's reason or an agent.
 */
export function providerErrorDetail(error: unknown): string | undefined {
  return error instanceof AcpError || error instanceof AgentStartError ? error.detail : undefined;
}

/** Only explicit refusals, never a transport failure or a match against a prompt. */
export function providerRefusal(error: unknown): "quota" | "sign-in" | undefined {
  if (!(error instanceof AcpError)) return undefined;
  if (error.usageLimited) return "quota";
  return error.authRequired ? "sign-in" : undefined;
}

/** How long to wait for buffered agent output after the process exits. */
const DRAIN_MS = 1_000;
/** Longest wait for an agent to answer ACP `session/close` before its process is stopped. */
const CLOSE_TIMEOUT_MS = 2_000;
/**
 * The grace `proc.stop()` uses when none is given. It mirrors the `stop(graceMs = 5_000)`
 * default in `src/platform/process.ts`; keep the two in step.
 */
const DEFAULT_GRACE_MS = 5_000;

export function createAgents(options: {
  clientVersion: string;
  log?: LogSink;
  usage?: UsageSink;
  telemetry?: MissionControlEventSink;
}): Agents {
  const launch = async (
    spec: AgentSpec,
    signal: AbortSignal | undefined,
    restoreId?: string,
  ): Promise<AgentSession> => {
    if (signal?.aborted) throw new AgentStartError("agent start cancelled", "");
    let proc: Awaited<ReturnType<typeof spawnAgent>>;
    try {
      proc = await spawnAgent(spec.command, spec.cwd, spec.env);
    } catch (error) {
      throw new AgentStartError(diagnosticMessage(error), "");
    }
    if (signal?.aborted) {
      await proc.stop(0);
      throw new AgentStartError("agent start cancelled", proc.stderrTail());
    }
    const terminated = proc.exited.then(async (info) => {
      await new Promise((resolve) => setTimeout(resolve, DRAIN_MS).unref());
      return new Error(describeExit(info));
    });
    const onAbort = () => void proc.stop().catch(() => {});
    signal?.addEventListener("abort", onAbort, { once: true });

    let session: Awaited<ReturnType<typeof openSession>>;
    try {
      const stream = ndJsonStream(proc.input, proc.output);
      const sessionOptions = {
        cwd: spec.cwd,
        agentName: spec.name,
        clientVersion: options.clientVersion,
        terminated,
        ...(spec.mcpServers === undefined ? {} : { mcpServers: spec.mcpServers }),
        ...(options.usage === undefined ? {} : { usage: options.usage }),
        ...(options.telemetry === undefined ? {} : { telemetry: options.telemetry }),
        ...(spec.usage === undefined ? {} : { usageAttribution: spec.usage }),
      };
      session =
        restoreId === undefined
          ? await openSession(stream, sessionOptions)
          : await restoreSession(stream, { ...sessionOptions, sessionId: restoreId });
    } catch (error) {
      await proc.stop();
      const message = signal?.aborted ? "agent start cancelled" : diagnosticMessage(error);
      throw new AgentStartError(
        message,
        proc.stderrTail(),
        error instanceof AcpError && error.authRequired,
        error instanceof AcpRestoreUnavailableError,
        error instanceof AcpError && !signal?.aborted ? error.detail : undefined,
      );
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
    if (signal?.aborted) {
      session.close();
      await proc.stop();
      throw new AgentStartError("agent start cancelled", proc.stderrTail());
    }

    // Unstructured provider diagnostics may echo the request, even after the turn ends.
    let sentImages = false;
    return {
      sessionId: session.sessionId,
      restoreSupported: session.restoreSupported,
      get sessionState() {
        return session.sessionState;
      },
      setMode: (change) => session.setMode(change),
      pid: proc.pid,
      exited: proc.exited.then(() => {}),
      get imageSupported() {
        return session.imageSupported;
      },
      prompt: (text, images, accepted) => {
        if (images?.length) sentImages = true;
        return session.prompt(text, images, accepted);
      },
      cancel: () => session.cancel(),
      async stop(graceMs) {
        // Best effort and never rejects; a forced stop (grace 0) skips it.
        await session.shutdown(Math.min(graceMs ?? DEFAULT_GRACE_MS, CLOSE_TIMEOUT_MS));
        session.close();
        await proc.stop(graceMs);
      },
      stderrTail: () => (sentImages ? "" : proc.stderrTail()),
      onUpdate: (listener) => session.onUpdate(listener),
      onPermission: (handler) => session.onPermission(handler),
    };
  };

  const observed = async (spec: AgentSpec, signal?: AbortSignal, sessionId?: string) => {
    const operationId = spec.diagnostic?.operationId ?? randomUUID();
    const provider = logInputSchema.shape.provider.safeParse(spec.name);
    const metadata = {
      ...spec.diagnostic,
      operationId,
      ...(provider.success && provider.data ? { provider: provider.data } : {}),
    };
    const started = Date.now();
    emitLog(options.log, { ...metadata, event: "provider.connect", outcome: "started" });
    try {
      const session = await launch(spec, signal, sessionId);
      emitLog(options.log, {
        ...metadata,
        event: "provider.connected",
        outcome: "succeeded",
        durationMs: Date.now() - started,
      });
      return session;
    } catch (error) {
      emitLog(options.log, {
        ...metadata,
        event: "provider.connected",
        outcome: signal?.aborted ? "cancelled" : "failed",
        durationMs: Date.now() - started,
        errorCategory: "transport",
        errorCode: "UNKNOWN",
      });
      throw error;
    }
  };
  return {
    start: (spec, signal) => observed(spec, signal),
    restore: (spec, sessionId, signal) => observed(spec, signal, sessionId),
  };
}

export { ACP_PROTOCOL_VERSION, openSession } from "./acp-client.js";
