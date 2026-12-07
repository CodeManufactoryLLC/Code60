import { type HostPlatform, hostPlatform } from "../platform/index.js";

/** Process checks used for leftover detection and `stop`. */
export interface Processes {
  isAlive(pid: number): boolean;
  /** Whether any process in the group still exists. */
  groupAlive(pgid: number): boolean;
  /** The command line the OS reports for `pid`, or undefined if it is gone. */
  commandLine(pid: number): Promise<string | undefined>;
  /** Asks the agent's process group to stop, or forces it after the grace period. */
  stopGroup(pgid: number, force: boolean): void;
}

export function createProcesses(host: HostPlatform = hostPlatform()): Processes {
  return {
    isAlive: (pid) => host.processExists(pid),
    groupAlive: (pgid) => host.processGroupExists(pgid),
    commandLine: (pid) => host.commandLine(pid),
    stopGroup: (pgid, force) => host.stopProcessGroup(pgid, force),
  };
}

export function recordedAgentAlive(
  processes: Processes,
  record: { agentPid?: number | undefined },
): Promise<boolean> {
  if (record.agentPid === undefined) return Promise.resolve(false);
  return Promise.resolve(processes.groupAlive(record.agentPid));
}
