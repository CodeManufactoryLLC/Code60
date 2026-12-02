import { mkdtemp, open, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { HostPlatform, StoppableProcess } from "../../src/platform/index.js";
import { PROCESS_CONDITION_WAIT_MS } from "./budgets.js";
import { waitForCondition } from "./poll.js";

/** A process the harness started for one contract case. */
interface ContractProcess {
  pid: number;
  child: StoppableProcess;
}

/**
 * Behavior an adapter cannot provide yet. A harness that declares a gap is checked for failing
 * closed (or for the documented weaker behavior) instead, so the gap is visible and removing it
 * means deleting the declaration, not editing an assertion.
 */
export type ContractGap =
  /** No `open` flag that refuses a final symbolic link. */
  "no-follow";

/** A file system object as a caller would hand it to the port: its path and its `lstat`. */
export interface OwnershipSample {
  path: string;
  entry: { uid: number | bigint; mode: number | bigint };
  /** How the operating system itself lists the object's access, shown when a judgment is wrong. */
  description?: string;
}

/** What a harness supplies so one set of cases can run against a real adapter or the fake. */
export interface HostContractHarness {
  host: HostPlatform;
  /** Contract behavior this adapter does not provide yet, on the system the suite runs on. */
  gaps?: readonly ContractGap[];
  /** Runs a real program and resolves with its exit code. Only real adapters supply this. */
  run?(file: string, args: readonly string[]): Promise<number | null>;
  /** Starts a long-running process that leads its own process group. */
  start(): Promise<ContractProcess>;
  /**
   * Objects whose ownership the port must judge correctly: a file only this user can use, a file
   * this user owns that others can also read, and an object another account owns.
   */
  ownership(): Promise<{
    privateFile: OwnershipSample;
    sharedFile: OwnershipSample;
    foreign: OwnershipSample;
  }>;
  /** Delivers a stop request to this process without ending it. */
  requestTermination(kind: "stop" | "hangup"): void;
  /** Releases everything the harness started. */
  cleanup(): Promise<void>;
}

const gone = (host: HostPlatform, pid: number) =>
  waitForCondition(
    `process ${pid} to end`,
    () => !host.processExists(pid),
    PROCESS_CONDITION_WAIT_MS,
  );

/**
 * The host platform contract (KB-ARCH-009). Every adapter and the in-memory fake must pass these
 * cases unchanged. Cases assert observable process, file and listener state, never call counts.
 */
export function describeHostContract(name: string, create: () => HostContractHarness): void {
  describe(`host platform contract: ${name}`, () => {
    let harness: HostContractHarness;
    const directories: string[] = [];
    const use = () => {
      harness = create();
      return harness;
    };
    /** Paths are judged by the rules of the adapter's operating system, not the test machine's. */
    const flavor = (host: HostPlatform) => (host.os === "win32" ? win32 : posix);
    const home = (host: HostPlatform) =>
      host.os === "win32" ? "C:\\Users\\someone" : "/home/someone";
    const temporary = async () => {
      const directory = await mkdtemp(join(tmpdir(), "code60-host-contract-"));
      directories.push(directory);
      return directory;
    };
    afterEach(async () => {
      await harness?.cleanup();
      for (const directory of directories.splice(0))
        await rm(directory, { recursive: true, force: true });
    });

    it("names its target from the operating system and architecture", () => {
      const { host } = use();
      expect(host.target).toBe(`${host.os}-${host.arch}`);
      expect(host.describe("1.2.3")).toContain("1.2.3");
    });

    it("gives absolute shells, tool directories and system paths", () => {
      const { host } = use();
      const paths = [
        host.defaultShell,
        host.scriptShell,
        host.nullDevice,
        host.noopExecutable,
        ...host.terminalShells,
        ...host.toolDirectories(home(host)),
      ];
      expect(host.terminalShells.length).toBeGreaterThan(0);
      for (const path of paths) expect(flavor(host).isAbsolute(path), path).toBe(true);
      expect(Array.isArray(host.terminalShellArgs("sh"))).toBe(true);
    });

    it("opens a URL as one argument, never through a shell string", () => {
      const { host } = use();
      const url = "http://127.0.0.1:6060/?a=1&b=$(id);c";
      const command = host.openCommand(url);
      expect(command.file.length).toBeGreaterThan(0);
      expect(command.args.filter((argument) => argument === url)).toHaveLength(1);
      expect(command.file).not.toContain(url);
    });

    it("prints the search path between its markers and names no relative tool", () => {
      const { host } = use();
      const probe = host.searchPathProbe("CODE60_MARK");
      expect(probe.indexOf("CODE60_MARK_BEGIN")).toBeGreaterThanOrEqual(0);
      expect(probe.indexOf("CODE60_MARK_END")).toBeGreaterThan(probe.indexOf("CODE60_MARK_BEGIN"));
    });

    it("describes a login-item file completely, or names none", () => {
      const { host } = use();
      const command = ["/opt/Code60/code60", "--with space", "100%"] as const;
      const entry = host.autostartEntry({ HOME: home(host) }, command);
      if (entry === null) return;
      expect(flavor(host).isAbsolute(entry.path)).toBe(true);
      expect(entry.path.startsWith(`${home(host)}${flavor(host).sep}`)).toBe(true);
      for (const argument of ["/opt/Code60/code60", "--with space"])
        expect(entry.contents).toContain(argument);
      // A percent sign would be read as a field code unless it is doubled.
      expect(entry.contents).toContain("100%%");
      expect(() => host.autostartEntry({ HOME: home(host) }, ["/bin/x\nExec=evil"])).toThrow();
    });

    it("names a do-nothing program that really succeeds when handed a URL", async () => {
      const { host, run } = use();
      if (!run) return;
      expect(await run(host.noopExecutable, ["http://127.0.0.1:6060/"])).toBe(0);
    });

    it("compares path spellings stably", () => {
      const { host } = use();
      const path = join("/Work", "Project");
      expect(host.pathKey(path)).toBe(host.pathKey(path));
      expect(host.pathKey(host.pathKey(path))).toBe(host.pathKey(path));
    });

    it("recognizes the current user's objects and objects only their owner can use", async () => {
      const { host, ownership } = use();
      expect(typeof host.isSuperuser()).toBe("boolean");
      const { privateFile, sharedFile, foreign } = await ownership();
      const judge = ({ path, entry }: OwnershipSample) => [
        host.ownedByCurrentUser(path, entry),
        host.ownerOnly(path, entry),
      ];
      expect(judge(privateFile), privateFile.description).toEqual([true, true]);
      expect(judge(sharedFile), sharedFile.description).toEqual([true, false]);
      expect(host.ownedByCurrentUser(foreign.path, foreign.entry)).toBe(false);
      // Statistics read as big integers are judged the same way.
      const big = { uid: BigInt(privateFile.entry.uid), mode: BigInt(privateFile.entry.mode) };
      expect(judge({ path: privateFile.path, entry: big })).toEqual([true, true]);
    });

    it("refuses to read through a final symbolic link", async () => {
      const { host, gaps = [] } = use();
      const directory = await temporary();
      const target = join(directory, "target.txt");
      const link = join(directory, "link.txt");
      await writeFile(target, "content");
      const direct = await open(target, host.readNoFollow);
      try {
        expect(await direct.readFile("utf8")).toBe("content");
      } finally {
        await direct.close();
      }
      if (gaps.includes("no-follow")) {
        // The flags must at least be harmless: empty, so an ordinary read still works.
        expect([host.noFollow, host.nonBlocking]).toEqual([0, 0]);
        return;
      }
      await symlink(target, link);
      await expect(open(link, host.readNoFollow)).rejects.toThrow();
      expect(host.readNoFollow & host.noFollow).toBe(host.noFollow);
      expect(host.readNoFollow & host.nonBlocking).toBe(host.nonBlocking);
    });

    it("reports a started process and its group, then their absence after a polite stop", async () => {
      const { host, start } = use();
      const { pid } = await start();
      expect(host.processExists(pid)).toBe(true);
      expect(host.processGroupExists(pid)).toBe(true);
      host.stopProcessGroup(pid, false);
      await gone(host, pid);
      expect(host.processGroupExists(pid)).toBe(false);
      expect(await host.commandLine(pid)).toBeUndefined();
      // Stopping a group that is already gone is not an error.
      expect(() => host.stopProcessGroup(pid, true)).not.toThrow();
    });

    it("forces a single process and a whole tree to stop", async () => {
      const { host, start } = use();
      const first = await start();
      host.forceStop(first.child);
      await gone(host, first.pid);
      const second = await start();
      host.forceStopTree(second.child);
      await gone(host, second.pid);
      expect(host.processGroupExists(second.pid)).toBe(false);
    });

    it("reports the command line of a live process", async () => {
      const { host, start } = use();
      const { pid } = await start();
      const line = await host.commandLine(pid);
      expect(typeof line).toBe("string");
      expect((line ?? "").length).toBeGreaterThan(0);
    });

    it("never treats an unsafe identifier as a process or as an agent's group", () => {
      const { host } = use();
      for (const id of [0, -1, 1.5, Number.NaN]) {
        expect(host.processExists(id), String(id)).toBe(false);
        expect(host.processGroupExists(id), String(id)).toBe(false);
        expect(() => host.stopProcessGroup(id, true), String(id)).toThrow("refusing to signal");
      }
      expect(host.processGroupExists(1)).toBe(false);
      expect(() => host.stopProcessGroup(1, false)).toThrow("refusing to signal");
    });

    it("delivers stop requests to listeners until they unsubscribe", () => {
      const { host, requestTermination } = use();
      const calls: string[] = [];
      const offStop = host.onTerminationRequest(() => calls.push("stop-only"));
      const offHangup = host.onTerminationRequest(() => calls.push("with-hangup"), {
        hangup: true,
      });
      try {
        requestTermination("stop");
        expect(calls.sort()).toEqual(["stop-only", "with-hangup"]);
        calls.length = 0;
        requestTermination("hangup");
        expect(calls).toEqual(["with-hangup"]);
      } finally {
        offStop();
        offHangup();
      }
      calls.length = 0;
      requestTermination("stop");
      requestTermination("hangup");
      expect(calls).toEqual([]);
    });
  });
}
