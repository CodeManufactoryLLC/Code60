import type { FileHandle } from "node:fs/promises";
import type { ExecutableCommand } from "./command.js";
import { darwinHost } from "./host-darwin.js";
import { linuxHost } from "./host-linux.js";
import { win32Host } from "./host-win32.js";
import type { NoFollowOptions } from "./open-no-follow.js";
import type { ItemEntry, OpenWithHost } from "./open-with.js";

/** Operating systems Code60 runs on, each with its own adapter. */
export type HostOs = "darwin" | "linux" | "win32";
/** Operating systems that have an adapter: the same as those Code60 supports. */
export type AdapterOs = HostOs;
/** The POSIX hosts, which share most of their adapter. */
export type PosixOs = Exclude<HostOs, "win32">;

/**
 * What `lstat` reported about which object an entry describes and when it last changed. Node
 * fills these in for every entry; an entry without them is judged without them.
 */
export interface EntryIdentity {
  readonly dev?: number | bigint;
  readonly ino?: number | bigint;
  readonly ctimeNs?: bigint;
  readonly ctimeMs?: number | bigint;
}

/** The part of a child process the host needs in order to stop it. */
export interface StoppableProcess {
  readonly pid?: number | undefined;
  kill(signal?: NodeJS.Signals | number): boolean;
}

/** One process of an agent's process group, as the operating system reports it. */
export interface GroupMember {
  readonly pid: number;
  /** When it started, in milliseconds since the epoch, to within a second; absent when unknown. */
  readonly startedAt?: number;
  /** Its working directory; absent when the operating system did not say. */
  readonly workingDirectory?: string;
}

/**
 * The host platform port: every operating-system difference that code outside
 * `src/platform` depends on. One adapter per operating system implements it, an in-memory fake
 * implements it for tests, and the adapter contract suite holds all of them to the same behavior.
 * Code outside this module must ask the port instead of reading `process.platform`, naming a
 * signal, or spelling a system path.
 */
export interface HostPlatform {
  readonly os: AdapterOs;
  readonly arch: string;
  /** `<os>-<arch>`: the key release archives and payloads are published under. */
  readonly target: string;
  /** Human-readable operating-system name for diagnostics. */
  describe(osRelease: string): string;

  /** Key under which two spellings of one path compare equal on the default filesystem. */
  pathKey(path: string): string;
  /** A path that discards writes and reads as empty. */
  readonly nullDevice: string;

  /** Shell used to recover the user's search path when the account names none. */
  readonly defaultShell: string;
  /** Interactive terminal shells to fall back on, in preference order. */
  readonly terminalShells: readonly string[];
  /** Arguments that make the named shell start as the user's terminal shell. */
  terminalShellArgs(shellName: string): readonly string[];
  /** Shell given to package-manager scripts. */
  readonly scriptShell: string;
  /**
   * The program and arguments that run `line`, a command line a person saved (such as a
   * project's check command), through `scriptShell`, with the whole line as one argument. Throws
   * for a blank line and for one this host's shell cannot be handed intact.
   */
  shellCommand(line: string): readonly [string, ...string[]];
  /** An executable that does nothing and succeeds. */
  readonly noopExecutable: string;
  /**
   * A shell command that prints the search path between `<marker>_BEGIN` and `<marker>_END` lines,
   * using absolute tool paths so the user's startup files cannot replace them.
   */
  searchPathProbe(marker: string): string;
  /** System directories searched for tools after the user's own search path. */
  toolDirectories(home: string): readonly string[];
  /** The command that opens a URL in the user's default browser. */
  openCommand(url: string): ExecutableCommand;
  /**
   * Opens the file or folder at `path` in the program this system opens it with by default.
   * Throws when the system could not start it.
   */
  openPath(path: string): Promise<void>;
  /**
   * Open with: the programs this system records as able to open an item, and opening it in one.
   * Null where Code60 does not offer it (Linux, whose desktops keep no one such record).
   */
  readonly openWith: OpenWithHost | null;
  /**
   * Whether opening the item at `path` in its default program runs it as a program (an
   * application, installer or script), judged from its name and, on POSIX, its execute bits.
   * `entry` is what `stat` reported about it.
   */
  runsAsProgram(path: string, entry: ItemEntry): boolean;
  /**
   * The file that makes `command` start when the user logs in, or null when this operating system
   * registers login items through its own API instead of a file.
   */
  autostartEntry(
    env: Readonly<NodeJS.ProcessEnv>,
    command: readonly [string, ...string[]],
  ): { path: string; contents: string } | null;
  /** Whether the OS itself can deny access to folders the user owns (macOS privacy controls). */
  readonly guardsUserFolders: boolean;
  /**
   * Whether a file's mode bits say who may read or write it, as on POSIX. Windows keeps that in
   * access lists and reports a fixed mode, so a recorded mode proves nothing there: judge a live
   * path with `ownerOnly` and `othersCanWrite` instead.
   */
  readonly permissionModes: boolean;

