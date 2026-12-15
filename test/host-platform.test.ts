import { type ChildProcess, execFile, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { type BigIntStats, constants } from "node:fs";
import * as fs from "node:fs/promises";
import { chmod, lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isHostOs } from "../src/platform/host.js";
import { type Win32System, win32Host } from "../src/platform/host-win32.js";
import {
  type AdapterOs,
  createFakeHost,
  createPrivateDirectory,
  hostAdapterFor,
  hostPlatform,
  hostPlatformFor,
  lockPrivateState,
  nativeCredentialStore,
  PRIVATE_FILE_MODE,
  privateDirectory,
  readPrivateJson,
  resolveCommand,
  SHARED_FILE_MODE,
  spawnOwnedProcess,
  writePrivateFile,
  writePrivateJson,
} from "../src/platform/index.js";
import { win32OpenNoFollow } from "../src/platform/open-no-follow.js";
import { spawnOwnedPty } from "../src/platform/pty.js";
import { PROCESS_CONDITION_WAIT_MS } from "./support/budgets.js";
import { describeHostContract, type OwnershipSample } from "./support/host-contract.js";
import { waitForCondition } from "./support/poll.js";
import { currentWindowsUser, secureWindowsFile, windowsTool } from "./support/private-fixtures.js";

const onWindows = process.platform === "win32";

const sample = async (path: string): Promise<OwnershipSample> => ({
  path,
  entry: await lstat(path),
  ...(onWindows
    ? {
        description: execFileSync(windowsTool("icacls"), [path], {
          encoding: "utf8",
          windowsHide: true,
        }),
      }
    : {}),
});

// The real adapter for the operating system this suite runs on. The L1 CI layer runs this file on
// every supported operating system, so each real adapter is held to the contract on its own host.
describeHostContract(`real ${process.platform} adapter`, () => {
  const children: ChildProcess[] = [];
  const directories: string[] = [];
  const stopSignals = ["SIGINT", "SIGTERM"] as const;
  return {
    host: hostAdapterFor(process.platform),
    run: (file, args) =>
      new Promise((resolve) => {
        execFile(
          file,
          [...args],
          { timeout: PROCESS_CONDITION_WAIT_MS, windowsHide: true },
          (error) => resolve(error ? (typeof error.code === "number" ? error.code : null) : 0),
        );
      }),
    async start() {
      const child = spawn(process.execPath, ["-e", "setInterval(Boolean, 1e3)"], {
        detached: true,
        stdio: "ignore",
      });
      children.push(child);
      await once(child, "spawn");
      return { pid: child.pid as number, child };
    },
    async ownership() {
      const directory = await mkdtemp(join(tmpdir(), "code60-host-owner-"));
      directories.push(directory);
      const privateFile = join(directory, "private");
      const sharedFile = join(directory, "shared");
      const writableFile = join(directory, "writable");
      await writeFile(privateFile, "");
      await writeFile(sharedFile, "");
      await writeFile(writableFile, "");
      if (onWindows) {
        // Owner named explicitly; a protected list (P) inherits nothing. SY is the system account,
        // WD is everyone; FA grants full access, FR read access and FW write access.
        const user = currentWindowsUser();
        secureWindowsFile(privateFile, `O:${user}D:P(A;;FA;;;SY)(A;;FA;;;${user})`);
        secureWindowsFile(sharedFile, `O:${user}D:P(A;;FA;;;${user})(A;;FR;;;WD)`);
        secureWindowsFile(writableFile, `O:${user}D:P(A;;FA;;;${user})(A;;FRFW;;;WD)`);
      } else {
        await chmod(privateFile, PRIVATE_FILE_MODE);
        await chmod(sharedFile, SHARED_FILE_MODE);
        await chmod(writableFile, 0o666);
      }
      return {
        privateFile: await sample(privateFile),
        sharedFile: await sample(sharedFile),
        writableFile: await sample(writableFile),
        // The system directory on Windows and the filesystem root elsewhere belong to the system.
        foreign: await sample(onWindows ? (process.env.SystemRoot ?? "C:\\Windows") : "/"),
      };
    },
    async share(path) {
      // Adds read access for everyone (S-1-1-0) to the list, or the read bits to the mode.
      if (onWindows)
        execFileSync(windowsTool("icacls"), [path, "/grant", "*S-1-1-0:R"], {
          stdio: "ignore",
          windowsHide: true,
        });
      else await chmod(path, SHARED_FILE_MODE);
    },
    requestTermination(kind) {
      // Emitting on the process object runs the registered listeners without a real signal.
      for (const signal of kind === "hangup" ? (["SIGHUP"] as const) : stopSignals.slice(0, 1))
        process.emit(signal);
    },
    async cleanup() {
      for (const child of children.splice(0)) {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
          await once(child, "exit");
        }
      }
      for (const directory of directories.splice(0))
        await rm(directory, { recursive: true, force: true });
    },
  };
});

for (const os of ["darwin", "linux", "win32"] as const satisfies readonly AdapterOs[]) {
  describeHostContract(`in-memory fake of ${os}`, () => {
    const host = createFakeHost({ os, arch: "arm64", user: 501 });
    let next = 4000;
    return {
      host,
      async start() {
        const pid = next++;
        host.processes.add(pid);
        host.groups.add(pid);
        return { pid, child: { pid, kill: () => true } };
      },
      // The fake judges entries POSIX-style for every operating system it simulates.
      ownership: async () => ({
        privateFile: { path: "/fake/private", entry: { uid: 501, mode: 0o100600 } },
        sharedFile: { path: "/fake/shared", entry: { uid: 501, mode: 0o100644 } },
        writableFile: { path: "/fake/writable", entry: { uid: 501, mode: 0o100666 } },
        foreign: { path: "/", entry: { uid: 0, mode: 0o40755 } },
      }),
      // The files the fake makes are real, so the machine's own adapter judges them.
      realFileJudge: hostAdapterFor(process.platform),
      requestTermination: (kind) => host.requestTermination(kind),
      cleanup: async () => {
        expect(host.terminationListeners()).toBe(0);
      },
    };
  });
}

