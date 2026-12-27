import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type HostPlatform,
  PRIVATE_FILE_MODE,
  type StoppableProcess,
} from "../../src/platform/index.js";
import { PROCESS_CONDITION_WAIT_MS } from "./budgets.js";
import { waitForCondition } from "./poll.js";

/** A process the harness started for one contract case. */
interface ContractProcess {
  pid: number;
  child: StoppableProcess;
}

/**
 * Final links of every kind this machine can make, all pointing at real objects in `directory`:
 * a symbolic link to a file and, on Windows, a junction to a directory. Windows refuses file
 * symbolic links to an account without Developer Mode or elevation; a junction needs neither.
 */
async function finalLinks(directory: string, file: string): Promise<string[]> {
  const links: string[] = [];
  const fileLink = join(directory, "file-link");
  try {
    await symlink(file, fileLink, "file");
    links.push(fileLink);
  } catch (error) {
    if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EPERM")
      throw error;
  }
  if (process.platform === "win32") {
    const folder = join(directory, "folder");
    const junction = join(directory, "junction");
    await mkdir(folder);
    await symlink(folder, junction, "junction");
    links.push(junction);
  }
  expect(links.length).toBeGreaterThan(0);
  return links;
}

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
  /** Runs a real program and resolves with its exit code. Only real adapters supply this. */
  run?(file: string, args: readonly string[]): Promise<number | null>;
  /** Starts a long-running process that leads its own process group. */
  start(): Promise<ContractProcess>;
  /**
   * Objects whose ownership the port must judge correctly: a file only this user can use, a file
   * this user owns that others can also read, one others can also write, and an object another
   * account owns.
   */
  ownership(): Promise<{
    privateFile: OwnershipSample;
    sharedFile: OwnershipSample;
    writableFile: OwnershipSample;
    foreign: OwnershipSample;
  }>;
  /**
   * The adapter that judges ownership of real files on this machine, when it is not `host`
   * itself: the fake simulates its user, but the files it creates are real.
   */
  realFileJudge?: HostPlatform;
  /**
   * Lets every account read the real file at `path`. Only real adapters supply this: the fake
   * judges whatever entry it is handed.
   */
  share?(path: string): Promise<void>;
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
 * The host platform contract. Every adapter and the in-memory fake must pass these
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
      // Only POSIX keeps permissions in the mode; Windows keeps them in access lists.
      expect(host.permissionModes).toBe(host.os !== "win32");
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

    it("offers Open with on macOS and Windows only, and Open everywhere", () => {
      const { host } = use();
      expect(typeof host.openPath).toBe("function");
      expect(host.openWith === null).toBe(host.os === "linux");
    });

    it("tells which items run as programs when opened", () => {
      const { host } = use();
      const file = { mode: 0o644, isDirectory: () => false };
      const folder = { mode: 0o755, isDirectory: () => true };
      const script = host.os === "win32" ? "C:\\w\\setup.cmd" : "/w/run.sh";
      const plain = host.os === "win32" ? "C:\\w\\notes.txt" : "/w/notes.txt";
      expect(host.runsAsProgram(script, file)).toBe(true);
      expect(host.runsAsProgram(plain, file)).toBe(false);
      expect(host.runsAsProgram(plain.replace("notes.txt", "src"), folder)).toBe(false);
      // POSIX judges the execute bits as well as the name; Windows ignores them.
      expect(host.runsAsProgram(plain, { ...file, mode: 0o755 })).toBe(host.os !== "win32");
    });

    it("runs a saved command line through its script shell as one argument", async () => {
      const { host, run } = use();
      const line = "npm run check && echo done";
      const command = host.shellCommand(line);
      expect(command[0]).toBe(host.scriptShell);
      expect(command.at(-1)).toBe(line);
      expect(command.filter((argument) => argument.includes("npm"))).toHaveLength(1);
      for (const blank of ["", "  "]) expect(() => host.shellCommand(blank)).toThrow();
      expect(() => host.shellCommand("a\0b")).toThrow();
      if (!run) return;
      const [shell, ...args] = host.shellCommand("exit 3");
      expect(await run(shell, args)).toBe(3);
    });

    it("prints the search path between its markers and names no relative tool", () => {
      const { host } = use();
      const probe = host.searchPathProbe("CODE60_MARK");
      expect(probe.indexOf("CODE60_MARK_BEGIN")).toBeGreaterThanOrEqual(0);
      expect(probe.indexOf("CODE60_MARK_END")).toBeGreaterThan(probe.indexOf("CODE60_MARK_BEGIN"));
    });

    it("names no publisher for a file that carries no code signature", async () => {
      const { host } = use();
      const missing = flavor(host).join(home(host), "no-such-program.exe");
      expect(await host.codePublisher(missing)).toBeNull();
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
      const { privateFile, sharedFile, writableFile, foreign } = await ownership();
      // Owned by this user, usable by nobody else, changeable by someone else.
      const judge = ({ path, entry }: OwnershipSample) => [
        host.ownedByCurrentUser(path, entry),
        host.ownerOnly(path, entry),
        host.othersCanWrite(path, entry),
      ];
      expect(judge(privateFile), privateFile.description).toEqual([true, true, false]);
      expect(judge(sharedFile), sharedFile.description).toEqual([true, false, false]);
      expect(judge(writableFile), writableFile.description).toEqual([true, false, true]);
      expect(host.ownedByCurrentUser(foreign.path, foreign.entry)).toBe(false);
      // Statistics read as big integers are judged the same way.
      const big = { uid: BigInt(privateFile.entry.uid), mode: BigInt(privateFile.entry.mode) };
      expect(judge({ path: privateFile.path, entry: big })).toEqual([true, true, false]);
    });

    it("judges an object as it is now, however often it was asked about before", async () => {
      const { host, ownership, share } = use();
      if (!share) return;
      const { path } = (await ownership()).privateFile;
      // Asked twice, so an adapter that keeps answers has one to give.
      for (let asked = 0; asked < 2; asked++)
        expect(host.ownerOnly(path, await lstat(path))).toBe(true);
      expect(host.ownerOnly(path, await lstat(path, { bigint: true }))).toBe(true);
      await share(path);
      expect(host.ownerOnly(path, await lstat(path))).toBe(false);
      expect(host.ownerOnly(path, await lstat(path, { bigint: true }))).toBe(false);
      expect(host.ownedByCurrentUser(path, await lstat(path))).toBe(true);
    });

    it("opens files without following a final link", async () => {
      const { host } = use();
      const directory = await temporary();
      const target = join(directory, "target.txt");
      await writeFile(target, "content");
      const read = await host.openNoFollow(target, constants.O_RDONLY);
      try {
        expect(await read.readFile("utf8")).toBe("content");
      } finally {
        await read.close();
      }
      // An exclusive create makes a new file once, and an append adds to it.
      const created = join(directory, "created.txt");
      const exclusive = constants.O_RDWR | constants.O_CREAT | constants.O_EXCL;
      const fresh = await host.openNoFollow(created, exclusive, { mode: PRIVATE_FILE_MODE });
      await fresh.write("new");
      await fresh.close();
      await expect(host.openNoFollow(created, exclusive)).rejects.toMatchObject({
        code: "EEXIST",
      });
      const appending = await host.openNoFollow(created, constants.O_WRONLY | constants.O_APPEND);
      await appending.write("er");
      await appending.close();
      expect(await readFile(created, "utf8")).toBe("newer");
      for (const link of await finalLinks(directory, target))
        await expect(host.openNoFollow(link, constants.O_RDONLY), link).rejects.toMatchObject({
          code: "ELOOP",
        });
    });

    it("refuses open flags that could change a file before the link check ends", async () => {
      const { host } = use();
      const directory = await temporary();
      const target = join(directory, "target.txt");
      await writeFile(target, "content");
      for (const flags of [
        constants.O_RDWR | constants.O_TRUNC,
        constants.O_RDWR | constants.O_CREAT,
        -1,
        1.5,
      ])
        await expect(host.openNoFollow(target, flags), String(flags)).rejects.toThrow(TypeError);
      expect(await readFile(target, "utf8")).toBe("content");
    });

    it("makes private directories whose files only this user can use", async () => {
      const { host, realFileJudge = host } = use();
      const directory = await temporary();
      const run = join(directory, "runs", "run-1");
      const isPrivate = async (path: string) => {
        const entry = await lstat(path);
        return [
          realFileJudge.ownedByCurrentUser(path, entry),
          realFileJudge.ownerOnly(path, entry),
        ];
      };
      await host.makePrivateDirectory(run);
      // Missing parents are made private too, and a directory that exists is left as it is.
      for (const path of [run, join(directory, "runs")])
        expect(await isPrivate(path), path).toEqual([true, true]);
      await host.makePrivateDirectory(run);
      // A file created inside with the private mode is private: on POSIX by that mode, on
      // Windows by the directory's inherited access list. It counts as this user's even on an
      // elevated Windows runner, whose token makes the administrators group the owner of new
      // objects: that is the identity this process creates as, as root is on POSIX.
      const record = join(run, "record.json");
      await writeFile(record, "{}", { mode: PRIVATE_FILE_MODE, flag: "wx" });
      expect(await isPrivate(record)).toEqual([true, true]);
      const synchronous = join(directory, "sync", "state");
      host.makePrivateDirectorySync(synchronous);
      expect(await isPrivate(synchronous)).toEqual([true, true]);
      // An exclusive create is a lock: it needs the parent and refuses an existing directory.
      const lock = join(run, ".writer");
      await host.makePrivateDirectory(lock, { exclusive: true });
      expect(await isPrivate(lock)).toEqual([true, true]);
      await expect(host.makePrivateDirectory(lock, { exclusive: true })).rejects.toMatchObject({
        code: "EEXIST",
      });
      await expect(
        host.makePrivateDirectory(join(directory, "missing", "lock"), { exclusive: true }),
      ).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("replaces a file in one step and reports a missing source", async () => {
      const { host } = use();
      const directory = await temporary();
      const target = join(directory, "record.json");
      const staged = join(directory, "record.json.next");
      await writeFile(target, "old");
      await writeFile(staged, "new");
      await host.replaceFile(staged, target);
      expect(await readFile(target, "utf8")).toBe("new");
      await expect(lstat(staged)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(host.replaceFile(staged, target)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(target, "utf8")).toBe("new");
      // A caller's own rename, injected for its tests, is the one used.
      const renames: string[] = [];
      const restaged = join(directory, "record.json.again");
      await writeFile(restaged, "newer");
      await host.replaceFile(restaged, target, {
        rename: async (from, to) => {
          renames.push(`${from} -> ${to}`);
          await rename(from, to);
        },
      });
      expect(renames).toEqual([`${restaged} -> ${target}`]);
      expect(await readFile(target, "utf8")).toBe("newer");
    });

    it("makes a directory's entries durable after a rename", async () => {
      const { host } = use();
      const directory = await temporary();
      await writeFile(join(directory, "record.json"), "{}");
      await expect(host.syncDirectory(directory)).resolves.toBeUndefined();
      // A missing directory is reported, never silently treated as flushed, where the machine can
      // open directories at all; Windows cannot, and journals the rename instead.
      const missing = host.syncDirectory(join(directory, "missing"));
      if (process.platform === "win32") await expect(missing).resolves.toBeUndefined();
      else await expect(missing).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("makes a file's contents durable, and reports a file that is gone", async () => {
      const { host } = use();
      const directory = await temporary();
      const file = join(directory, "events.jsonl");
      await writeFile(file, "{}\n");
      // On every system, Windows included: there a handle that can only read cannot be flushed.
      await expect(host.syncFile(file)).resolves.toBeUndefined();
      // Flushing never changes the file.
      expect(await readFile(file, "utf8")).toBe("{}\n");
      // A missing file is reported, never silently treated as flushed.
      await expect(host.syncFile(join(directory, "missing"))).rejects.toMatchObject({
        code: "ENOENT",
      });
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

    it("lists a group's processes with when they started and where they work, and nothing once it ends", async () => {
      const { host, start, run } = use();
      const before = Date.now();
      const { pid } = await start();
      const members = await host.processGroupMembers(pid);
      if (host.os === "win32") {
        // No process groups: the helper's Job Object ends the tree, so nothing is listed.
        expect(members).toEqual([]);
        return;
      }
      const leader = members.find((member) => member.pid === pid);
      expect(leader).toBeDefined();
      // A real adapter must say both; the fake may leave them out.
      if (run) {
        expect(leader?.startedAt).toBeDefined();
        expect(leader?.workingDirectory).toBeDefined();
      }
      if (leader?.startedAt !== undefined) {
        // `ps` counts whole seconds, so the start is known to within one.
        expect(leader.startedAt).toBeGreaterThanOrEqual(before - 2_000);
        expect(leader.startedAt).toBeLessThanOrEqual(Date.now() + 1_000);
      }
      if (leader?.workingDirectory !== undefined)
        expect(host.pathKey(leader.workingDirectory)).toBe(
          host.pathKey(await realpath(process.cwd())),
        );
      host.stopProcessGroup(pid, false);
      await gone(host, pid);
      expect(await host.processGroupMembers(pid)).toEqual([]);
      for (const id of [0, -1, 1, 1.5]) expect(await host.processGroupMembers(id)).toEqual([]);
    });

    it("stamps when a running process was created, so a reused identifier never matches", async () => {
      const { host, start } = use();
      const { pid, child } = await start();
      const created = await host.processCreated(pid);
      if (created === undefined) {
        // A host without creation stamps says so for every process, never guesses.
        expect(await host.processCreated(process.pid)).toBeUndefined();
        return;
      }
      expect(typeof created).toBe("string");
      expect(await host.processCreated(pid)).toBe(created);
      expect(await host.processCreated(process.pid)).not.toBe(created);
      host.forceStop(child);
      await gone(host, pid);
      expect(await host.processCreated(pid)).toBeNull();
      for (const id of [0, -1, 1.5]) expect(await host.processCreated(id), String(id)).toBeNull();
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
