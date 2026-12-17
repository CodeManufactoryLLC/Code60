import { fork } from "node:child_process";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MEMORY_IDLE_MS, MemoryService } from "../src/application/memory-service.js";
import { DEFAULT_MEMORY_SETTINGS } from "../src/bridge/index.js";
import { hostPlatform } from "../src/platform/index.js";
import { FakeAgents, FakeClock, FakeGit, FakeProcesses } from "./fakes.js";

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  fork: vi.fn(),
}));

class Sidecar extends EventEmitter {
  connected = true;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  autoExitOnDisconnect = false;
  send = vi.fn((message: { id: string; op: string }, callback: (error: null) => void) => {
    callback(null);
    queueMicrotask(() =>
      this.emit("message", {
        id: message.id,
        result: { settings: structuredClone(DEFAULT_MEMORY_SETTINGS), count: 0, conversations: [] },
      }),
    );
  });
  disconnect = vi.fn(() => {
    this.connected = false;
    if (this.autoExitOnDisconnect) {
      queueMicrotask(() => {
        this.exitCode = 0;
        this.emit("exit", 0, null);
      });
    }
  });
  kill = vi.fn((signal?: NodeJS.Signals | number) => {
    queueMicrotask(() => {
      this.signalCode = typeof signal === "string" ? signal : "SIGTERM";
      this.emit("exit", null, this.signalCode);
    });
    return true;
  });
}
let service: MemoryService;
let children: Sidecar[];
beforeEach(() => {
  children = [];
  vi.mocked(fork).mockImplementation(() => {
    const child = new Sidecar();
    children.push(child);
    return child as unknown as ReturnType<typeof fork>;
  });
  service = new MemoryService(
    "/unused/memory",
    "/unused/models",
    {
      fs: {} as never,
      agents: new FakeAgents(),
      clock: new FakeClock(),
      git: new FakeGit(),
      processes: new FakeProcesses(),
      ownerPid: 42,
    },
    () => null,
  );
});
afterEach(async () => {
  await service.close();
  vi.useRealTimers();
  vi.clearAllMocks();
});
describe("memory sidecar lifecycle", () => {
  it("loads settings from initialization without a duplicate snapshot request", async () => {
    await service.loadSettings();
    await service.loadSettings();
    expect(children).toHaveLength(1);
    expect(children[0]?.send.mock.calls.map(([message]) => message.op)).toEqual(["init"]);
  });
  it("waits for the idle owner to exit before opening a replacement writer", async () => {
    vi.useFakeTimers();
    await service.loadSettings();
    await vi.advanceTimersByTimeAsync(MEMORY_IDLE_MS);
    expect(children[0]?.disconnect).toHaveBeenCalledOnce();
    const snapshot = service.snapshot();
    await vi.advanceTimersByTimeAsync(0);
    expect(children).toHaveLength(1);
    children[0]?.emit("exit", 0, null);
    expect((await snapshot).count).toBe(0);
    expect(children).toHaveLength(2);
    expect(children[1]?.send.mock.calls.map(([message]) => message.op)).toEqual([
      "init",
      "snapshot",
    ]);
  });
  it("retireSidecar gracefully disconnects and allows a fresh sidecar to serve follow-up snapshots", async () => {
    await service.loadSettings();
    const first = children[0];
    if (!first) throw new Error("Expected initial sidecar");
    first.autoExitOnDisconnect = true;

    expect(await service.retireSidecar()).toBe(true);
    expect(first.disconnect).toHaveBeenCalledOnce();
    expect(first.kill).not.toHaveBeenCalled();
    expect(service.paused).toBe(false);

    const next = await service.snapshot();
    expect(next.count).toBe(0);
    expect(next.warning).toBeNull();
    expect(children).toHaveLength(2);
    expect(children[1]?.send.mock.calls.map(([message]) => message.op)).toEqual([
      "init",
      "snapshot",
    ]);
  });
  it("retireSidecar escalates to SIGKILL for a wedged worker and recovers on the next snapshot", async () => {
    vi.useFakeTimers();
    await service.loadSettings();
    const first = children[0];
    if (!first) throw new Error("Expected initial sidecar");
    // Wedged worker ignores disconnect until killed.
    first.autoExitOnDisconnect = false;

    const retiring = service.retireSidecar();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await retiring).toBe(true);
    expect(first.disconnect).toHaveBeenCalledOnce();
    // Windows has no signals: its forced stop ends the process without naming one.
    if (hostPlatform().os === "win32") expect(first.kill).toHaveBeenCalledExactlyOnceWith();
    else expect(first.kill).toHaveBeenCalledWith("SIGKILL");

    const next = await service.snapshot();
    expect(next.count).toBe(0);
    expect(children).toHaveLength(2);
  });
  it("retireSidecar refuses to revive a permanently closed service", async () => {
    await service.loadSettings();
    await service.close();
    expect(await service.retireSidecar()).toBe(false);
    await expect(service.snapshot()).rejects.toThrow("Memory service is stopping");
  });
  it("retires a worker whose init failed so the next request starts a working sidecar", async () => {
    // The real worker answers a failed `init` with an `error` reply and stays connected.
    let failInit = 2;
    vi.mocked(fork).mockImplementation(() => {
      const child = new Sidecar();
      const reply = child.send.getMockImplementation();
      child.send.mockImplementation((message, callback) => {
        if (message.op === "init" && failInit > 0) {
          failInit--;
          callback(null);
          queueMicrotask(() =>
            child.emit("message", { id: message.id, error: "Memory storage is unavailable" }),
          );
          return;
        }
        reply?.(message, callback);
      });
      children.push(child);
      return child as unknown as ReturnType<typeof fork>;
    });
    for (const attempt of [0, 1]) {
      await expect(service.snapshot()).rejects.toThrow("Memory storage is unavailable");
      const failed = children[attempt];
      expect(failed?.kill).toHaveBeenCalled();
      await vi.waitFor(() => expect(failed?.signalCode).not.toBeNull());
    }
    const recovered = await service.snapshot();
    expect(recovered.count).toBe(0);
    expect(recovered.warning).toBeNull();
    expect(children).toHaveLength(3);
    expect(children[2]?.send.mock.calls.map(([message]) => message.op)).toEqual([
      "init",
      "snapshot",
    ]);
    // Later requests keep using the healthy worker.
    await service.snapshot();
    expect(children).toHaveLength(3);
  });
  it("clears transient availability warnings once snapshot succeeds while preserving operational warnings", async () => {
    service.reportUnavailable("Saved memory is unavailable. Check private storage.");
    const recovered = await service.snapshot();
    expect(recovered.warning).toBeNull();

    service.report("Learning is unavailable. Check the verified provider and available storage.");
    const operational = await service.snapshot();
    expect(operational.warning).toBe(
      "Learning is unavailable. Check the verified provider and available storage.",
    );
  });
});