describe("host adapters", () => {
  it("resolves an adapter only for a supported operating system", () => {
    expect(isHostOs("darwin") && isHostOs("linux") && isHostOs("win32")).toBe(true);
    expect(isHostOs("freebsd")).toBe(false);
    expect(hostPlatformFor("win32", "x64").target).toBe("win32-x64");
    expect(() => hostPlatformFor("freebsd")).toThrow("macOS, Linux and Windows only");
    // Every machine that runs this suite is a supported host.
    expect(hostPlatform()).toBe(hostPlatform());
    expect(hostPlatform().os).toBe(process.platform);
    expect(hostAdapterFor("win32", "x64").target).toBe("win32-x64");
    expect(() => hostAdapterFor("sunos")).toThrow("macOS, Linux and Windows only");
    expect(hostPlatformFor("linux", "arm64").target).toBe("linux-arm64");
  });

  it("keeps the macOS and Linux differences in their adapters", () => {
    const mac = hostPlatformFor("darwin", "arm64");
    const linux = hostPlatformFor("linux", "x64");
    expect(mac.pathKey("/Work/Repo")).toBe(mac.pathKey("/work/repo"));
    expect(linux.pathKey("/Work/Repo")).not.toBe(linux.pathKey("/work/repo"));
    expect(mac.terminalShellArgs("zsh")).toEqual(["-l"]);
    expect(mac.terminalShellArgs("fish")).toEqual([]);
    expect(linux.terminalShellArgs("bash")).toEqual([]);
    expect(mac.toolDirectories("/Users/someone")).toContain("/opt/homebrew/bin");
    expect(linux.toolDirectories("/home/someone")).not.toContain("/opt/homebrew/bin");
    expect(mac.openCommand("http://127.0.0.1:1").file).toBe("/usr/bin/open");
    expect(linux.openCommand("http://127.0.0.1:1").file).toBe("xdg-open");
    expect([mac.guardsUserFolders, linux.guardsUserFolders]).toEqual([true, false]);
    expect(mac.describe("25.2.0")).toBe("macOS (Darwin 25.2.0)");
    expect(linux.describe("6.8")).toBe("Linux 6.8");
  });

  it("removes exactly the termination listeners it added", () => {
    const before = process.listenerCount("SIGTERM");
    const off = hostAdapterFor(process.platform).onTerminationRequest(() => {}, { hangup: true });
    expect(process.listenerCount("SIGTERM")).toBe(before + 1);
    off();
    expect(process.listenerCount("SIGTERM")).toBe(before);
  });
});

