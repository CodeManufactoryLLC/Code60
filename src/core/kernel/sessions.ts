import type { AgentSession, AgentSpec, Agents } from "../../agents/index.js";
import type { Clock } from "./clock.js";

/** A duration in the largest whole unit, for messages such as "did not start within 5m". */
export function formatDuration(ms: number): string {
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000}h`;
  if (ms % 60_000 === 0) return `${ms / 60_000}m`;
  if (ms % 1_000 === 0) return `${ms / 1_000}s`;
  return `${ms}ms`;
}

export interface OpenSessionOptions {
  clock: Clock;
  /** Start deadline, on wall time (KB-ARCH-013 section 2.5). */
  deadlineMs: number;
  /** Cancels the start. A session that arrives after cancellation is stopped, never returned. */
  signal: AbortSignal;
  /** Restores this ACP session instead of starting a new one. */
  restoreId?: string;
}

/**
 * K1: starts or restores one agent session under a deadline. A session that finishes starting
 * after the deadline or after cancellation is stopped at once, so no agent outlives its caller.
 */
export async function openSession(
  agents: Agents,
  spec: AgentSpec,
  options: OpenSessionOptions,
): Promise<AgentSession> {
  const { clock, deadlineMs, signal, restoreId } = options;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  let timedOut = false;
  const timer = clock.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, deadlineMs);
  const late = () => new Error(`the agent did not start within ${formatDuration(deadlineMs)}`);
  try {
    let session: AgentSession;
    if (restoreId === undefined) session = await agents.start(spec, controller.signal);
    else if (agents.restore) session = await agents.restore(spec, restoreId, controller.signal);
    else throw new Error("ACP restoration is unavailable");
    if (timedOut) {
      await session.stop(0);
      throw late();
    }
    if (signal.aborted) {
      await session.stop(0);
      throw new Error("cancelled during shutdown");
    }
    return session;
  } catch (error) {
    if (timedOut) throw late();
    throw error;
  } finally {
    clock.clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}

/**
 * K1: ends a session. Releases the caller's listeners first, then always stops the agent's
 * process group, even when a release fails. Rejects only when the stop itself fails.
 */
export async function closeSession(
  session: AgentSession,
  graceMs: number,
  release: readonly (() => void)[] = [],
): Promise<void> {
  for (const dispose of release) {
    try {
      dispose();
    } catch {
      // A failing listener release must never keep the agent running.
    }
  }
  await session.stop(graceMs);
}
