import type { AgentMcpServer, AgentSession, AgentSpec, Agents } from "../../agents/index.js";
import { inheritHelperLedger } from "./one-shot.js";

/**
 * One tool call a Code Mode script made, reported when it starts and again when it ends. It
 * names the server and tool as Code60 knows them, never arguments or results.
 */
export interface ScriptCallReport {
  /** One run of one script. */
  script: string;
  /** Derived from the script's text, to find the `code60_execute` call that ran it. */
  key: string;
  /** The call's position among that script's calls, from 0. */
  index: number;
  server: string;
  tool: string;
  status: "in_progress" | "ok" | "error" | "cancelled";
  durationMs?: number;
}

/** Ephemeral desktop resources. Never serialize these into a run record. */
export interface SessionResourceControls {
  idle(): boolean;
  canRestore(): boolean;
  reconnect(): Promise<void>;
  /** Records a script's tool call with the run. Absent where nothing keeps a record of it. */
  scriptCall?(report: ScriptCallReport): void;
  /**
   * Shows an image in the run's current turn, as `code60_show_image` asks. Resolves once it is in
   * the chat; rejects with the reason to tell the agent. Absent where nothing can show it.
   */
  showImage?(bytes: Uint8Array, caption?: string): Promise<void>;
}
interface SessionResources {
  servers: readonly AgentMcpServer[];
  beginTurn(deadline: number): void;
  endTurn(): void;
  close(): Promise<void>;
}
export type SessionResourceFactory = (
  context: { runId: string; provider: string; cwd: string; controls: SessionResourceControls },
  signal?: AbortSignal,
) => Promise<SessionResources>;

/**
 * Decorates `agents` so every session it starts or restores gets fresh resources. `openSession`
 * applies it for runs. The hook is explicit and per-run; helpers and
 * scheduler dependencies stay undecorated.
 */
export function sessionResourceAgents(
  agents: Agents,
  factory: SessionResourceFactory | undefined,
  runId: string,
  timeout: number,
  controls: SessionResourceControls,
): Agents {
  if (!factory) return agents;
  const launch = async (
    spec: AgentSpec,
    signal?: AbortSignal,
    restoreId?: string,
  ): Promise<AgentSession> => {
    const resources = await factory(
      { runId, provider: spec.name, cwd: spec.cwd, controls },
      signal,
    );
    let cleanup: Promise<void> | undefined;
    const close = () => {
      cleanup ??= resources.close();
      void cleanup.catch(() => {
        cleanup = undefined;
      });
      return cleanup;
    };
    let session: AgentSession;
    try {
      const prepared = resources.servers.length
        ? { ...spec, mcpServers: [...(spec.mcpServers ?? []), ...resources.servers] }
        : spec;
      if (restoreId !== undefined) {
        if (!agents.restore) throw new Error("ACP restoration is unavailable");
        session = await agents.restore(prepared, restoreId, signal);
      } else session = await agents.start(prepared, signal);
    } catch (error) {
      await close();
      throw error;
    }
    // Exit remains a process observation; cleanup failures are reported by stop/coordinator.
    const exited = session.exited.then(async () => {
      await close().catch(() => {});
    });
    const overrides = {
      exited,
      async prompt(...args: Parameters<AgentSession["prompt"]>) {
        resources.beginTurn(Date.now() + timeout);
        try {
          return await session.prompt(...args);
        } finally {
          resources.endTurn();
        }
      },
      cancel() {
        resources.endTurn();
        return session.cancel();
      },
      async stop(grace?: number) {
        resources.endTurn();
        const results = await Promise.allSettled([close(), session.stop(grace)]);
        if (results.some((result) => result.status === "rejected"))
          throw new Error("Session resources require cleanup");
      },
    };
    // Preserve dynamic state/capabilities and prototype methods of the underlying adapter.
    return new Proxy(session, {
      get(target, property) {
        if (Object.hasOwn(overrides, property)) return Reflect.get(overrides, property);
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
  const wrapped: Agents = {
    start: (spec, signal) => launch(spec, signal),
    ...(agents.restore
      ? { restore: (spec: AgentSpec, id: string, signal?: AbortSignal) => launch(spec, signal, id) }
      : {}),
  };
  // A helper that searches the codebase records its turn where the plain helpers do.
  inheritHelperLedger(agents, wrapped);
  return wrapped;
}
