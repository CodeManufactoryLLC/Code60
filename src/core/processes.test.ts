import { afterEach, describe, expect, it, vi } from "vitest";
import { createProcesses, recordedAgentAlive } from "./processes.js";

vi.mock("node:child_process", () => ({
  execFile: vi.fn((_file, _args, _options, callback) => callback(null, "  node agent  \n")),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
const platform = (name: string, kill = vi.fn()) =>
  vi.stubGlobal("process", { ...process, platform: name, kill });

describe("leftover ownership checks", () => {
  it("uses groups only for legacy POSIX records and handles absent PIDs", async () => {
    platform("linux");
    const processes = createProcesses();
    const group = vi.spyOn(processes, "groupAlive").mockReturnValue(true);
    expect(await recordedAgentAlive(processes, {})).toBe(false);
    expect(await recordedAgentAlive(processes, { agentPid: 42 })).toBe(true);
    expect(group).toHaveBeenCalledWith(42);
  });

  it("checks POSIX groups without probing invalid IDs and ignores only missing signals", async () => {
    const kill = vi.fn();
    platform("linux", kill);
    const processes = createProcesses();
    expect(processes.isAlive(0)).toBe(false);
    expect(processes.groupAlive(-1)).toBe(false);
    expect(processes.isAlive(42)).toBe(true);
    expect(processes.groupAlive(42)).toBe(true);
    expect(kill).toHaveBeenCalledWith(-42, 0);
    kill.mockImplementation(() => {
      throw Object.assign(new Error(), { code: "EPERM" });
    });
    expect(processes.isAlive(42)).toBe(true);
    expect(() => processes.signalGroup(42, "SIGTERM")).toThrow();
    kill.mockImplementation(() => {
      throw Object.assign(new Error(), { code: "ESRCH" });
    });
    expect(processes.isAlive(42)).toBe(false);
    expect(() => processes.signalGroup(42, "SIGTERM")).not.toThrow();
  });

  it("never probes or signals init's group, every process (-1), or Code60's own group", () => {
    const kill = vi.fn();
    platform("linux", kill);
    const processes = createProcesses();
    for (const pgid of [0, 1, process.pid, 1.5, Number.NaN]) {
      expect(processes.groupAlive(pgid)).toBe(false);
      expect(() => processes.signalGroup(pgid, "SIGKILL")).toThrow("refusing to signal");
    }
    expect(kill).not.toHaveBeenCalled();
  });

  it("bounds command discovery and returns no identity for failed or empty ps output", async () => {
    platform("linux");
    const { execFile } = await import("node:child_process");
    const processes = createProcesses();
    expect(await processes.commandLine(42)).toBe("node agent");
    expect(execFile).toHaveBeenCalledWith(
      "ps",
      ["-ww", "-o", "command=", "-p", "42"],
      { timeout: 5000, encoding: "utf8" },
      expect.any(Function),
    );
    vi.mocked(execFile).mockImplementationOnce((...args: unknown[]) => {
      (args[3] as (error: Error | null, text: string) => void)(new Error(), "ignored");
      return undefined as never;
    });
    expect(await processes.commandLine(42)).toBeUndefined();
  });

  it("rejects unsupported platforms before probing or signaling", () => {
    const kill = vi.fn();
    platform("win32", kill);
    expect(() => createProcesses()).toThrow("macOS and Linux only");
    expect(kill).not.toHaveBeenCalled();
  });
});
