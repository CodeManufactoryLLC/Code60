import { realpath } from "node:fs/promises";
import { type GroupMember, type HostPlatform, hostPlatform } from "../platform/index.js";

/** What a run claims about its agent's processes: where they worked and when they started. */
interface GroupClaim {
  /** The run's worktree, or the directory it ran in. */
  directory: string;
  /** No process of the run started before this, in milliseconds since the epoch. */
  startedFrom: number;
  /** No process of the run started after this, when known. */
  startedUntil?: number;
  /** Only this process may prove the claim; any process of the group may when absent. */
  pid?: number;
}

/** Process checks used for leftover detection and `stop`. */
export interface Processes {
  isAlive(pid: number): boolean;
  /** Whether any process in the group still exists. */
  groupAlive(pgid: number): boolean;
  /** The command line the OS reports for `pid`, or undefined if it is gone. */
  commandLine(pid: number): Promise<string | undefined>;
  /**
   * A live process of the group that works in `claim.directory` (or below it) and started
   * within the claimed window: proof that the group is the run's even when its leader is gone.
   * Undefined when no process proves it, or the system cannot say.
   */
  claimingMember(pgid: number, claim: GroupClaim): Promise<GroupMember | undefined>;
  /** Asks the agent's process group to stop, or forces it after the grace period. */
  stopGroup(pgid: number, force: boolean): void;
}

/** `ps` reports start times in whole seconds, and the run's clock is read separately. */
const START_SLACK_MS = 2_000;

export function createProcesses(host: HostPlatform = hostPlatform()): Processes {
  return {
    isAlive: (pid) => host.processExists(pid),
    groupAlive: (pgid) => host.processGroupExists(pgid),
    commandLine: (pid) => host.commandLine(pid),
    async claimingMember(pgid, claim) {
      const members = await host.processGroupMembers(pgid);
      if (members.length === 0) return undefined;
      // The system reports resolved paths; a worktree under a linked folder is spelled through it.
      const directory = host.pathKey(await realpath(claim.directory).catch(() => claim.directory));
      const inside = (path: string) => {
        const key = host.pathKey(path);
        if (key === directory) return true;
        if (!key.startsWith(directory)) return false;
        const rest = key.slice(directory.length);
        return /[\\/]$/.test(directory) || rest.startsWith("/") || rest.startsWith("\\");
      };
      return members.find(
        (member) =>
          (claim.pid === undefined || member.pid === claim.pid) &&
          member.workingDirectory !== undefined &&
          member.startedAt !== undefined &&
          inside(member.workingDirectory) &&
          member.startedAt >= claim.startedFrom - START_SLACK_MS &&
          (claim.startedUntil === undefined ||
            member.startedAt <= claim.startedUntil + START_SLACK_MS),
      );
    },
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
