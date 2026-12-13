import type { Snapshot } from "../bridge/index.js";
import { loadedProjects } from "../bridge/index.js";
import type { MemoryService } from "./memory-service.js";
import { everyRun } from "./run-summary.js";

/** What Heartbeat reads from, and the few recoveries it asks of, the application host. */
export interface HostHeartbeatPorts {
  /** The current summary snapshot, without transcript or file payloads. */
  summary(): Snapshot;
  /** Stops one owned run through the host's normal action path. */
  stopRun(runId: string): Promise<unknown>;
  /** True once application shutdown has begun. */
  isClosing(): boolean;
  /** Reconnects the built-in Relay when it is down; true once it is connected again. */
  reconnectRelay(): Promise<boolean>;
  /** The time in milliseconds, for the reconnect limit. Defaults to the system clock. */
  now?(): number;
  readonly memory: MemoryService;
}

/** Relay reconnects Maintenance may try in one window, so a connection that cannot work rests. */
const RELAY_RECONNECT_WINDOW_MS = 60 * 60_000;
const RELAY_MAX_RECONNECTS_PER_WINDOW = 3;

/** Host inspection and bounded self-healing for the Heartbeat service. */
export class HostHeartbeat {
  private readonly relayReconnects: number[] = [];

  constructor(private readonly ports: HostHeartbeatPorts) {}

  /** Counts one reconnect attempt against the hourly limit; false when the limit is reached. */
  private mayReconnectRelay(): boolean {
    const now = this.ports.now?.() ?? Date.now();
    while ((this.relayReconnects[0] ?? now) < now - RELAY_RECONNECT_WINDOW_MS)
      this.relayReconnects.shift();
    if (this.relayReconnects.length >= RELAY_MAX_RECONNECTS_PER_WINDOW) return false;
    this.relayReconnects.push(now);
    return true;
  }

  repoPaths(): string[] {
    const snap = this.ports.summary();
    const paths = new Set<string>();
    for (const project of loadedProjects(snap)) paths.add(project.path);
    return [...paths];
  }

  pinnedWorktreesAndRuns(): { worktrees: Set<string>; runIds: Set<string> } {
    const worktrees = new Set<string>();
    const runIds = new Set<string>();
    const snap = this.ports.summary();
    for (const id of snap.liveIds) runIds.add(id);
    for (const run of everyRun(snap)) {
      if (
        run.view &&
        !["finished", "failed", "cancelled", "timed_out", "interrupted"].includes(run.view.status)
      ) {
        runIds.add(run.record.id);
        worktrees.add(run.record.worktree);
      }
    }
    return { worktrees, runIds };
  }

  inspectWedgedRuns(): Array<{ runId: string; label: string; reason: string }> {
    const wedged: Array<{ runId: string; label: string; reason: string }> = [];
    const snap = this.ports.summary();
    for (const run of everyRun(snap)) {
      if (run.view?.stopping && run.agentAlive) {
        wedged.push({
          runId: run.record.id,
          label: run.record.agent,
          reason: "Run remained in stopping state with a live agent process.",
        });
      }
    }
    return wedged;
  }

  async recoverWedgedRun(runId: string): Promise<boolean> {
    try {
      await this.ports.stopRun(runId);
      return true;
    } catch {
      return false;
    }
  }

  async healRuntime(options: {
    canRestartSidecar: boolean;
    mode: "maintain" | "inspect";
  }): Promise<{
    restartedSidecars: number;
    sidecarIssues: string[];
    relayReconnected: boolean;
    relayError: string | null;
  }> {
    let restartedSidecars = 0;
    const sidecarIssues: string[] = [];
    let relayReconnected = false;
    let relayError: string | null = null;
    const { memory } = this.ports;

    if (!this.ports.isClosing()) {
      try {
        const mem = await memory.snapshot();
        if (mem.warning) {
          sidecarIssues.push(mem.warning);
        }
      } catch {
        if (options.mode === "maintain" && options.canRestartSidecar && !this.ports.isClosing()) {
          await memory.retireSidecar();
          restartedSidecars++;
          try {
            const recovered = await memory.snapshot();
            if (recovered.warning) {
              sidecarIssues.push(recovered.warning);
            }
          } catch {
            sidecarIssues.push("Memory sidecar did not respond after restart.");
          }
        } else {
          sidecarIssues.push("Memory sidecar did not respond to health check.");
        }
      }
    }

    const builtIn = () =>
      this.ports.summary().chats.find((chat) => chat.kind === "relay" && !chat.customAgentId);
    const relay = builtIn();
    const down = relay?.run ? relay.run.status === "failed" : !!relay?.error;
    if (down && options.mode === "maintain" && !this.ports.isClosing() && this.mayReconnectRelay())
      relayReconnected = await this.ports.reconnectRelay().catch(() => false);
    relayError = (relayReconnected ? builtIn() : relay)?.error ?? null;

    return { restartedSidecars, sidecarIssues, relayReconnected, relayError };
  }
}
