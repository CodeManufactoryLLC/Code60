import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnOwnedProcess } from "./process.js";

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn: mocks.spawn,
}));

/**
 * A program named by an absolute path, so Windows starts it as given rather than searching PATH
 * for it. On Windows the mocked spawn stands in for the host helper that would run it.
 */
const MISSING_AGENT = resolve("missing-agent");

let child: EventEmitter & {
  pid: number;
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  stdio: PassThrough[];
};
beforeEach(() => {
  vi.useFakeTimers();
  const stdio = [new PassThrough(), new PassThrough(), new PassThrough(), new PassThrough()];
  // The fourth pipe is the Windows helper's control channel.
  child = Object.assign(new EventEmitter(), {
    pid: 12345,
    stdin: stdio[0] as PassThrough,
    stdout: stdio[1] as PassThrough,
    stderr: stdio[2] as PassThrough,
    stdio,
  });
  mocks.spawn.mockImplementation(() => {
    queueMicrotask(() => child.emit("spawn"));
    return child;
  });
});
afterEach(() => {
  child.stdin.destroy();
  child.stdout.destroy();
  child.stderr.destroy();
  vi.restoreAllMocks();
  vi.useRealTimers();
  mocks.spawn.mockReset();
});

it("reports startup failure without inventing a live owned process", async () => {
  mocks.spawn.mockImplementation(() => {
    queueMicrotask(() => child.emit("error", new Error("executable missing")));
    return child;
  });
  await expect(spawnOwnedProcess([MISSING_AGENT], "/project")).rejects.toThrow(
    `could not start '${MISSING_AGENT}': executable missing`,
  );
});

// POSIX process groups: these signal the negated group identifier. On Windows the host helper's
// Job Object owns the tree instead, which test/host-platform.test.ts proves on a real helper.
describe.runIf(process.platform !== "win32")("POSIX process group cleanup", () => {
  it("bounds an owned root that never reports exit, and tolerates late pipe errors", async () => {
    vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("gone"), { code: "ESRCH" });
    });
    const owned = await spawnOwnedProcess(["agent"], "/project");
    expect(owned.hasExited()).toBe(false);
    expect(() => child.stdin.emit("error", new Error("closed pipe"))).not.toThrow();
    expect(() => child.emit("error", new Error("late transport error"))).not.toThrow();
    const failed = expect(owned.stop(0)).rejects.toThrow(
      "Owned process cleanup exceeded seven seconds",
    );
    await vi.advanceTimersByTimeAsync(7_001);
    await failed;
  });

  it("refuses success while descendants remain unverifiable after the root exits", async () => {
    const kill = vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("access denied"), { code: "EPERM" });
    });
    const owned = await spawnOwnedProcess(["agent"], "/project");
    child.emit("exit", 0, null);
    expect(owned.hasExited()).toBe(true);
    const failed = expect(owned.stop(0)).rejects.toThrow(
      "Process group cleanup exceeded seven seconds",
    );
    await vi.advanceTimersByTimeAsync(7_001);
    await failed;
    expect(kill).toHaveBeenCalledWith(-12345, "SIGTERM");
    expect(kill).toHaveBeenCalledWith(-12345, "SIGKILL");
  });
});

it("preserves structured startup error codes for secret-safe boundary classification", async () => {
  mocks.spawn.mockImplementation(() => {
    queueMicrotask(() =>
      child.emit("error", Object.assign(new Error("private executable path"), { code: "ENOENT" })),
    );
    return child;
  });
  await expect(spawnOwnedProcess([MISSING_AGENT], "/project")).rejects.toMatchObject({
    cause: { code: "ENOENT" },
  });
});
