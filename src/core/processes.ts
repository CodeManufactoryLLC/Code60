import { execFile } from "node:child_process";
import { assertSupportedPlatform } from "../platform/index.js";

/** Process checks used for leftover detection and `stop`. */
export interface Processes {
  isAlive(pid: number): boolean;
  /** Whether any process in the group still exists. */
  groupAlive(pgid: number): boolean;
  /** The command line `ps` reports for `pid`, or undefined if it is gone. */
  commandLine(pid: number): Promise<string | undefined>;
  signalGroup(pgid: number, signal: NodeJS.Signals): void;
}

function probe(target: number): boolean {
  try {
    process.kill(target, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** An agent's process group: never init's (1), the caller's own, or a non-integer value. */
function isAgentGroup(pgid: number): boolean {
  return Number.isSafeInteger(pgid) && pgid > 1 && pgid !== process.pid;
}

export function createProcesses(): Processes {
  assertSupportedPlatform();
  return {
    isAlive: (pid) => pid > 0 && probe(pid),
    groupAlive: (pgid) => isAgentGroup(pgid) && probe(-pgid),
    commandLine(pid) {
      return new Promise((resolve) => {
        execFile(
          "ps",
          ["-ww", "-o", "command=", "-p", String(pid)],
          { timeout: 5_000, encoding: "utf8" },
          (error, stdout) => {
            const line = stdout.trim();
            resolve(error !== null || line === "" ? undefined : line);
          },
        );
      });
    },
    signalGroup(pgid, signal) {
      // kill(-1) signals every process the user owns, and kill(-0) the caller's own group.
      if (!isAgentGroup(pgid)) throw new Error(`refusing to signal process group ${pgid}`);
      try {
        process.kill(-pgid, signal);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    },
  };
}

export function recordedAgentAlive(
  processes: Processes,
  record: { agentPid?: number | undefined },
): Promise<boolean> {
  if (record.agentPid === undefined) return Promise.resolve(false);
  return Promise.resolve(processes.groupAlive(record.agentPid));
}
