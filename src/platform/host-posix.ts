import { execFile } from "node:child_process";
import { rename } from "node:fs/promises";
import type { GroupMember, HostPlatform, PosixOs, StoppableProcess } from "./host.js";
import { GROUP_AND_OTHER_BITS, writableByOthers } from "./modes.js";
import { posixOpenNoFollow } from "./open-no-follow.js";
import {
  posixMakePrivateDirectory,
  posixMakePrivateDirectorySync,
  posixSyncDirectory,
} from "./private-directory.js";

/** What differs between the POSIX operating systems; everything else is shared below. */
export type PosixHostSpec = Pick<
  HostPlatform,
  | "describe"
  | "pathKey"
  | "defaultShell"
  | "terminalShells"
  | "terminalShellArgs"
  | "toolDirectories"
  | "openCommand"
  | "autostartEntry"
  | "guardsUserFolders"
> & {
  os: PosixOs;
  /** The working directories of live processes, for those the system reports one for. */
  workingDirectories(pids: readonly number[]): Promise<Map<number, string>>;
};

/** An agent's process group: never init's (1), the caller's own, or a non-integer value. */
function isAgentGroup(group: number): boolean {
  return Number.isSafeInteger(group) && group > 1 && group !== process.pid;
}

/** `kill(target, 0)`: a permission refusal still proves the target exists. */
function probe(target: number): boolean {
  try {
    process.kill(target, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const currentUser = () => process.getuid?.();
const SCRIPT_SHELL = "/bin/sh";

/**
 * Runs a system tool and resolves with what it printed, or undefined when it printed nothing.
 * Output is kept even when the tool exits nonzero: `lsof` does when one of the processes it was
 * asked about is gone, and still describes the rest.
 */
export function toolOutput(file: string, args: readonly string[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      file,
      [...args],
      {
        timeout: 5_000,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        // Fixed formats, whatever language the user reads.
        env: { ...process.env, LC_ALL: "C" },
      },
      (_error, stdout) => resolve(stdout === "" ? undefined : stdout),
    );
  });
}

/** Seconds in a `ps` elapsed time, `[[dd-]hh:]mm:ss`, or undefined when it is not one. */
export function elapsedSeconds(text: string): number | undefined {
  const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text);
  if (match === null) return undefined;
  const [, days = "0", hours = "0", minutes = "0", seconds = "0"] = match;
  return ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds);
}

/** The processes `ps` lists in `group`, each with when it started, to within a second. */
async function listGroup(group: number): Promise<GroupMember[]> {
  // Every process, then filtered here: `ps -g` selects by group on Linux but not on macOS.
  const table = await toolOutput("ps", ["-A", "-o", "pid=,pgid=,etime="]);
  if (table === undefined) return [];
  const now = Date.now();
  const members: GroupMember[] = [];
  for (const line of table.split("\n")) {
    const [pid, pgid, elapsed] = line.trim().split(/\s+/);
    if (Number(pgid) !== group) continue;
    const id = Number(pid);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    const seconds = elapsedSeconds(elapsed ?? "");
    members.push(
      seconds === undefined ? { pid: id } : { pid: id, startedAt: now - seconds * 1000 },
    );
  }
  return members;
}

/** Shared implementation for macOS and Linux: POSIX signals, process groups, modes and user IDs. */
export function posixHost(
  { workingDirectories, ...spec }: PosixHostSpec,
  arch: string,
): HostPlatform {
  return {
    ...spec,
    arch,
    target: `${spec.os}-${arch}`,
    nullDevice: "/dev/null",
    isFileName: (name) =>
      name !== "" && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\0"),
    permissionModes: true,
    scriptShell: SCRIPT_SHELL,
    shellCommand(line) {
      if (line.trim() === "" || line.includes("\0"))
        throw new Error("A command line must not be blank or contain a NUL character.");
      return [SCRIPT_SHELL, "-c", line];
    },
    noopExecutable: "/usr/bin/true",
    searchPathProbe: (marker) =>
      `/usr/bin/printf '%s\\n' '${marker}_BEGIN'; /usr/bin/printenv PATH; /usr/bin/printf '%s\\n' '${marker}_END'`,
    isSuperuser: () => currentUser() === 0,
    codePublisher: async () => null,
    ownedByCurrentUser(_path, { uid }) {
      const user = currentUser();
      return user !== undefined && BigInt(uid) === BigInt(user);
    },
    ownerOnly: (_path, { mode }) => (BigInt(mode) & BigInt(GROUP_AND_OTHER_BITS)) === 0n,
    othersCanWrite: (_path, { mode }) => writableByOthers(mode),
    openNoFollow: posixOpenNoFollow,
    makePrivateDirectory: posixMakePrivateDirectory,
    makePrivateDirectorySync: posixMakePrivateDirectorySync,
    replaceFile: (from, to, { rename: replace = rename } = {}) => replace(from, to),
    syncDirectory: posixSyncDirectory,
    processExists: (pid) => Number.isSafeInteger(pid) && pid > 0 && probe(pid),
    processGroupExists: (group) => isAgentGroup(group) && probe(-group),
    stopProcessGroup(group, force) {
      // kill(-1) signals every process the user owns, and kill(-0) the caller's own group.
      if (!isAgentGroup(group)) throw new Error(`refusing to signal process group ${group}`);
      try {
        process.kill(-group, force ? "SIGKILL" : "SIGTERM");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    },
    forceStop(child: StoppableProcess) {
      child.kill("SIGKILL");
    },
    forceStopTree(child: StoppableProcess) {
      try {
        // The child leads its own process group when it was spawned detached.
        if (child.pid !== undefined && isAgentGroup(child.pid)) {
          process.kill(-child.pid, "SIGKILL");
          return;
        }
      } catch {
        // Not a group leader, or already gone: fall through to the child itself.
      }
      child.kill("SIGKILL");
    },
    // Start ticks count from boot, so Linux pairs them with the boot ID in its lock records.
    processCreated: async () => undefined,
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
    async processGroupMembers(group) {
      if (!isAgentGroup(group)) return [];
      const members = await listGroup(group);
      if (members.length === 0) return [];
      const directories = await workingDirectories(members.map((member) => member.pid));
      return members.map((member) => {
        const workingDirectory = directories.get(member.pid);
        return workingDirectory === undefined ? member : { ...member, workingDirectory };
      });
    },
    onTerminationRequest(listener, options = {}) {
      const signals: NodeJS.Signals[] = [
        "SIGINT",
        "SIGTERM",
        ...(options.hangup ? ["SIGHUP" as const] : []),
      ];
      for (const signal of signals) process.on(signal, listener);
      return () => {
        for (const signal of signals) process.off(signal, listener);
      };
    },
  };
}
