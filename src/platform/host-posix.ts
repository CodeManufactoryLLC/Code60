import { execFile } from "node:child_process";
import { rename } from "node:fs/promises";
import type { HostPlatform, PosixOs, StoppableProcess } from "./host.js";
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
> & { os: PosixOs };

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

/** Shared implementation for macOS and Linux: POSIX signals, process groups, modes and user IDs. */
export function posixHost(spec: PosixHostSpec, arch: string): HostPlatform {
  return {
    ...spec,
    arch,
    target: `${spec.os}-${arch}`,
    nullDevice: "/dev/null",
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
