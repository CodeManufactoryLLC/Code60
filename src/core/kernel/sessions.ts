import type { AgentSession, AgentSpec, Agents } from "../../agents/index.js";
import type { Clock } from "./clock.js";
import {
  type SessionResourceControls,
  type SessionResourceFactory,
  sessionResourceAgents,
} from "./session-resources.js";

/** The agent did not open its session within the start deadline. `cause` is the start failure. */
export class SessionStartTimeoutError extends Error {
  override name = "SessionStartTimeoutError";
  constructor(
    readonly timeoutMs: number,
    cause?: unknown,
  ) {
    super(`the agent did not start within ${formatDuration(timeoutMs)}`, { cause });
  }
}

/** The caller cancelled the start after the agent had already opened its session. */
export class SessionStartCancelledError extends Error {
  override name = "SessionStartCancelledError";
  constructor() {
    super("the agent start was cancelled");
  }
}

export function formatDuration(ms: number): string {
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000}h`;
  if (ms % 60_000 === 0) return `${ms / 60_000}m`;
  if (ms % 1_000 === 0) return `${ms / 1_000}s`;
  return `${ms}ms`;
}

/** Per-session resources (for example MCP connections) created for each physical session. */
interface SessionResourceBinding {
  factory: SessionResourceFactory;
  runId: string;
  /** How long one turn may use the resources. */
  turnTimeoutMs: number;
  controls: SessionResourceControls;
}

export interface OpenSessionOptions {
  clock: Clock;
  /** Wall-time limit for the agent to start (KB-ARCH-013 section 2.5). */
  startTimeoutMs: number;
  /** Cancels the start. */
  signal?: AbortSignal;
  /** Restore this saved ACP session instead of starting a new one. */
  restoreId?: string;
  resources?: SessionResourceBinding;
}

const closers = new WeakMap<AgentSession, (() => void)[]>();

/**
 * K1: starts an agent session, or restores a saved one, with its session resources and a start
 * deadline. A session that arrives after the deadline or after `signal` aborted is closed and the
 * call rejects, so no caller ever holds a session it was not given.
 */
export async function openSession(
  agents: Agents,
  spec: AgentSpec,
  options: OpenSessionOptions,
): Promise<AgentSession> {
  const { clock, signal, resources } = options;
  const launcher = resources
    ? sessionResourceAgents(
        agents,
        resources.factory,
        resources.runId,
        resources.turnTimeoutMs,
        resources.controls,
      )
    : agents;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  let timedOut = false;
  const timer = clock.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.startTimeoutMs);
  try {
    let session: AgentSession;
    try {
      if (options.restoreId === undefined) session = await launcher.start(spec, controller.signal);
      else {
        if (!launcher.restore) throw new Error("ACP restoration is unavailable");
        session = await launcher.restore(spec, options.restoreId, controller.signal);
      }
    } catch (error) {
      if (timedOut) throw new SessionStartTimeoutError(options.startTimeoutMs, error);
      throw error;
    }
    if (timedOut || signal?.aborted) {
      await closeSession(session, 0).catch(() => {});
      throw timedOut
        ? new SessionStartTimeoutError(options.startTimeoutMs)
        : new SessionStartCancelledError();
    }
    return session;
  } finally {
    clock.clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

/** Registers a listener or timer disposer that `closeSession` runs before stopping the agent. */
export function onSessionClose(session: AgentSession, dispose: () => void): void {
  const list = closers.get(session);
  if (list) list.push(dispose);
  else closers.set(session, [dispose]);
}

/**
 * K1: detaches the session's listeners and timers, then always stops its resources and its
 * whole process group. Rejects when the stop could not be verified.
 */
export async function closeSession(session: AgentSession, graceMs?: number): Promise<void> {
  const list = closers.get(session) ?? [];
  closers.delete(session);
  for (const dispose of list) {
    try {
      dispose();
    } catch {
      // A failing disposer must not keep the agent alive.
    }
  }
  await session.stop(graceMs);
}