  /** Whether this process runs with administrative rights that setup must refuse. */
  isSuperuser(): boolean;
  /**
   * The publisher named by the code signature of the file at `path`, when that signature is
   * intact and the system trusts it; otherwise null. Only Windows answers: there a program's
   * publisher is how an update is recognized as coming from whoever published the running one.
   * macOS checks an update's signature itself, and Linux packages carry none.
   */
  codePublisher(path: string): Promise<string | null>;
  /**
   * Whether the object at `path` belongs to the user running this process. `entry` is what
   * `lstat(path)` reported; POSIX judges its owner, and Windows asks for the object's owner
   * itself, because `stat` reports none there. Either way a link is judged as itself.
   *
   * This and the two judgments below are about the object `entry` describes, as it was when
   * `entry` was read. POSIX reads them out of `entry`. Windows asks the system once per object and
   * change: it gives the same answer again only while the object at `path` is still the one
   * `entry` describes and has not changed since, which the system's change time shows for every
   * change of owner or access list. An entry without identity or change time is asked about anew.
   */
  ownedByCurrentUser(
    path: string,
    entry: { readonly uid: number | bigint } & EntryIdentity,
  ): boolean;
  /**
   * Whether nobody but the owner (and the operating system) can use the object at `path`. POSIX
   * judges the mode in `entry`; Windows judges the object's access control list.
   */
  ownerOnly(path: string, entry: { readonly mode: number | bigint } & EntryIdentity): boolean;
  /**
   * Whether someone other than the owner and the system's administrators can change the object at
   * `path`, or replace what a directory holds. POSIX judges the group and other write bits in
   * `entry`; Windows judges the access list, where letting others add new entries to a directory
   * (as on a drive root) does not count, much as a POSIX sticky directory.
   */
  othersCanWrite(path: string, entry: { readonly mode: number | bigint } & EntryIdentity): boolean;
  /**
   * Opens `path` without following a final symbolic link or junction, and without waiting on a
   * FIFO or device. A final link is refused with an `ELOOP` error. `flags` may hold only access
   * flags, `O_APPEND` and `O_CREAT | O_EXCL`; anything that could change a file before the link
   * check ends, such as `O_TRUNC`, is refused. Earlier path components are the caller's to check.
   */
  openNoFollow(path: string, flags: number, options?: NoFollowOptions): Promise<FileHandle>;
  /**
   * Creates `path` as a private directory: only this user and the operating system can use it, or
   * anything later created inside it. POSIX uses mode 0700; Windows names this user as owner and
   * gives it a protected access list that its contents inherit. Missing parents are created the
   * same way and an existing directory is left as it is. With `exclusive`, the parent must exist
   * (`ENOENT`) and `path` must not (`EEXIST`), as a lock directory needs.
   */
  makePrivateDirectory(path: string, options?: { exclusive?: boolean }): Promise<void>;
  /** Synchronous form of {@link HostPlatform.makePrivateDirectory}, without `exclusive`. */
  makePrivateDirectorySync(path: string): void;
  /**
   * Replaces `to` with `from` in one step, never removing `to` first. Windows refuses a replace
   * while another process has either file open; the adapter retries that within a bounded
   * deadline and then reports the last error, so a lasting access denial is never masked.
   * `options.rename` replaces `fs.rename` for callers that inject their file system in tests.
   */
  replaceFile(
    from: string,
    to: string,
    options?: { rename?: (from: string, to: string) => Promise<void> },
  ): Promise<void>;
  /**
   * Makes the entries of the directory at `path` durable, after a rename or removal in it. POSIX
   * opens the directory without following a link and flushes it; Windows cannot open a directory
   * from Node, and NTFS journals the rename itself, so there it does nothing.
   */
  syncDirectory(
    path: string,
    options?: { open?: (path: string, flags: number) => Promise<FileHandle> },
  ): Promise<void>;
  /**
   * Makes the contents of the file at `path` durable. A flush is slow (on macOS it empties the
   * whole drive's cache, several milliseconds), so callers batch: see `flushPrivateWrites`.
   */
  syncFile(path: string): Promise<void>;

