import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isHostOs } from "../src/platform/host.js";
import {
  createFakeHost,
  type HostOs,
  hostPlatform,
  hostPlatformFor,
  PRIVATE_FILE_MODE,
} from "../src/platform/index.js";
import { describeHostContract } from "./support/host-contract.js";

// The real adapter for the operating system this suite runs on. The L1 CI layer runs this file on
// every supported operating system, so each real adapter is held to the contract on its own host.
describeHostContract(`real ${process.platform} adapter`, () => {
  const children: ChildProcess[] = [];
  const stopSignals = ["SIGINT", "SIGTERM"] as const;
  return {
    host: hostPlatform(),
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

for (const os of ["darwin", "linux"] as const satisfies readonly HostOs[]) {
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
    expect(hostPlatform()).toBe(hostPlatform());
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
    const off = hostPlatform().onTerminationRequest(() => {}, { hangup: true });
    expect(process.listenerCount("SIGTERM")).toBe(before + 1);
    off();
    expect(process.listenerCount("SIGTERM")).toBe(before);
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
