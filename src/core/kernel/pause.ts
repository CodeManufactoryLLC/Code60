import type { AgentSession, AgentSpec, Agents } from "../../agents/index.js";
import type { ActiveClock } from "./active-time.js";
import type { PermissionGate } from "./permissions.js";
import { closeSession, type OpenSessionOptions, openSession } from "./sessions.js";

/** When a pause takes effect: after the current turn ends, or by cancelling it now. */
export type PauseAt = "turnEnd" | "now";

/**
 * K-pause: takes a session out of execution without ending its run.
 * In order: withdraws pending asks, stops the active clock, then stops the agent's whole process
 * group. The workspace is untouched. Rejects when the stop could not be verified; the asks are
 * withdrawn and the clock is stopped either way.
 */
export async function suspendSession(options: {
  gate: PermissionGate;
  active: ActiveClock;
  /** Absent when the agent is already gone. */
  session: AgentSession | undefined;
  graceMs?: number;
}): Promise<void> {
  options.gate.withdrawAll();
  options.active.set(false);
  if (options.session !== undefined) await closeSession(options.session, options.graceMs);
}

export interface ReopenedSession {
  session: AgentSession;
  /** True when the saved ACP session was restored, so the agent kept its context. */
  restored: boolean;
}

/**
 * K-resume: restores the saved ACP session when there is one and the launcher supports it;
 * otherwise, or when restoring fails, starts a fresh session. `beforeFresh` runs before the
 * fresh start and may throw to stop it. No prompt is sent here, so nothing is ever replayed.
 */
export async function reopenSession(
  agents: Agents,
  spec: AgentSpec,
  options: Omit<OpenSessionOptions, "restoreId"> & {
    sessionId?: string | undefined;
    beforeFresh?(): void | Promise<void>;
    /** A transient restore failure must not silently discard a recoverable session. */
    mayReplace?(error: unknown): boolean;
  },
): Promise<ReopenedSession> {
  const { sessionId, beforeFresh, mayReplace, ...open } = options;
  if (sessionId !== undefined && agents.restore && !open.signal?.aborted) {
    try {
      const session = await openSession(agents, spec, { ...open, restoreId: sessionId });
      return { session, restored: true };
    } catch (error) {
      if (mayReplace && !mayReplace(error)) throw error;
      // The provider could not restore it; a fresh session takes over below.
    }
  }
  await beforeFresh?.();
  return { session: await openSession(agents, spec, open), restored: false };
}

/**
 * What a run whose owner died mid-pause becomes on restart: `paused`, never `interrupted`. Its
 * last turn counts as cut short when one may have been running.
 */
export function pausedAfterRestart(status: string): { turnCutShort: boolean } {
  return { turnCutShort: status === "running" || status === "waiting" };
}
