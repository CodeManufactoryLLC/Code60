import { afterEach, describe, expect, it, vi } from "vitest";
import { hostPlatform } from "./host.js";
import { elapsedSeconds } from "./host-posix.js";

vi.mock("node:child_process", () => ({
  execFile: vi.fn((_file, _args, _options, callback) => callback(null, "  node agent  \n")),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
const platform = (name: string, kill = vi.fn()) =>
  vi.stubGlobal("process", { ...process, platform: name, kill });

describe("POSIX host process operations", () => {
  it("checks POSIX groups without probing invalid IDs and ignores only missing signals", async () => {
    const kill = vi.fn();
    platform("linux", kill);
    const host = hostPlatform();
    expect(host.processExists(0)).toBe(false);
    expect(host.processGroupExists(-1)).toBe(false);
    expect(host.processExists(42)).toBe(true);
    expect(host.processGroupExists(42)).toBe(true);
    expect(kill).toHaveBeenCalledWith(-42, 0);
    kill.mockImplementation(() => {
      throw Object.assign(new Error(), { code: "EPERM" });
    });
    expect(host.processExists(42)).toBe(true);
    expect(() => host.stopProcessGroup(42, false)).toThrow();
    kill.mockImplementation(() => {
      throw Object.assign(new Error(), { code: "ESRCH" });
    });
    expect(host.processExists(42)).toBe(false);
    expect(() => host.stopProcessGroup(42, false)).not.toThrow();
  });

  it("never probes or signals init's group, every process (-1), or Code60's own group", () => {
    const kill = vi.fn();
    platform("linux", kill);
    const host = hostPlatform();
    for (const pgid of [0, 1, process.pid, 1.5, Number.NaN]) {
      expect(host.processGroupExists(pgid)).toBe(false);
      expect(() => host.stopProcessGroup(pgid, true)).toThrow("refusing to signal");
    }
    expect(kill).not.toHaveBeenCalled();
  });

  it("bounds command discovery and returns no identity for failed or empty ps output", async () => {
    platform("linux");
    const { execFile } = await import("node:child_process");
    const host = hostPlatform();
    expect(await host.commandLine(42)).toBe("node agent");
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
    expect(await host.commandLine(42)).toBeUndefined();
  });

  it("reads ps elapsed times in every form it prints them", () => {
    expect(elapsedSeconds("00:05")).toBe(5);
    expect(elapsedSeconds("10:00")).toBe(600);
    expect(elapsedSeconds("02:03:04")).toBe(7_384);
    expect(elapsedSeconds("1-02:03:04")).toBe(93_784);
    for (const text of ["", "5", "1-2", "a:b", "-01:00"])
      expect(elapsedSeconds(text)).toBeUndefined();
  });

  it("lists only the group's processes, with ps start times and lsof working directories", async () => {
    platform("darwin");
    const { execFile } = await import("node:child_process");
    type Callback = (error: Error | null, text: string) => void;
    const answer = (error: Error | null, text: string) =>
      ((...args: unknown[]) => {
        (args[3] as Callback)(error, text);
        return undefined as never;
      }) as never;
    vi.mocked(execFile)
      .mockImplementationOnce(
        answer(null, "   41    41 1-02:03:04\n   42    41    00:05\n   43    43 10:00\nnoise\n"),
      )
      // lsof exits nonzero when one process is gone, and still describes the rest.
      .mockImplementationOnce(
        answer(new Error("exit 1"), "p42\nfcwd\nn/work/tree one\np99\nfcwd\nn/elsewhere\n"),
      );
    const before = Date.now();
    const members = await hostPlatform().processGroupMembers(41);
    const after = Date.now();
    expect(members.map(({ startedAt: _, ...member }) => member)).toEqual([
      { pid: 41 },
      { pid: 42, workingDirectory: "/work/tree one" },
    ]);
    const [leader, child] = members;
    expect(leader?.startedAt).toBeGreaterThanOrEqual(before - 93_784_000);
    expect(leader?.startedAt).toBeLessThanOrEqual(after - 93_784_000);
    expect(child?.startedAt).toBeGreaterThanOrEqual(before - 5_000);
    expect(execFile).toHaveBeenCalledWith(
      "/usr/sbin/lsof",
      ["-a", "-d", "cwd", "-Fn", "-p", "41,42"],
      expect.anything(),
      expect.any(Function),
    );
    // A group that cannot be an agent's is never looked up.
    vi.mocked(execFile).mockClear();
    expect(await hostPlatform().processGroupMembers(1)).toEqual([]);
    expect(execFile).not.toHaveBeenCalled();
  });

  it("rejects unsupported platforms before probing or signaling", () => {
    const kill = vi.fn();
    platform("freebsd", kill);
    expect(() => hostPlatform()).toThrow("macOS, Linux and Windows only");
    expect(kill).not.toHaveBeenCalled();
  });
});
