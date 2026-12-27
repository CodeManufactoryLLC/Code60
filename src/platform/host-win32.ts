import { execFile, spawnSync } from "node:child_process";
import { lstatSync, statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { win32 } from "node:path";
import type { EntryIdentity, HostPlatform, StoppableProcess } from "./host.js";
import { win32OpenNoFollow } from "./open-no-follow.js";
import { type HelperRunner, runsAsProgram, win32OpenPath, win32OpenWith } from "./open-with.js";
import { replaceWithRetry, syncFileContents } from "./private-directory.js";
import { runWindowsHelper, runWindowsHelperAsync } from "./win32-helper.js";

/**
 * Windows adapter for the host platform port.
 *
 * It uses tools that ship with Windows and the Code60 host helper (`native/windows`), always
 * with argument arrays and never through a shell string. Ownership and owner-only checks ask the
 * helper for the object's owner and access control list, because Node reports neither on Windows.
 * Each question starts the helper, so an answer is kept for as long as the object is unchanged.
 * There is no open flag that refuses a final link, so an open without following checks the entry
 * before opening and the handle against it afterwards. What Windows cannot express yet fails
 * closed here instead of pretending:
 * - There are no process groups and no polite stop for a console process. A group is the process
 *   tree under its root, and every stop is a forced tree stop. A Job Object would also catch
 *   descendants that outlive their root; that needs the helper too.
 */

/** What the helper reports about one object's ownership. */
interface ObjectSecurity {
  ownedByCurrentUser: boolean;
  ownerOnly: boolean;
  othersCanWrite: boolean;
}

/**
 * How many ownership answers are kept. A long-running backend judges files with new names all
 * the time, such as log segments, so the oldest answers make way for new ones.
 */
const KEPT_ANSWERS = 2048;

/**
 * Names the object an entry describes and its last change: volume, file number and change time.
 * Windows moves the change time whenever the owner or the access list changes, and a replaced
 * object has another file number. Undefined when the entry lacks any of them.
 */
function entryStamp(entry: EntryIdentity | undefined): string | undefined {
  const changed = entry?.ctimeNs ?? entry?.ctimeMs;
  if (entry?.dev === undefined || entry.ino === undefined || changed === undefined)
    return undefined;
  return `${entry.dev}:${entry.ino}:${changed}`;
}

/** How long Windows may take to check one file's code signature. */
const SIGNATURE_CHECK_MS = 120_000;

/** Parses `inspect` output, refusing anything but the exact shape the helper prints. */
function parseObjectSecurity(output: string): ObjectSecurity {
  let value: unknown;
  try {
    value = JSON.parse(output);
  } catch {
    throw new Error("The Windows host helper returned an unreadable answer");
  }
  const record = value as { owner?: unknown; ownerOnly?: unknown; othersCanWrite?: unknown } | null;
  if (
    record === null ||
    typeof record !== "object" ||
    (record.owner !== "current" && record.owner !== "other") ||
    typeof record.ownerOnly !== "boolean" ||
    typeof record.othersCanWrite !== "boolean" ||
    Object.keys(record).length !== 3
  )
    throw new Error("The Windows host helper returned an unreadable answer");
  return {
    ownedByCurrentUser: record.owner === "current",
    ownerOnly: record.ownerOnly,
    othersCanWrite: record.othersCanWrite,
  };
}

/** A root that can be the head of an agent's tree: never the system idle or system process, or us. */
function isAgentRoot(pid: number): boolean {
  return Number.isSafeInteger(pid) && pid > 4 && pid !== process.pid;
}

/** The system calls the adapter makes. Tests replace them to check exactly what would run. */
export interface Win32System {
  /** Runs a system program to completion and returns its exit code, or null if it did not run. */
  run(file: string, args: readonly string[]): number | null;
  /**
   * Runs a system program and resolves with its output, or undefined when it fails or takes
   * longer than `timeoutMs` (15 seconds unless given).
   */
  query(file: string, args: readonly string[], timeoutMs?: number): Promise<string | undefined>;
  /** `process.kill`: with signal 0 it only tests for existence. */
  kill(pid: number, signal: number): void;
  on(signal: NodeJS.Signals, listener: () => void): void;
  off(signal: NodeJS.Signals, listener: () => void): void;
  /** Asks the host helper about the owner and access control list of the object at `path`. */
  inspect(path: string): string;
  /**
   * What `lstat` reports about the object at `path` now, with big integers when `bigint` is set
   * so it compares with an entry read the same way; undefined when nothing is there.
   */
  entry(path: string, bigint: boolean): EntryIdentity | undefined;
  /** Has the host helper create a private directory (and, unless `exclusive`, its parents). */
  makePrivateDirectory(path: string, exclusive: boolean): Promise<void>;
  makePrivateDirectorySync(path: string): void;
  /** Whether `path` is a directory now; false when nothing is there. */
  isDirectory(path: string): Promise<boolean>;
  isDirectorySync(path: string): boolean;
  /**
   * Has the host helper end a process and everything it started, judged by parent and creation
   * time so a reused process ID is never taken for a child. A process already gone is not an error.
   */
  stopTree(pid: number): void;
  /** Has the host helper report a running process's creation stamp. */
  identity(pid: number): Promise<string>;
  /** Runs an Open or Open with operation of the host helper, which may wait on the person. */
  openWith?: HelperRunner;
}

/** Parses `identity` output: a creation stamp, null for no running process, nothing else. */
function parseIdentity(output: string): string | null {
  let value: unknown;
  try {
    value = JSON.parse(output);
  } catch {
    throw new Error("The Windows host helper returned an unreadable answer");
  }
  if (value === null) return null;
  const record = value as { created?: unknown };
  if (
    typeof record !== "object" ||
    typeof record.created !== "string" ||
    !/^[1-9]\d{0,19}$/.test(record.created) ||
    Object.keys(record).length !== 1
  )
    throw new Error("The Windows host helper returned an unreadable answer");
  return record.created;
}

const notThere = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ENOENT" || code === "ENOTDIR") return false;
  throw error;
};

