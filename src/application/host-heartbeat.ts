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
  readonly memory: MemoryService;
}

/** Host inspection and bounded self-healing for the Heartbeat service. */
export class HostHeartbeat {
  constructor(private readonly ports: HostHeartbeatPorts) {}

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
    const relayReconnected = false;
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

    const snap = this.ports.summary();
    const relay = snap.chats.find((chat) => chat.kind === "relay" && !chat.customAgentId);
    if (relay?.error) relayError = relay.error;

    return { restartedSidecars, sidecarIssues, relayReconnected, relayError };
  }
}
