import { afterEach, describe, expect, it, vi } from "vitest";
import { hostPlatform } from "./host.js";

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

  it("rejects unsupported platforms before probing or signaling", () => {
    const kill = vi.fn();
    platform("freebsd", kill);
    expect(() => hostPlatform()).toThrow("macOS, Linux and Windows only");
    expect(kill).not.toHaveBeenCalled();
  });
});