const realSystem: Win32System = {
  inspect: (path) => runWindowsHelper(["inspect", path]),
  entry: (path, bigint) => lstatSync(path, { bigint, throwIfNoEntry: false }),
  identity: (pid) => runWindowsHelperAsync(["identity", String(pid)]),
  openWith: (args, timeoutMs) => runWindowsHelperAsync(args, undefined, timeoutMs),
  stopTree: (pid) => {
    runWindowsHelper(["stop-tree", String(pid)]);
  },
  makePrivateDirectory: async (path, exclusive) => {
    await runWindowsHelperAsync([exclusive ? "mkdir-private-new" : "mkdir-private", path]);
  },
  makePrivateDirectorySync: (path) => {
    runWindowsHelper(["mkdir-private", path]);
  },
  isDirectory: (path) => stat(path).then((info) => info.isDirectory(), notThere),
  isDirectorySync: (path) => {
    try {
      return statSync(path).isDirectory();
    } catch (error) {
      return notThere(error);
    }
  },
  run: (file, args) =>
    spawnSync(file, [...args], { stdio: "ignore", timeout: 10_000, windowsHide: true }).status,
  query: (file, args, timeoutMs = 15_000) =>
    new Promise((resolve) => {
      execFile(
        file,
        [...args],
        { timeout: timeoutMs, encoding: "utf8", windowsHide: true },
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
  let elevated: boolean | undefined;
  const openWithHelper: HelperRunner =
    system.openWith ?? (() => Promise.reject(new Error("Open with needs the Windows host helper")));

  // The helper accepts only local absolute paths; anything else is refused before it runs.
  const absolute = (path: string, what: string) => {
    if (typeof path !== "string" || !win32.isAbsolute(path) || path.includes("\0"))
      throw new Error(`${what} need an absolute path`);
    return path;
  };
  const kept = new Map<string, { stamp: string; answer: ObjectSecurity }>();
  /**
   * Judges the object `entry` describes. An earlier answer stands only for the same object,
   * unchanged. A new answer is kept only when the object at `path` is, after the helper has
   * looked at it, still the one `entry` describes: otherwise the helper may have judged another
   * object, and that answer is used once and not kept. A failure is never kept.
   */
  const security = (path: string, entry?: EntryIdentity): ObjectSecurity => {
    absolute(path, "Windows ownership checks");
    const stamp = entryStamp(entry);
    const earlier = stamp === undefined ? undefined : kept.get(path);
    if (earlier !== undefined && earlier.stamp === stamp) return earlier.answer;
    const answer = parseObjectSecurity(system.inspect(path));
    if (stamp === undefined) return answer;
    kept.delete(path);
    if (entryStamp(system.entry(path, typeof entry?.ino === "bigint")) === stamp) {
      if (kept.size >= KEPT_ANSWERS) kept.delete(kept.keys().next().value as string);
      kept.set(path, { stamp, answer });
    }
    return answer;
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
    // cmd.exe parses the rest of its own command line, not the C runtime's quoting the helper
    // writes: an inner double quote would arrive escaped, a line break would end the command
    // early and a trailing backslash would arrive doubled. Such a line is refused, never mangled.
    shellCommand(line) {
      if (line.trim() === "" || /["\0\r\n]|\\$/.test(line))
        throw new Error(
          "On Windows a command line must not be blank, contain a double quote or a line break, or end in a backslash.",
        );
      return [cmd, "/d", "/s", "/c", line];
    },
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
    // The helper is given only absolute paths, each as one argument.
    openPath: (path) => win32OpenPath(openWithHelper)(absolute(path, "Open")),
    openWith: {
      apps: (paths) =>
        win32OpenWith(openWithHelper).apps(paths.map((path) => absolute(path, "Open with"))),
      open: (path, app) => win32OpenWith(openWithHelper).open(absolute(path, "Open with"), app),
      other: (path) => win32OpenWith(openWithHelper).other(absolute(path, "Open with")),
      otherOpensFolders: false,
    },
    runsAsProgram: (path, entry) => runsAsProgram("win32", path, entry),
    // Windows registers login items through the shell's own API; there is no file to write.
    autostartEntry: () => null,
    guardsUserFolders: false,
    // Node reports 0o666, or 0o444 for a read-only file; the access list holds the permissions.
    permissionModes: false,
    isSuperuser() {
      // `net session` succeeds only in an elevated process.
      elevated ??= system.run(win32.join(system32, "net.exe"), ["session"]) === 0;
      return elevated;
    },
    codePublisher(path) {
      // The path travels inside a single-quoted PowerShell string, where only a quote is special.
      const literal = absolute(path, "Code signature checks").replaceAll("'", "''");
      // Windows hashes the whole file, and a first PowerShell start is slow: a large program on
      // a busy machine takes well over the usual budget, and a late answer would read as unsigned.
      return system
        .query(
          powershell,
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `$s = Get-AuthenticodeSignature -LiteralPath '${literal}'; if ($s.Status -eq 'Valid') { $s.SignerCertificate.GetNameInfo('SimpleName', $false) }`,
          ],
          SIGNATURE_CHECK_MS,
        )
        .then((output) => {
          const name = output?.trim() ?? "";
          return name.length > 0 && name.length <= 256 && !/[\r\n]/.test(name) ? name : null;
        });
    },
    // One inspection answers all three, and stands until the object is replaced or changed.
    ownedByCurrentUser: (path, entry) => security(path, entry).ownedByCurrentUser,
    ownerOnly: (path, entry) => security(path, entry).ownerOnly,
    othersCanWrite: (path, entry) => security(path, entry).othersCanWrite,
    openNoFollow: win32OpenNoFollow,
    // An existing directory is left as it is, as `mkdir -p` does, without running the helper.
    async makePrivateDirectory(path, { exclusive = false } = {}) {
      absolute(path, "Private directories");
      if (!exclusive && (await system.isDirectory(path))) return;
      await system.makePrivateDirectory(path, exclusive);
    },
    makePrivateDirectorySync(path) {
      absolute(path, "Private directories");
      if (!system.isDirectorySync(path)) system.makePrivateDirectorySync(path);
    },
    replaceFile: (from, to, { rename } = {}) =>
      replaceWithRetry(from, to, rename ? { replace: rename } : {}),
    // Node cannot open a directory on Windows, and NTFS journals the rename itself.
    syncDirectory: async () => {},
    syncFile: syncFileContents,
    processExists: (pid) => Number.isSafeInteger(pid) && pid > 0 && probe(pid),
    processGroupExists: (group) => isAgentRoot(group) && probe(group),
    stopProcessGroup(group) {
      if (!isAgentRoot(group)) throw new Error(`refusing to signal process group ${group}`);
      system.stopTree(group);
    },
    forceStop(child: StoppableProcess) {
      child.kill();
    },
    forceStopTree(child: StoppableProcess) {
      if (child.pid !== undefined && isAgentRoot(child.pid)) system.stopTree(child.pid);
      child.kill();
    },
    // No process groups: the helper's Job Object ends an agent's whole tree with its root.
    processGroupMembers: async () => [],
    async processCreated(pid) {
      // Only a real process ID reaches the helper; anything else names no running process.
      if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0xffffffff) return null;
      return parseIdentity(await system.identity(pid));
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
