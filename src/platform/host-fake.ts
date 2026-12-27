import {
  type AdapterOs,
  type GroupMember,
  type HostPlatform,
  hostAdapterFor,
  runningAdapter,
} from "./host.js";
import { GROUP_AND_OTHER_BITS, writableByOthers } from "./modes.js";
import type { AppsForPath, OtherApp } from "./open-with.js";

export interface FakeHostOptions {
  os?: AdapterOs;
  arch?: string;
  /** The user this fake process runs as; 0 is the superuser. */
  user?: number;
  /** Process identifiers that exist when the fake starts. */
  processes?: Iterable<number>;
  /** Process groups that exist when the fake starts. */
  groups?: Iterable<number>;
  /** Command lines reported for existing processes. */
  commandLines?: Record<number, string>;
  /** Files with a trusted code signature, and the publisher each one names. */
  publishers?: Record<string, string>;
  /** Groups that ignore a polite stop request and only end when forced. */
  stubbornGroups?: Iterable<number>;
  /**
   * The processes reported in each live group. A live group not named here reports its leader
   * alone, when the leader is alive, with no start time or working directory.
   */
  groupMembers?: Record<number, readonly GroupMember[]>;
  /** The programs reported for each path; a path not named here has none. */
  apps?: Record<string, AppsForPath>;
  /** Paths whose opening fails, each with the system's complaint. */
  openFailures?: Record<string, string>;
  /** What the person does in the system's program chooser; cancels unless given. */
  otherApp?: OtherApp;
}

/** A file or folder the fake opened: in its default program when `app` is null. */
export interface FakeHostOpen {
  path: string;
  app: string | null;
}

interface FakeHostStop {
  target: "process" | "tree" | "group";
  id: number | undefined;
  force: boolean;
}

/** A host platform whose processes, user and stop requests live in memory. */
export interface FakeHost extends HostPlatform {
  /** Live process identifiers. Stopping a process or its tree removes it. */
  readonly processes: Set<number>;
  /** Live process groups. A stop removes the group, unless it is stubborn and the stop is polite. */
  readonly groups: Set<number>;
  /** Every stop request, in order. */
  readonly stops: FakeHostStop[];
  /** Every file or folder opened, in order. Failed opens are not recorded. */
  readonly opened: FakeHostOpen[];
  /** Number of termination listeners currently registered. */
  terminationListeners(): number;
  /** Delivers a stop request as the user, a supervisor, or a closed terminal would. */
  requestTermination(kind?: "stop" | "hangup"): void;
}

/**
 * In-memory implementation of the host platform port for tests above `src/platform`. Everything
 * that is a fixed property of an operating system (shells, tool directories, path comparison) comes
 * from that system's real adapter, so the fake cannot drift from it. Everything with an effect
 * (signals, process tables, the current user) is simulated and recorded.
 */
export function createFakeHost(options: FakeHostOptions = {}): FakeHost {
  const real = hostAdapterFor(options.os ?? "linux", options.arch ?? "x64");
  const user = options.user ?? 501;
  const processes = new Set(options.processes ?? []);
  const groups = new Set(options.groups ?? []);
  const stubborn = new Set(options.stubbornGroups ?? []);
  const stops: FakeHostStop[] = [];
  const listeners = new Set<{ listener: () => void; hangup: boolean }>();
  const agentGroup = (group: number) => Number.isSafeInteger(group) && group > 1;
  const opened: FakeHostOpen[] = [];
  const open = async (path: string, app: string | null) => {
    const failure = options.openFailures?.[path];
    if (failure !== undefined) throw new Error(failure);
    opened.push({ path, app });
  };
  return {
    ...real,
    processes,
    groups,
    stops,
    opened,
    openPath: (path) => open(path, null),
    // Linux offers no Open with, as its adapter does not.
    openWith:
      real.openWith === null
        ? null
        : {
            apps: async (paths) =>
              paths.map((path) => options.apps?.[path] ?? { apps: [], defaultApp: null }),
            open: (path, app) => open(path, app),
            other: async () => options.otherApp ?? { kind: "cancelled" },
            otherOpensFolders: real.openWith.otherOpensFolders,
          },
    isSuperuser: () => user === 0,
    codePublisher: async (path) => options.publishers?.[path] ?? null,
    // Ownership is judged from the entry, POSIX-style, for every simulated operating system.
    ownedByCurrentUser: (_path, { uid }) => BigInt(uid) === BigInt(user),
    ownerOnly: (_path, { mode }) => (BigInt(mode) & BigInt(GROUP_AND_OTHER_BITS)) === 0n,
    othersCanWrite: (_path, { mode }) => writableByOthers(mode),
    // Files are real, so they are opened, created, replaced and flushed the way the machine
    // running the test does it.
    openNoFollow: (...args) => runningAdapter().openNoFollow(...args),
    makePrivateDirectory: (...args) => runningAdapter().makePrivateDirectory(...args),
    makePrivateDirectorySync: (path) => runningAdapter().makePrivateDirectorySync(path),
    replaceFile: (...args) => runningAdapter().replaceFile(...args),
    syncDirectory: (...args) => runningAdapter().syncDirectory(...args),
    syncFile: (path) => runningAdapter().syncFile(path),
    processExists: (pid) => Number.isSafeInteger(pid) && pid > 0 && processes.has(pid),
    processGroupExists: (group) => agentGroup(group) && groups.has(group),
    stopProcessGroup(group, force) {
      if (!agentGroup(group)) throw new Error(`refusing to signal process group ${group}`);
      stops.push({ target: "group", id: group, force });
      if (force || !stubborn.has(group)) {
        groups.delete(group);
        processes.delete(group);
      }
    },
    forceStop(child) {
      stops.push({ target: "process", id: child.pid, force: true });
      if (child.pid !== undefined) processes.delete(child.pid);
    },
    forceStopTree(child) {
      stops.push({ target: "tree", id: child.pid, force: true });
      if (child.pid !== undefined) {
        processes.delete(child.pid);
        groups.delete(child.pid);
      }
    },
    commandLine: async (pid) =>
      processes.has(pid) ? (options.commandLines?.[pid] ?? `process ${pid}`) : undefined,
    async processGroupMembers(group) {
      // Windows has no process groups, and the fake answers as its adapter does.
      if (real.os === "win32" || !agentGroup(group) || !groups.has(group)) return [];
      const named = options.groupMembers?.[group];
      if (named !== undefined) return [...named];
      return processes.has(group) ? [{ pid: group }] : [];
    },
    processCreated: async (pid) => (processes.has(pid) ? `created-${pid}` : null),
    onTerminationRequest(listener, { hangup = false } = {}) {
      const entry = { listener, hangup };
      listeners.add(entry);
      return () => {
        listeners.delete(entry);
      };
    },
    terminationListeners: () => listeners.size,
    requestTermination(kind = "stop") {
      for (const entry of [...listeners]) if (kind === "stop" || entry.hangup) entry.listener();
    },
  };
}
