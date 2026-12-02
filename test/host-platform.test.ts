import { type ChildProcess, execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isHostOs } from "../src/platform/host.js";
import { win32Host } from "../src/platform/host-win32.js";
import {
  type AdapterOs,
  createFakeHost,
  hostAdapterFor,
  hostPlatform,
  hostPlatformFor,
  PRIVATE_FILE_MODE,
} from "../src/platform/index.js";
import { PROCESS_CONDITION_WAIT_MS } from "./support/budgets.js";
import { type ContractGap, describeHostContract } from "./support/host-contract.js";

const onWindows = process.platform === "win32";
// What the Windows adapter cannot do until its native helper exists (KB-ARCH-009).
const WINDOWS_GAPS: readonly ContractGap[] = ["ownership", "no-follow"];

// The real adapter for the operating system this suite runs on. The L1 CI layer runs this file on
// every supported operating system, so each real adapter is held to the contract on its own host.
describeHostContract(`real ${process.platform} adapter`, () => {
  const children: ChildProcess[] = [];
  const stopSignals = ["SIGINT", "SIGTERM"] as const;
  return {
    host: hostAdapterFor(process.platform),
    ...(onWindows ? { gaps: WINDOWS_GAPS } : {}),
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
    async owners() {
      const directory = await mkdtemp(join(tmpdir(), "code60-host-owner-"));
      try {
        const file = join(directory, "owned");
        await writeFile(file, "", { mode: PRIVATE_FILE_MODE });
        const { uid } = await stat(file);
        return { current: uid, other: uid + 1 };
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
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
    },
  };
});

for (const os of ["darwin", "linux", "win32"] as const satisfies readonly AdapterOs[]) {
  describeHostContract(`in-memory fake of ${os}`, () => {
    const host = createFakeHost({ os, arch: "arm64", user: 501 });
    let next = 4000;
    return {
      host,
      // The fake's open flags are those of the machine running the suite.
      ...(onWindows ? { gaps: ["no-follow"] as const } : {}),
      async start() {
        const pid = next++;
        host.processes.add(pid);
        host.groups.add(pid);
        return { pid, child: { pid, kill: () => true } };
      },
      owners: async () => ({ current: 501, other: 502 }),
      requestTermination: (kind) => host.requestTermination(kind),
      cleanup: async () => {
        expect(host.terminationListeners()).toBe(0);
      },
    };
  });
}

describe("host adapters", () => {
  it("resolves an adapter only for a supported operating system", () => {
    expect(isHostOs("darwin") && isHostOs("linux")).toBe(true);
    expect(isHostOs("win32")).toBe(false);
    expect(() => hostPlatformFor("win32")).toThrow("macOS and Linux only");
    if (isHostOs(process.platform)) expect(hostPlatform()).toBe(hostPlatform());
    else expect(() => hostPlatform()).toThrow("macOS and Linux only");
    // Windows has an adapter for the contract suite but is not a supported host yet.
    expect(hostAdapterFor("win32", "x64").target).toBe("win32-x64");
    expect(() => hostAdapterFor("sunos")).toThrow("macOS and Linux only");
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

  it("fails closed where Windows needs a native helper", () => {
    expect(() => host.ownedByCurrentUser(0)).toThrow("native ACL helper");
    expect(() => host.ownerOnly(0o100600)).toThrow("native ACL helper");
    expect([host.noFollow, host.nonBlocking]).toEqual([0, 0]);
    expect(host.autostartEntry({}, ["C:\\Code60\\Code60.exe"])).toBeNull();
  });

  it("never treats a system process or itself as an agent's process tree", () => {
    for (const pid of [0, 4, -1, 1.5, Number.NaN, process.pid]) {
      expect(host.processGroupExists(pid), String(pid)).toBe(false);
      expect(() => host.stopProcessGroup(pid, true), String(pid)).toThrow("refusing to signal");
    }
  });

  /** A stand-in for the adapter's system calls that records them and simulates live processes. */
  function recorded(options: { live?: number[]; denied?: number[]; elevated?: boolean } = {}) {
    const live = new Set(options.live ?? []);
    const runs: Array<[string, readonly string[]]> = [];
    const queries: Array<[string, readonly string[]]> = [];
    const listeners = new Map<string, Set<() => void>>();
    let answer: string | undefined;
    const adapter = win32Host(
      "x64",
      { SystemRoot: "C:\\Windows" },
      {
        run(file, args) {
          runs.push([file, args]);
          if (file.endsWith("taskkill.exe")) live.delete(Number(args[1]));
          return file.endsWith("net.exe") ? (options.elevated ? 0 : 2) : 0;
        },
        async query(file, args) {
          queries.push([file, args]);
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
      },
    );
    return {
      adapter,
      live,
      runs,
      queries,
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
  const TASKKILL = "C:\\Windows\\System32\\taskkill.exe";

  it("tells a live process from a missing one, and treats access denied as live", () => {
    const { adapter } = recorded({ live: [500], denied: [600] });
    expect(adapter.processExists(500)).toBe(true);
    expect(adapter.processExists(600)).toBe(true);
    expect(adapter.processExists(700)).toBe(false);
    expect(adapter.processGroupExists(500)).toBe(true);
    expect(adapter.processGroupExists(700)).toBe(false);
  });

  it("stops a whole process tree with one forced system command, polite or not", () => {
    const { adapter, live, runs } = recorded({ live: [500, 501] });
    adapter.stopProcessGroup(500, false);
    expect(adapter.processGroupExists(500)).toBe(false);
    adapter.stopProcessGroup(501, true);
    expect(runs).toEqual([
      [TASKKILL, ["/PID", "500", "/T", "/F"]],
      [TASKKILL, ["/PID", "501", "/T", "/F"]],
    ]);
    expect(live.size).toBe(0);
    // Stopping a tree that is already gone is not an error.
    expect(() => adapter.stopProcessGroup(500, true)).not.toThrow();
  });

  it("stops a child and its tree, and a child that has no usable identifier directly", () => {
    const { adapter, runs } = recorded({ live: [800] });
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
    expect(runs).toEqual([[TASKKILL, ["/PID", "800", "/T", "/F"]]]);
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