  /** Whether a process exists. Existence does not establish ownership. */
  processExists(pid: number): boolean;
  /** Whether any process remains in an agent's process group. */
  processGroupExists(group: number): boolean;
  /** Asks an agent's process group to stop, or forces it. Refuses groups that are not an agent's. */
  stopProcessGroup(group: number, force: boolean): void;
  /** Stops one child immediately, without a grace period. */
  forceStop(child: StoppableProcess): void;
  /** Stops a child and everything it started immediately. */
  forceStopTree(child: StoppableProcess): void;
  /** The command line the OS reports for a process, or undefined when it is gone. */
  commandLine(pid: number): Promise<string | undefined>;
  /**
   * The live processes of an agent's process group, each with when it started and its working
   * directory, so a group whose leader is gone can still be tied to the work that started it.
   * Empty when the group is gone, when `group` cannot be an agent's, when the system could not
   * be asked, and on Windows, which has no process groups (the helper's Job Object ends the tree
   * there instead). An empty answer never proves anything, so callers fail closed on it.
   */
  processGroupMembers(group: number): Promise<GroupMember[]>;
  /**
   * When a running process was created, as a stamp no other process ever shares, even across
   * reboots, so a reused process ID never matches it. Null when no such process is running;
   * undefined when this host cannot tell (POSIX, where Linux proves the same through procfs start
   * ticks and the boot ID instead).
   */
  processCreated(pid: number): Promise<string | null | undefined>;
  /**
   * Calls `listener` when the user or a supervisor asks this process to stop. With `hangup`, a
   * closed controlling terminal counts too. Returns a function that removes the listener.
   */
  onTerminationRequest(listener: () => void, options?: { hangup?: boolean }): () => void;
}

const adapters: Record<HostOs, (arch: string) => HostPlatform> = {
  darwin: darwinHost,
  linux: linuxHost,
  win32: (arch) => win32Host(arch),
};

export const isHostOs = (value: string): value is HostOs => Object.hasOwn(adapters, value);

/** The adapter for a named operating system. Throws for one Code60 does not support. */
export function hostPlatformFor(os: string, arch: string = process.arch): HostPlatform {
  if (!isHostOs(os)) throw new Error("Code60 supports macOS, Linux and Windows only");
  return adapters[os](arch);
}

/**
 * The adapter for a named operating system, for the contract suite and the in-memory fake.
 * Every operating system with an adapter is supported, so this is `hostPlatformFor`.
 */
export function hostAdapterFor(os: string, arch: string = process.arch): HostPlatform {
  return hostPlatformFor(os, arch);
}

let running: HostPlatform | undefined;

/**
 * The adapter for the operating system this process runs on, for `src/platform`'s own storage
 * primitives; it is not exported from the module.
 */
export function runningAdapter(): HostPlatform {
  running ??= hostAdapterFor(process.platform, process.arch);
  return running;
}

const resolved = new Map<string, HostPlatform>();

/** The adapter for the operating system this process runs on. */
export function hostPlatform(): HostPlatform {
  const key = `${process.platform}-${process.arch}`;
  let host = resolved.get(key);
  if (!host) {
    host = hostPlatformFor(process.platform, process.arch);
    resolved.set(key, host);
  }
  return host;
}