describe("the Windows adapter", () => {
  const host = win32Host("x64", { SystemRoot: "D:\\WinNT" });

  it("takes system programs from the system root and ignores an unsafe one", () => {
    expect(host.defaultShell).toBe("D:\\WinNT\\System32\\cmd.exe");
    expect(host.terminalShells[0]).toBe(
      "D:\\WinNT\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    for (const SystemRoot of ["relative\\path", 'C:\\Win"dows', "C:\\Windows\nX", ""])
      expect(win32Host("x64", { SystemRoot }).defaultShell, SystemRoot).toBe(
        "C:\\Windows\\System32\\cmd.exe",
      );
    expect(win32Host("arm64", {}).target).toBe("win32-arm64");
  });

  it("hands cmd.exe a saved command line it can read intact, and refuses the rest", () => {
    expect(host.shellCommand("npm test & echo %PATH%")).toEqual([
      "D:\\WinNT\\System32\\cmd.exe",
      "/d",
      "/s",
      "/c",
      "npm test & echo %PATH%",
    ]);
    for (const line of ['npm test -- "a b"', "npm test\r\nformat c:", "dir C:\\work\\"])
      expect(() => host.shellCommand(line), line).toThrow("On Windows a command line");
  });

  it("compares paths without regard to case or separator", () => {
    expect(host.pathKey("C:/Work/Repo")).toBe(host.pathKey("c:\\work\\repo"));
    expect(host.pathKey("C:\\Work\\Other")).not.toBe(host.pathKey("C:\\Work\\Repo"));
  });

  it("opens a URL through a fixed system program, with the URL as its own argument", () => {
    const url = "http://127.0.0.1:6060/?a=1&b=2|calc";
    expect(host.openCommand(url)).toEqual({
      file: "D:\\WinNT\\System32\\rundll32.exe",
      args: ["url.dll,FileProtocolHandler", url],
    });
  });

  it("names no login-item file, because Windows registers login items through an API", () => {
    expect(host.autostartEntry({}, ["C:\\Code60\\Code60.exe"])).toBeNull();
  });

  // The Windows open is plain Node, so these run on every machine with real files.
  it("refuses an entry that is a link before opening it", async () => {
    const opened: string[] = [];
    const io = {
      open: async (path: string, flags: number) => {
        opened.push(path);
        return fs.open(path, flags);
      },
      lstat: async () => ({ isSymbolicLink: () => true }) as unknown as BigIntStats,
    };
    await expect(
      win32OpenNoFollow("C:\\anything", constants.O_RDONLY, { io }),
    ).rejects.toMatchObject({ code: "ELOOP" });
    expect(opened).toEqual([]);
  });

  it("refuses a handle whose entry was replaced after it opened", async () => {
    const directory = await mkdtemp(join(tmpdir(), "code60-open-swap-"));
    try {
      const target = join(directory, "file.txt");
      await writeFile(target, "original");
      const io = {
        ...fs,
        open: async (path: string, flags: number) => {
          const handle = await fs.open(path, flags);
          // Another process moves the file away and puts a different one in its place.
          await fs.rename(target, join(directory, "moved.txt"));
          await fs.writeFile(target, "replacement");
          return handle;
        },
      };
      await expect(win32OpenNoFollow(target, constants.O_RDONLY, { io })).rejects.toMatchObject({
        code: "ELOOP",
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("never treats a system process or itself as an agent's process tree", () => {
    for (const pid of [0, 4, -1, 1.5, Number.NaN, process.pid]) {
      expect(host.processGroupExists(pid), String(pid)).toBe(false);
      expect(() => host.stopProcessGroup(pid, true), String(pid)).toThrow("refusing to signal");
    }
  });

  /** A stand-in for the adapter's system calls that records them and simulates live processes. */
  function recorded(
    options: {
      live?: number[];
      denied?: number[];
      elevated?: boolean;
      inspect?: (path: string) => string;
      /** What `lstat` reports for a path after the helper looked at it; nothing unless given. */
      entries?: Record<string, { dev: number; ino: number; ctimeMs: number }>;
      directories?: string[];
      identity?: (pid: number) => string;
    } = {},
  ) {
    const live = new Set(options.live ?? []);
    const runs: Array<[string, readonly string[]]> = [];
    const queries: Array<[string, readonly string[]]> = [];
    const budgets: Array<number | undefined> = [];
    const inspected: string[] = [];
    const directories = new Set(options.directories ?? []);
    const made: string[] = [];
    const identified: number[] = [];
    const treeStops: number[] = [];
    const listeners = new Map<string, Set<() => void>>();
    let answer: string | undefined;
    const adapter = win32Host("x64", { SystemRoot: "C:\\Windows" }, {
      inspect(path) {
        inspected.push(path);
        if (!options.inspect) throw new Error("unexpected helper call");
        return options.inspect(path);
      },
      entry: (path) => options.entries?.[path],
      async makePrivateDirectory(path, exclusive) {
        made.push(`${exclusive ? "exclusive" : "recursive"} ${path}`);
        directories.add(path);
      },
      makePrivateDirectorySync(path) {
        made.push(`sync ${path}`);
        directories.add(path);
      },
      isDirectory: async (path) => directories.has(path),
      isDirectorySync: (path) => directories.has(path),
      stopTree(pid) {
        treeStops.push(pid);
        live.delete(pid);
      },
      async identity(pid) {
        identified.push(pid);
        if (!options.identity) throw new Error("unexpected helper call");
        return options.identity(pid);
      },
      run(file, args) {
        runs.push([file, args]);
        return file.endsWith("net.exe") ? (options.elevated ? 0 : 2) : 0;
      },
      async query(file, args, timeoutMs) {
        queries.push([file, args]);
        budgets.push(timeoutMs);
        return answer;
      },
      kill(pid) {
        if (options.denied?.includes(pid)) throw Object.assign(new Error(), { code: "EPERM" });
        if (!live.has(pid)) throw Object.assign(new Error(), { code: "ESRCH" });
      },
      on(signal, listener) {
        if (!listeners.has(signal)) listeners.set(signal, new Set());
        listeners.get(signal)?.add(listener);
      },
      off(signal, listener) {
        listeners.get(signal)?.delete(listener);
      },
    } satisfies Win32System);
    return {
      adapter,
      live,
      runs,
      queries,
      budgets,
      inspected,
      made,
      identified,
      treeStops,
      registered: () =>
        [...listeners]
          .filter(([, set]) => set.size > 0)
          .map(([signal]) => signal)
          .sort(),
      answerWith: (value: string | undefined) => {
        answer = value;
      },
    };
  }
  // What lstat reports on Windows says nothing about ownership; the adapter must not read it.
  const anyEntry = { uid: 0, mode: 0o100666 };

  it("asks the host helper about the object itself and answers from its access list", () => {
    const answers: Record<string, string> = {
      "C:\\Users\\a\\private": '{"owner":"current","ownerOnly":true,"othersCanWrite":false}\n',
      "C:\\Users\\a\\shared": '{"owner":"current","ownerOnly":false,"othersCanWrite":false}\n',
      "C:\\Users\\a\\open": '{"owner":"current","ownerOnly":false,"othersCanWrite":true}\n',
      "C:\\Windows": '{"owner":"other","ownerOnly":false,"othersCanWrite":false}\n',
    };
    const { adapter, inspected } = recorded({ inspect: (path) => answers[path] ?? "" });
    expect(adapter.ownedByCurrentUser("C:\\Users\\a\\private", anyEntry)).toBe(true);
    expect(adapter.ownerOnly("C:\\Users\\a\\private", anyEntry)).toBe(true);
    expect(adapter.ownerOnly("C:\\Users\\a\\shared", anyEntry)).toBe(false);
    // The mode in the entry says others may write; only the access list is believed.
    expect(adapter.othersCanWrite("C:\\Users\\a\\shared", anyEntry)).toBe(false);
    expect(adapter.othersCanWrite("C:\\Users\\a\\open", anyEntry)).toBe(true);
    expect(adapter.ownedByCurrentUser("C:\\Windows", anyEntry)).toBe(false);
    // An entry that does not say which object it describes is asked about every time.
    expect(inspected).toEqual([
      "C:\\Users\\a\\private",
      "C:\\Users\\a\\private",
      "C:\\Users\\a\\shared",
      "C:\\Users\\a\\shared",
      "C:\\Users\\a\\open",
      "C:\\Windows",
    ]);
  });

  it("keeps an answer only for the same object, unchanged, and never one it cannot tie to it", () => {
    const file = "C:\\Users\\a\\state.json";
    const safe = '{"owner":"current","ownerOnly":true,"othersCanWrite":false}';
    const open = '{"owner":"current","ownerOnly":false,"othersCanWrite":true}';
    const first = { uid: 0, mode: 0o100666, dev: 7, ino: 40, ctimeMs: 1000.25 };
    const entries: Record<string, { dev: number; ino: number; ctimeMs: number }> = {
      [file]: first,
    };
    let answer = safe;
    const { adapter, inspected } = recorded({ inspect: () => answer, entries });
    // One inspection answers all three questions about an object.
    expect(adapter.ownerOnly(file, first)).toBe(true);
    expect(adapter.ownedByCurrentUser(file, first)).toBe(true);
    expect(adapter.othersCanWrite(file, first)).toBe(false);
    expect(inspected).toHaveLength(1);
    // A change of owner or access list moves the change time: the object is asked about again.
    answer = open;
    const changed = { ...first, ctimeMs: 1000.5 };
    entries[file] = changed;
    expect(adapter.ownerOnly(file, changed)).toBe(false);
    expect(adapter.othersCanWrite(file, changed)).toBe(true);
    expect(inspected).toHaveLength(2);
    // So is a different object at the same path, and the same object on another volume.
    for (const replaced of [
      { ...changed, ino: 41 },
      { ...changed, dev: 8 },
    ]) {
      entries[file] = replaced;
      expect(adapter.ownerOnly(file, replaced)).toBe(false);
    }
    expect(inspected).toHaveLength(4);
    // An earlier entry is never answered from what a later one learned.
    answer = safe;
    entries[file] = first;
    expect(adapter.ownerOnly(file, first)).toBe(true);
    expect(inspected).toHaveLength(5);

    // The object changed while the helper looked: the answer is used once and not kept.
    const moving = recorded({ inspect: () => safe, entries: { [file]: changed } });
    expect(moving.adapter.ownerOnly(file, first)).toBe(true);
    expect(moving.adapter.ownerOnly(file, first)).toBe(true);
    expect(moving.inspected).toHaveLength(2);
    // The same when the object is gone afterwards.
    const gone = recorded({ inspect: () => safe });
    expect(gone.adapter.ownerOnly(file, first)).toBe(true);
    expect(gone.adapter.ownerOnly(file, first)).toBe(true);
    expect(gone.inspected).toHaveLength(2);

    // A failure is never kept: the next question reaches the helper again.
    let fail = true;
    const failing = recorded({
      inspect: () => {
        if (fail) throw Object.assign(new Error("Cannot open object (Windows error 5)"), {});
        return safe;
      },
      entries,
    });
    expect(() => failing.adapter.ownerOnly(file, first)).toThrow("Windows error 5");
    fail = false;
    expect(failing.adapter.ownerOnly(file, first)).toBe(true);
    expect(failing.inspected).toHaveLength(2);

    // Entries read as big integers are told apart the same way.
    const big = { uid: 0n, mode: 0o100666n, dev: 7n, ino: 2n ** 60n, ctimeNs: 5n };
    const bigEntries = { [file]: big } as unknown as typeof entries;
    const wide = recorded({ inspect: () => safe, entries: bigEntries });
    expect(wide.adapter.ownerOnly(file, big)).toBe(true);
    expect(wide.adapter.ownedByCurrentUser(file, big)).toBe(true);
    expect(wide.adapter.ownerOnly(file, { ...big, ctimeNs: 6n })).toBe(true);
    expect(wide.inspected).toHaveLength(2);
  });

  it("keeps a bounded number of answers, dropping the oldest", () => {
    const safe = '{"owner":"current","ownerOnly":true,"othersCanWrite":false}';
    const entry = { uid: 0, mode: 0o100666, dev: 1, ino: 1, ctimeMs: 1 };
    const path = (index: number) => `C:\\logs\\${index}.jsonl`;
    const entries = Object.fromEntries(
      Array.from({ length: 2049 }, (_, index) => [path(index), entry]),
    );
    const { adapter, inspected } = recorded({ inspect: () => safe, entries });
    for (let index = 0; index < 2049; index++) adapter.ownerOnly(path(index), entry);
    expect(inspected).toHaveLength(2049);
    // The newest answers are still held; the very first made way for the last.
    adapter.ownerOnly(path(2048), entry);
    adapter.ownerOnly(path(1), entry);
    expect(inspected).toHaveLength(2049);
    adapter.ownerOnly(path(0), entry);
    expect(inspected).toHaveLength(2050);
  });

  it("stamps processes from the helper and refuses anything but its exact answers", async () => {
    const answers: Record<number, string> = {
      800: '{"created":"134406573974185208"}\n',
      801: "null\n",
    };
    const { adapter, identified } = recorded({ identity: (pid) => answers[pid] ?? "" });
    expect(await adapter.processCreated(800)).toBe("134406573974185208");
    expect(await adapter.processCreated(801)).toBeNull();
    // An identifier that cannot name a process never reaches the helper.
    for (const pid of [0, -1, 1.5, Number.NaN, 2 ** 33])
      expect(await adapter.processCreated(pid), String(pid)).toBeNull();
    expect(identified).toEqual([800, 801]);
    for (const answer of [
      "",
      "{}",
      '{"created":134406573974185208}',
      '{"created":"0"}',
      '{"created":"12x"}',
      '{"created":"1","extra":1}',
      '"134406573974185208"',
    ]) {
      const { adapter: strict } = recorded({ identity: () => answer });
      await expect(strict.processCreated(800), answer).rejects.toThrow("unreadable answer");
    }
  });

  it("replaces through a caller's rename and leaves directory flushing to NTFS", async () => {
    const { adapter } = recorded();
    const renames: string[] = [];
    await adapter.replaceFile("C:\\a\\next", "C:\\a\\record", {
      rename: async (from, to) => {
        renames.push(`${from} -> ${to}`);
      },
    });
    expect(renames).toEqual(["C:\\a\\next -> C:\\a\\record"]);
    // No handle is opened at all: Node cannot open a directory on Windows.
    let opened = false;
    await adapter.syncDirectory("C:\\a", {
      open: async () => {
        opened = true;
        throw new Error("unexpected open");
      },
    });
    expect(opened).toBe(false);
  });

  it("asks the helper for a private directory only when one must be made", async () => {
    const { adapter, made } = recorded({ directories: ["C:\\state\\code60"] });
    await adapter.makePrivateDirectory("C:\\state\\code60");
    adapter.makePrivateDirectorySync("C:\\state\\code60");
    expect(made).toEqual([]);
    await adapter.makePrivateDirectory("C:\\state\\code60\\gateway");
    adapter.makePrivateDirectorySync("C:\\state\\code60\\relay");
    // A lock directory is always made, so the helper can refuse one that exists.
    await adapter.makePrivateDirectory("C:\\state\\code60", { exclusive: true });
    expect(made).toEqual([
      "recursive C:\\state\\code60\\gateway",
      "sync C:\\state\\code60\\relay",
      "exclusive C:\\state\\code60",
    ]);
    for (const path of ["relative\\dir", "", "C:\\x\0y"]) {
      await expect(adapter.makePrivateDirectory(path), JSON.stringify(path)).rejects.toThrow(
        "absolute path",
      );
      expect(() => adapter.makePrivateDirectorySync(path)).toThrow("absolute path");
    }
    expect(made).toHaveLength(3);
  });

  it("refuses to judge ownership from a relative path or an unreadable answer", () => {
    const { adapter, inspected } = recorded({ inspect: () => "" });
    for (const path of ["relative\\file", "", "C:\\x\0y"])
      expect(() => adapter.ownerOnly(path, anyEntry), JSON.stringify(path)).toThrow(
        "absolute path",
      );
    expect(inspected).toEqual([]);
    for (const answer of [
      "",
      "null",
      '{"owner":"current"}',
      '{"owner":"current","ownerOnly":true}',
      '{"owner":"someone","ownerOnly":true,"othersCanWrite":false}',
      '{"owner":"current","ownerOnly":"yes","othersCanWrite":false}',
      '{"owner":"current","ownerOnly":true,"othersCanWrite":0}',
      '{"owner":"current","ownerOnly":true,"othersCanWrite":false,"extra":1}',
    ]) {
      const { adapter: strict } = recorded({ inspect: () => answer });
      expect(() => strict.ownedByCurrentUser("C:\\file", anyEntry), answer).toThrow(
        "unreadable answer",
      );
    }
    // A helper failure, such as a missing object, reaches the caller instead of a guess.
    const missing = recorded({
      inspect: () => {
        throw Object.assign(new Error("Cannot open object (Windows error 2)"), { code: "ENOENT" });
      },
    });
    expect(() => missing.adapter.ownerOnly("C:\\gone", anyEntry)).toThrow("Windows error 2");
  });

  it("tells a live process from a missing one, and treats access denied as live", () => {
    const { adapter } = recorded({ live: [500], denied: [600] });
    expect(adapter.processExists(500)).toBe(true);
    expect(adapter.processExists(600)).toBe(true);
    expect(adapter.processExists(700)).toBe(false);
    expect(adapter.processGroupExists(500)).toBe(true);
    expect(adapter.processGroupExists(700)).toBe(false);
  });

  it("stops a whole process tree through the host helper, polite or not", () => {
    const { adapter, live, runs, treeStops } = recorded({ live: [500, 501] });
    adapter.stopProcessGroup(500, false);
    expect(adapter.processGroupExists(500)).toBe(false);
    adapter.stopProcessGroup(501, true);
    expect(treeStops).toEqual([500, 501]);
    // No system program is run for it: the helper walks the tree itself.
    expect(runs).toEqual([]);
    expect(live.size).toBe(0);
    // Stopping a tree that is already gone is not an error.
    expect(() => adapter.stopProcessGroup(500, true)).not.toThrow();
  });

  it("stops a child and its tree, and a child that has no usable identifier directly", () => {
    const { adapter, treeStops } = recorded({ live: [800] });
    const kills: string[] = [];
    const child = (pid: number | undefined) => ({
      pid,
      kill: () => {
        kills.push(String(pid));
        return true;
      },
    });
    adapter.forceStop(child(800));
    adapter.forceStopTree(child(800));
    adapter.forceStopTree(child(undefined));
    adapter.forceStopTree(child(4));
    expect(kills).toEqual(["800", "800", "undefined", "4"]);
    // Only a real agent root is handed to the tree stop: never a missing or system identifier.
    expect(treeStops).toEqual([800]);
  });

  it("names a file's publisher only when the system reports a valid signature", async () => {
    const { adapter, queries, budgets, answerWith } = recorded();
    answerWith("  Example Publisher LLC \r\n");
    expect(await adapter.codePublisher("C:\\Apps\\it's here\\Setup.exe")).toBe(
      "Example Publisher LLC",
    );
    expect(queries.at(-1)?.[1].at(-1)).toBe(
      "$s = Get-AuthenticodeSignature -LiteralPath 'C:\\Apps\\it''s here\\Setup.exe'; if ($s.Status -eq 'Valid') { $s.SignerCertificate.GetNameInfo('SimpleName', $false) }",
    );
    // Hashing a large program takes far longer than the usual budget for a system query.
    expect(budgets.at(-1)).toBe(120_000);
    // Unsigned, untrusted or altered files print nothing; a failed query has no output at all.
    for (const answer of ["", "   \r\n", undefined, "two\r\nlines", "x".repeat(300)]) {
      answerWith(answer);
      expect(await adapter.codePublisher("C:\\Apps\\Setup.exe")).toBeNull();
    }
    // A path that is not a local absolute path never reaches the system.
    const asked = queries.length;
    for (const path of ["Setup.exe", "..\\Setup.exe", "C:\\Apps\\Set\0up.exe"])
      expect(() => adapter.codePublisher(path)).toThrow("absolute path");
    expect(queries).toHaveLength(asked);
    expect(await createFakeHost().codePublisher("/opt/app")).toBeNull();
    expect(
      await createFakeHost({ publishers: { "/opt/app": "Example" } }).codePublisher("/opt/app"),
    ).toBe("Example");
  });

  it("asks the system for a command line with the identifier as a number only", async () => {
    const { adapter, queries, answerWith } = recorded();
    answerWith("  node.exe agent.js  \r\n");
    expect(await adapter.commandLine(1234)).toBe("node.exe agent.js");
    expect(queries).toEqual([
      [
        "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          '(Get-CimInstance Win32_Process -Filter "ProcessId=1234").CommandLine',
        ],
      ],
    ]);
    answerWith("   ");
    expect(await adapter.commandLine(1234)).toBeUndefined();
    answerWith(undefined);
    expect(await adapter.commandLine(1234)).toBeUndefined();
    // An identifier that is not a positive integer never reaches the system.
    for (const pid of [0, -5, 1.5, Number.NaN])
      expect(await adapter.commandLine(pid)).toBeUndefined();
    expect(queries).toHaveLength(3);
  });

  it("detects an elevated process once and remembers the answer", () => {
    const elevated = recorded({ elevated: true });
    expect(elevated.adapter.isSuperuser()).toBe(true);
    expect(elevated.adapter.isSuperuser()).toBe(true);
    expect(elevated.runs).toEqual([["C:\\Windows\\System32\\net.exe", ["session"]]]);
    expect(recorded().adapter.isSuperuser()).toBe(false);
  });

  it("listens for every stop request Windows can deliver, and removes exactly those", () => {
    const { adapter, registered } = recorded();
    const off = adapter.onTerminationRequest(() => {});
    expect(registered()).toEqual(["SIGBREAK", "SIGINT", "SIGTERM"]);
    const offHangup = adapter.onTerminationRequest(() => {}, { hangup: true });
    expect(registered()).toEqual(["SIGBREAK", "SIGHUP", "SIGINT", "SIGTERM"]);
    offHangup();
    expect(registered()).toEqual(["SIGBREAK", "SIGINT", "SIGTERM"]);
    off();
    expect(registered()).toEqual([]);
  });

  it("starts PowerShell without its banner and other shells without extra arguments", () => {
    expect(host.terminalShellArgs("powershell.exe")).toEqual(["-NoLogo"]);
    expect(host.terminalShellArgs("pwsh")).toEqual(["-NoLogo"]);
    expect(host.terminalShellArgs("cmd.exe")).toEqual([]);
  });
});

describe("the in-memory fake", () => {
  it("records stops and honors a group that ignores a polite request", () => {
    const host = createFakeHost({ groups: [70], processes: [70], stubbornGroups: [70] });
    host.stopProcessGroup(70, false);
    expect(host.processGroupExists(70)).toBe(true);
    host.stopProcessGroup(70, true);
    expect(host.processGroupExists(70)).toBe(false);
    expect(host.stops).toEqual([
      { target: "group", id: 70, force: false },
      { target: "group", id: 70, force: true },
    ]);
  });

  it("simulates the superuser and reports configured command lines", async () => {
    const host = createFakeHost({ user: 0, processes: [9], commandLines: { 9: "node agent" } });
    expect(host.isSuperuser()).toBe(true);
    expect(await host.commandLine(9)).toBe("node agent");
    expect(await host.commandLine(10)).toBeUndefined();
    expect(createFakeHost().isSuperuser()).toBe(false);
  });
});

// Owned processes on the machine running this suite: POSIX process groups, Windows Job Objects.
describe("owned processes on this machine", () => {
  const collect = (stream: NodeJS.ReadableStream) => {
    let text = "";
    stream.on("data", (chunk) => {
      text += String(chunk);
    });
    return () => text;
  };

  it("passes every argument through literally and reports the exit code", async () => {
    const literal = ["a b", 'q"uote', "tail\\", "$(id)", "%PATH%", "x & y", ""];
    const owned = await spawnOwnedProcess(
      [
        process.execPath,
        "-e",
        "process.stdout.write(JSON.stringify(process.argv.slice(1))); process.exitCode = 3",
        ...literal,
      ],
      process.cwd(),
    );
    const output = collect(owned.stdout);
    owned.stdin.end();
    expect(await owned.exited).toMatchObject({ code: 3 });
    expect(JSON.parse(output())).toEqual(literal);
  });

  it("stops a program and everything it started (SEC-4.3.5, SEC-4.2.15)", async () => {
    const host = hostAdapterFor(process.platform);
    const owned = await spawnOwnedProcess(
      [
        process.execPath,
        "-e",
        [
          "const { spawn } = require('node:child_process');",
          "const tool = spawn(process.execPath, ['-e', 'setInterval(Boolean, 1e3)'], { stdio: 'ignore' });",
          "process.stdout.write(tool.pid + '\\n');",
          "setInterval(Boolean, 1e3);",
        ].join(" "),
      ],
      process.cwd(),
    );
    const output = collect(owned.stdout);
    await waitForCondition(
      "the program to start its tool",
      () => /^\d+\n/.test(output()),
      PROCESS_CONDITION_WAIT_MS,
    );
    const tool = Number(output().trim());
    expect(host.processExists(tool)).toBe(true);
    // It ignores a polite request, so the stop is forced once the grace period is over.
    await owned.stop(0);
    expect(owned.hasExited()).toBe(true);
    await waitForCondition(
      "the tool to end with its program",
      () => !host.processExists(tool),
      PROCESS_CONDITION_WAIT_MS,
    );
  });

  it("lets a program end on its own when it is asked to stop", async () => {
    const owned = await spawnOwnedProcess(
      [
        process.execPath,
        "-e",
        "process.stdin.resume(); process.stdin.on('end', () => process.exit(0));",
      ],
      process.cwd(),
    );
    await owned.stop(PROCESS_CONDITION_WAIT_MS);
    const exit = await owned.exited;
    // Windows asks by closing the program's input; POSIX asks with SIGTERM.
    if (onWindows) expect(exit).toEqual({ code: 0, signal: null });
    else expect(exit.signal === "SIGTERM" || exit.code === 0).toBe(true);
  });

  it.runIf(onWindows)(
    "runs an npm command shim's script on Node and refuses other batch files",
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "code60-shim-"));
      try {
        const script = join(directory, "node_modules", "tool", "cli.js");
        await fs.mkdir(dirname(script), { recursive: true });
        await writeFile(script, "process.stdout.write(process.argv.slice(2).join(','));");
        await writeFile(
          join(directory, "tool.cmd"),
          [
            "@ECHO off",
            "SETLOCAL",
            'IF EXIST "%dp0%\\node.exe" (SET "_prog=%dp0%\\node.exe") ELSE (SET "_prog=node")',
            'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\tool\\cli.js" %*',
            "",
          ].join("\r\n"),
        );
        await writeFile(join(directory, "plain.bat"), "@echo %*\r\n");
        const env = { Path: directory, PATHEXT: ".EXE;.CMD;.BAT" };
        expect(await resolveCommand(["tool", "a b"], env, "win32")).toEqual({
          file: process.execPath,
          args: [script, "a b"],
        });
        // The child gets one spelling of the search path, so it sees the same one.
        const owned = await spawnOwnedProcess(["tool", "x", "y z"], directory, {
          ...process.env,
          PATH: directory,
          PATHEXT: env.PATHEXT,
        });
        const output = collect(owned.stdout);
        owned.stdin.end();
        expect(await owned.exited).toMatchObject({ code: 0 });
        expect(output()).toBe("x,y z");
        await expect(resolveCommand(["plain"], env, "win32")).rejects.toThrow("Refusing to run");
        await expect(resolveCommand(["missing"], env, "win32")).rejects.toThrow("could not find");
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );
});

// A real terminal on the machine running this suite: forkpty on POSIX, ConPTY on Windows.
describe("terminals on this machine", () => {
  it("runs the user's shell, carries its output, resizes and stops it", {
    timeout: 2 * PROCESS_CONDITION_WAIT_MS,
  }, async () => {
    // On Windows the account names no shell, so the terminal uses PowerShell, as Code60 does.
    const { SHELL: _shell, ...withoutShell } = process.env;
    const env = onWindows ? withoutShell : process.env;
    const terminal = await spawnOwnedPty({ cwd: process.cwd(), cols: 100, rows: 30, env });
    let screen = "";
    terminal.onData((chunk) => {
      screen += chunk;
    });
    try {
      expect(terminal.pid).toBeGreaterThan(0);
      // The answer appears only if the shell ran the command; the typed text does not contain it.
      terminal.write(onWindows ? "Write-Output ('code60-' + (6*7))\r" : "echo code60-$((6*7))\r");
      await waitForCondition(
        "the shell to print its answer",
        () => screen.includes("code60-42"),
        PROCESS_CONDITION_WAIT_MS,
      );
      terminal.resize(120, 40);
      expect(terminal.hasExited()).toBe(false);
    } finally {
      await terminal.stop();
    }
    expect(terminal.hasExited()).toBe(true);
    await terminal.exited;
  });
});

// The operating system's own credential store, through the real helper in its owned process. On
// Windows that is Credential Manager; macOS and Linux runners cover Keychain and Secret Service
// with their own suites, without risking an unlock prompt here.
describe("credential store on this machine", () => {
  const helper = fileURLToPath(
    new URL("./fixtures/credential-helper-from-source.mjs", import.meta.url),
  );

  it.runIf(onWindows)(
    "keeps a secret in Credential Manager and removes it (SEC-4.2.18, SEC-4.3.8, SEC-4.5.1)",
    async () => {
      const credential = nativeCredentialStore(process.env, helper);
      const address = { service: `code60.mcp.${randomUUID()}`, account: "c".repeat(64) };
      const secret = `synthetic-${randomUUID()}`;
      try {
        const stored = await credential({ action: "set", ...address, secret });
        // A session without a credential store says so rather than keeping the secret elsewhere.
        if (stored.status === "unavailable") return;
        expect(stored).toEqual({ status: "available" });
        expect(await credential({ action: "get", ...address })).toEqual({
          status: "available",
          secret,
        });
      } finally {
        expect(await credential({ action: "delete", ...address })).toMatchObject({
          status: expect.stringMatching(/^(?:available|unavailable)$/),
        });
        await credential.close?.();
      }
    },
  );
});

// The writer lock and private JSON on the machine running this suite. The platform job runs this
// file on every operating system, so the lock is proven on Windows as well as macOS and Linux.
describe("private state on this machine", () => {
  /** The size bound a small settings file is written and read under. */
  const MAX_SETTINGS_BYTES = 4 * 1024;
  const holder = fileURLToPath(new URL("./fixtures/hold-private-lock.ts", import.meta.url));
  const withState = async (body: (base: string) => Promise<void>) => {
    const base = await mkdtemp(join(tmpdir(), "code60-private-state-"));
    try {
      await body(base);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  };
  /** The identifier of a process that has started and ended. */
  const exitedProcess = async () => {
    const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    await once(child, "exit");
    return child.pid as number;
  };

  it("writes and reads private JSON and refuses a change made behind its back", async () => {
    await withState(async (base) => {
      const directory = join(base, "state", "settings");
      await privateDirectory(directory);
      const path = join(directory, "settings.json");
      const limit = MAX_SETTINGS_BYTES;
      await writePrivateJson(path, { theme: "dark" }, undefined, limit);
      expect(await readPrivateJson(path, limit)).toEqual({ theme: "dark" });
      await writePrivateJson(path, { theme: "light" }, { theme: "dark" }, limit);
      expect(await readPrivateJson(path, limit)).toEqual({ theme: "light" });
      await expect(writePrivateJson(path, {}, { theme: "dark" }, limit)).rejects.toThrow(
        "changed outside its owner",
      );
      await expect(writePrivateJson(path, {}, undefined, limit)).rejects.toThrow("already exists");
    });
  });

  it("holds the writer lock against this and another process, and reclaims it from a dead one", async () => {
    await withState(async (base) => {
      const root = join(base, "state", "gateway");
      const release = await lockPrivateState(root);
      await expect(lockPrivateState(root)).rejects.toThrow("already running");
      await release();
      // Another process takes the lock and keeps it while it lives.
      const other = spawn(process.execPath, ["--import", "tsx", holder, root], {
        stdio: ["pipe", "pipe", "inherit"],
      });
      const exited = once(other, "exit");
      try {
        let output = "";
        other.stdout?.on("data", (chunk) => {
          output += String(chunk);
        });
        await waitForCondition(
          "the other process to hold the lock",
          () => output.includes("locked"),
          PROCESS_CONDITION_WAIT_MS,
        );
        await expect(lockPrivateState(root)).rejects.toThrow("already running");
      } finally {
        // Ended without releasing, as a crash would leave it.
        other.kill("SIGKILL");
        await exited;
      }
      const reclaimed = await lockPrivateState(root);
      await reclaimed();
    });
  });

  it("reclaims a lock whose owner recorded only its process ID and has exited", async () => {
    await withState(async (base) => {
      const root = join(base, "state", "relay");
      await privateDirectory(root);
      const lock = join(root, ".writer");
      await createPrivateDirectory(lock);
      await writePrivateFile(join(lock, `owner-${await exitedProcess()}-${randomUUID()}`), "", {
        mode: PRIVATE_FILE_MODE,
        flag: "wx",
      });
      const release = await lockPrivateState(root);
      await release();
    });
  });
});

// The helper's tree stop on a real tree: it reaches a grandchild through its parent, and leaves a
// process that is not in the tree alone.
describe("tree stops on this machine", () => {
  it.runIf(onWindows)(
    "ends a process and its descendants, and nothing else",
    { timeout: 2 * PROCESS_CONDITION_WAIT_MS },
    async () => {
      const host = hostAdapterFor(process.platform);
      const sentinel = spawn(process.execPath, ["-e", "setInterval(Boolean, 1e3)"], {
        stdio: "ignore",
      });
      const root = spawn(
        process.execPath,
        [
          "-e",
          `const { spawn } = require("node:child_process");
           const grandchild = spawn(process.execPath, ["-e", "setInterval(Boolean, 1e3)"], { stdio: "ignore" });
           console.log(grandchild.pid);
           setInterval(Boolean, 1e3);`,
        ],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      try {
        let output = "";
        root.stdout?.on("data", (chunk) => {
          output += String(chunk);
        });
        await waitForCondition(
          "the root to start its grandchild",
          () => output.includes("\n"),
          PROCESS_CONDITION_WAIT_MS,
        );
        const grandchild = Number(output.trim());
        expect(host.processExists(grandchild)).toBe(true);
        host.stopProcessGroup(root.pid as number, true);
        await waitForCondition(
          "the tree to end",
          () => !host.processExists(root.pid as number) && !host.processExists(grandchild),
          PROCESS_CONDITION_WAIT_MS,
        );
        expect(host.processExists(sentinel.pid as number)).toBe(true);
      } finally {
        root.kill();
        sentinel.kill();
      }
    },
  );
});

// Project chats and worktrees nest deeply below the data folder, past Windows' classic 260
// character limit; the helper reaches them through extended-length paths.
describe("long paths on this machine", () => {
  it.runIf(onWindows)("makes and judges a private directory deeper than MAX_PATH", async () => {
    const host = hostAdapterFor(process.platform);
    const base = await mkdtemp(join(tmpdir(), "code60-long-"));
    try {
      const deep = join(base, ...Array.from({ length: 8 }, (_, index) => `${index}`.repeat(40)));
      expect(deep.length).toBeGreaterThan(300);
      await host.makePrivateDirectory(deep);
      const entry = await lstat(deep);
      expect(entry.isDirectory()).toBe(true);
      expect(host.ownedByCurrentUser(deep, entry)).toBe(true);
      expect(host.ownerOnly(deep, entry)).toBe(true);
      await expect(host.makePrivateDirectory(deep, { exclusive: true })).rejects.toThrow();
      // Windows cannot start a program in a directory this deep; that is reported as a failed
      // start, never as an unhandled pipe error that would end this process.
      await expect(spawnOwnedProcess([process.execPath, "-e", ""], deep)).rejects.toThrow(
        "could not start",
      );
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
