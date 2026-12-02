import { execFile, spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { win32 } from "node:path";
import type { HostPlatform, StoppableProcess } from "./host.js";
import { runWindowsHelper } from "./win32-helper.js";

/**
 * Windows adapter for the host platform port (KB-ARCH-009). It is not yet a supported host:
 * `hostPlatform()` still refuses Windows, and this adapter exists so the contract suite can run
 * against it on a Windows runner while the remaining pieces are built.
 *
 * It uses tools that ship with Windows and the Code60 host helper (`native/windows`), always
 * with argument arrays and never through a shell string. Ownership and owner-only checks ask the
 * helper for the object's owner and access control list, because Node reports neither on Windows.
 * What Windows cannot express yet fails closed here instead of pretending:
 * - There is no flag that refuses a final symbolic link, so the no-follow flags are empty and
 *   callers get no protection from them yet.
 * - There are no process groups and no polite stop for a console process. A group is the process
 *   tree under its root, and every stop is a forced tree stop. A Job Object would also catch
 *   descendants that outlive their root; that needs the helper too.
 */

/** What the helper reports about one object's ownership. */
interface ObjectSecurity {
  ownedByCurrentUser: boolean;
  ownerOnly: boolean;
}

/** Parses `inspect` output, refusing anything but the exact shape the helper prints. */
function parseObjectSecurity(output: string): ObjectSecurity {
  let value: unknown;
  try {
    value = JSON.parse(output);
  } catch {
    throw new Error("The Windows host helper returned an unreadable answer");
  }
  const record = value as { owner?: unknown; ownerOnly?: unknown } | null;
  if (
    record === null ||
    typeof record !== "object" ||
    (record.owner !== "current" && record.owner !== "other") ||
    typeof record.ownerOnly !== "boolean" ||
    Object.keys(record).length !== 2
  )
    throw new Error("The Windows host helper returned an unreadable answer");
  return { ownedByCurrentUser: record.owner === "current", ownerOnly: record.ownerOnly };
}

/** A root that can be the head of an agent's tree: never the system idle or system process, or us. */
function isAgentRoot(pid: number): boolean {
  return Number.isSafeInteger(pid) && pid > 4 && pid !== process.pid;
}

/** The system calls the adapter makes. Tests replace them to check exactly what would run. */
export interface Win32System {
  /** Runs a system program to completion and returns its exit code, or null if it did not run. */
  run(file: string, args: readonly string[]): number | null;
  /** Runs a system program and resolves with its output, or undefined when it fails. */
  query(file: string, args: readonly string[]): Promise<string | undefined>;
  /** `process.kill`: with signal 0 it only tests for existence. */
  kill(pid: number, signal: number): void;
  on(signal: NodeJS.Signals, listener: () => void): void;
  off(signal: NodeJS.Signals, listener: () => void): void;
  /** Asks the host helper about the owner and access control list of the object at `path`. */
  inspect(path: string): string;
}

const realSystem: Win32System = {
  inspect: (path) => runWindowsHelper(["inspect", path]),
  run: (file, args) =>
    spawnSync(file, [...args], { stdio: "ignore", timeout: 10_000, windowsHide: true }).status,
  query: (file, args) =>
    new Promise((resolve) => {
      execFile(
        file,
        [...args],
        { timeout: 15_000, encoding: "utf8", windowsHide: true },
        (error, stdout) => resolve(error === null ? stdout : undefined),
      );
    }),
  kill: (pid, signal) => {
    process.kill(pid, signal);
  },
  on: (signal, listener) => {
    process.on(signal, listener);
  },
  off: (signal, listener) => {
    process.off(signal, listener);
  },
};

export function win32Host(
  arch: string,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
  system: Win32System = realSystem,
): HostPlatform {
  const probe = (pid: number): boolean => {
    try {
      system.kill(pid, 0);
      return true;
    } catch (error) {
      // Access denied still proves the process exists.
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  };
  const configuredRoot = env.SystemRoot ?? env.SYSTEMROOT;
  const systemRoot =
    configuredRoot && win32.isAbsolute(configuredRoot) && !/[\0\r\n"]/.test(configuredRoot)
      ? win32.normalize(configuredRoot)
      : "C:\\Windows";
  const system32 = win32.join(systemRoot, "System32");
  const cmd = win32.join(system32, "cmd.exe");
  const powershell = win32.join(system32, "WindowsPowerShell", "v1.0", "powershell.exe");
  const taskkill = win32.join(system32, "taskkill.exe");
  let elevated: boolean | undefined;

  const security = (path: string): ObjectSecurity => {
    // The helper accepts only local absolute paths; anything else is refused before it runs.
    if (typeof path !== "string" || !win32.isAbsolute(path) || path.includes("\0"))
      throw new Error("Windows ownership checks need an absolute path");
    return parseObjectSecurity(system.inspect(path));
  };

  /** Stops a process and everything under it. Absence of the process is not an error. */
  const stopTree = (pid: number) => {
    system.run(taskkill, ["/PID", String(pid), "/T", "/F"]);
  };

  return {
    os: "win32",
    arch,
    target: `win32-${arch}`,
    describe: (osRelease) => `Windows ${osRelease}`,
    // NTFS is case-insensitive by default and accepts both separators.
    pathKey: (path) => path.replaceAll("/", "\\").toLowerCase(),
    nullDevice: "\\\\.\\NUL",
    defaultShell: cmd,
    terminalShells: [powershell, cmd],
    terminalShellArgs: (name) => (/^(?:powershell|pwsh)(?:\.exe)?$/i.test(name) ? ["-NoLogo"] : []),
    scriptShell: cmd,
    // doskey with an argument defines a console macro and exits successfully without output.
    noopExecutable: win32.join(system32, "doskey.exe"),
    searchPathProbe: (marker) => `echo ${marker}_BEGIN& echo %PATH%& echo ${marker}_END`,
    toolDirectories: (home) => [
      win32.join(home, "AppData", "Roaming", "npm"),
      win32.join(home, "AppData", "Local", "Microsoft", "WindowsApps"),
      system32,
      systemRoot,
    ],
    // The URL is one argument to a fixed system program; no shell ever parses it.
    openCommand: (url) => ({
      file: win32.join(system32, "rundll32.exe"),
      args: ["url.dll,FileProtocolHandler", url],
    }),
    // Windows registers login items through the shell's own API; there is no file to write.
    autostartEntry: () => null,
    guardsUserFolders: false,
    isSuperuser() {
      // `net session` succeeds only in an elevated process.
      elevated ??= system.run(win32.join(system32, "net.exe"), ["session"]) === 0;
      return elevated;
    },
    // Asked afresh every time: an answer about a path is only as current as the question.
    ownedByCurrentUser: (path) => security(path).ownedByCurrentUser,
    ownerOnly: (path) => security(path).ownerOnly,
    noFollow: 0,
    nonBlocking: 0,
    readNoFollow: constants.O_RDONLY,
    processExists: (pid) => Number.isSafeInteger(pid) && pid > 0 && probe(pid),
    processGroupExists: (group) => isAgentRoot(group) && probe(group),
    stopProcessGroup(group) {
      if (!isAgentRoot(group)) throw new Error(`refusing to signal process group ${group}`);
      stopTree(group);
    },
    forceStop(child: StoppableProcess) {
      child.kill();
    },
    forceStopTree(child: StoppableProcess) {
      if (child.pid !== undefined && isAgentRoot(child.pid)) stopTree(child.pid);
      child.kill();
    },
    commandLine(pid) {
      if (!Number.isSafeInteger(pid) || pid <= 0) return Promise.resolve(undefined);
      return system
        .query(powershell, [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
        ])
        .then((output) => output?.trim() || undefined);
    },
    onTerminationRequest(listener, options = {}) {
      // Ctrl+C, Ctrl+Break and a supervisor's stop; closing the console window raises SIGHUP.
      const signals: NodeJS.Signals[] = [
        "SIGINT",
        "SIGTERM",
        "SIGBREAK",
        ...(options.hangup ? ["SIGHUP" as const] : []),
      ];
      for (const signal of signals) system.on(signal, listener);
      return () => {
        for (const signal of signals) system.off(signal, listener);
      };
    },
  };
}
