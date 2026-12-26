import { fork } from "node:child_process";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MEMORY_SETTINGS } from "../bridge/index.js";
import type { CoreDeps } from "../core/index.js";
import { MEMORY_IDLE_MS, MEMORY_MAINTENANCE_MS, MemoryService } from "./memory-service.js";

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  fork: vi.fn(),
}));

it("sizes advanced IPC requests without rounding bigint target identities", async () => {
  const service = new MemoryService("/unused", "/unused", {} as CoreDeps, () => null);
  const args = [
    "conversation",
    "query",
    [{ cwd: "/target", device: 1n, inode: 9007199254740993n }],
  ];
  const send = vi.fn((_message, callback) => callback(new Error("Test transport failure")));
  Reflect.set(service, "child", { connected: true, send });
  const request = Reflect.get(service, "request").bind(service);
  await expect(request("search", args)).rejects.toThrow("could not be sent");
  expect(send.mock.calls[0]?.[0].args).toEqual(args);
  await expect(request("search", ["x".repeat(256001)])).rejects.toThrow("limit");
  expect(send).toHaveBeenCalledTimes(1);
});

const RETENTION_WARNING = "Memory retention could not finish. Check available storage.";

/** Stands in for the forked sidecar: answers every request, and exits when disconnected or killed. */
class Sidecar extends EventEmitter {
  connected = true;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  /** While set, replies wait in `held` so a request stays in flight. */
  hold = false;
  private readonly held: Array<() => void> = [];
  constructor(private readonly world: { retentionDays: 0 | 30; maintainFails: boolean }) {
    super();
  }
  send = vi.fn((message: { id: string; op: string }, callback: (error: null) => void) => {
    callback(null);
    const reply = () =>
      this.emit(
        "message",
        message.op === "maintain" && this.world.maintainFails
          ? { id: message.id, error: "disk full" }
          : {
              id: message.id,
              result: {
                settings: {
                  ...structuredClone(DEFAULT_MEMORY_SETTINGS),
                  retentionDays: this.world.retentionDays,
                },
                count: 0,
                conversations: [],
              },
            },
      );
    if (this.hold) this.held.push(reply);
    else queueMicrotask(reply);
  });
  release() {
    this.hold = false;
    for (const reply of this.held.splice(0)) reply();
  }
  disconnect = vi.fn(() => {
    this.connected = false;
    queueMicrotask(() => {
      this.exitCode = 0;
      this.emit("exit", 0, null);
    });
  });
  kill = vi.fn(() => {
    queueMicrotask(() => {
      this.signalCode = "SIGTERM";
      this.emit("exit", null, this.signalCode);
    });
    return true;
  });
  ops(op: string) {
    return this.send.mock.calls.filter(([message]) => message.op === op).length;
  }
}

describe("memory sidecar timing", () => {
  let service: MemoryService;
  let children: Sidecar[];
  let world: { retentionDays: 0 | 30; maintainFails: boolean };
  const sent = (op: string) => children.reduce((total, child) => total + child.ops(op), 0);
  const first = () => {
    const child = children[0];
    if (!child) throw new Error("Expected a sidecar");
    return child;
  };
  beforeEach(() => {
    vi.useFakeTimers();
    children = [];
    world = { retentionDays: 0, maintainFails: false };
    vi.mocked(fork).mockImplementation(() => {
      const child = new Sidecar(world);
      children.push(child);
      return child as unknown as ReturnType<typeof fork>;
    });
    service = new MemoryService("/unused", "/unused", {} as CoreDeps, () => null);
  });
  afterEach(async () => {
    for (const child of children) child.release();
    await service.close();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("keeps the idle timeout shorter than the maintenance interval", () => {
    expect(MEMORY_IDLE_MS).toBe(5 * 60_000);
    expect(MEMORY_MAINTENANCE_MS).toBe(60 * 60_000);
    expect(MEMORY_IDLE_MS).toBeLessThan(MEMORY_MAINTENANCE_MS);
  });

  it("starts the sidecar once per maintenance run over several idle hours with retention on", async () => {
    world.retentionDays = 30;
    await service.loadSettings();
    expect(children).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3 * MEMORY_MAINTENANCE_MS + MEMORY_IDLE_MS);
    expect(sent("maintain")).toBe(3);
    // One start for loading settings, then one per maintenance run.
    expect(children).toHaveLength(4);
    expect(children.map((child) => child.ops("maintain"))).toEqual([0, 1, 1, 1]);
    expect(children.every((child) => child.disconnect.mock.calls.length === 1)).toBe(true);
  });

  it("starts the sidecar 24 times over an idle day with retention on", async () => {
    world.retentionDays = 30;
    await service.loadSettings();
    await vi.advanceTimersByTimeAsync(24 * MEMORY_MAINTENANCE_MS + MEMORY_IDLE_MS);
    expect(sent("maintain")).toBe(24);
    expect(children).toHaveLength(25);
    expect(children.map((child) => child.ops("maintain"))).toEqual([0, ...Array(24).fill(1)]);
    expect((await service.snapshot()).warning).toBeNull();
  });

  it("runs maintenance on a sidecar that other work kept alive, without another start", async () => {
    world.retentionDays = 30;
    await service.loadSettings();
    // Memory work less than one idle timeout before maintenance starts a child that maintenance reuses.
    await vi.advanceTimersByTimeAsync(MEMORY_MAINTENANCE_MS - MEMORY_IDLE_MS + 1);
    expect(children).toHaveLength(1);
    await service.snapshot();
    expect(children).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(MEMORY_IDLE_MS - 1);
    expect(sent("maintain")).toBe(1);
    expect(children).toHaveLength(2);
    expect(children[1]?.ops("maintain")).toBe(1);
    // The maintenance reply restarts the idle wait.
    await vi.advanceTimersByTimeAsync(MEMORY_IDLE_MS - 1);
    expect(children[1]?.disconnect).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(children[1]?.disconnect).toHaveBeenCalledOnce();
  });

  it("reuses the live child for maintenance due at the same moment as its idle timeout", async () => {
    world.retentionDays = 30;
    await service.loadSettings();
    await vi.advanceTimersByTimeAsync(MEMORY_MAINTENANCE_MS - MEMORY_IDLE_MS);
    // This reply arms an idle timer due at the same moment as maintenance. Maintenance was
    // scheduled first, so it fires first, and its request cancels that idle timer. The race
    // where retirement goes first is covered by the `idleBehindRetirement` tests below.
    await service.snapshot();
    const before = children.length;
    await vi.advanceTimersByTimeAsync(MEMORY_IDLE_MS);
    expect(sent("maintain")).toBe(1);
    expect(children).toHaveLength(before);
    expect(children[before - 1]?.ops("maintain")).toBe(1);
    expect(children[before - 1]?.disconnect).not.toHaveBeenCalled();
    expect((await service.snapshot()).warning).toBeNull();
    await vi.advanceTimersByTimeAsync(MEMORY_MAINTENANCE_MS);
    expect(sent("maintain")).toBe(2);
    expect((await service.snapshot()).warning).toBeNull();
  });

  it("runs maintenance once per interval, and sets then clears the retention warning", async () => {
    world.retentionDays = 30;
    await service.loadSettings();
    await vi.advanceTimersByTimeAsync(MEMORY_MAINTENANCE_MS - 1);
    expect(sent("maintain")).toBe(0);
    world.maintainFails = true;
    await vi.advanceTimersByTimeAsync(1);
    expect(sent("maintain")).toBe(1);
    expect((await service.snapshot()).warning).toBe(RETENTION_WARNING);

    // A failed run still schedules the next one, a full interval later.
    world.maintainFails = false;
    await vi.advanceTimersByTimeAsync(MEMORY_MAINTENANCE_MS - 1);
    expect(sent("maintain")).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent("maintain")).toBe(2);
    expect((await service.snapshot()).warning).toBeNull();

    await vi.advanceTimersByTimeAsync(MEMORY_MAINTENANCE_MS);
    expect(sent("maintain")).toBe(3);
  });

  it("does not run maintenance while retention is off", async () => {
    await service.loadSettings();
    await vi.advanceTimersByTimeAsync(3 * MEMORY_MAINTENANCE_MS);
    expect(sent("maintain")).toBe(0);
    expect(children).toHaveLength(1);
  });

  it("retires the sidecar one idle timeout after the last reply and not before", async () => {
    await service.loadSettings();
    const child = first();
    await vi.advanceTimersByTimeAsync(MEMORY_IDLE_MS - 1);
    expect(child.disconnect).not.toHaveBeenCalled();
    // A new reply restarts the wait.
    await service.snapshot();
    await vi.advanceTimersByTimeAsync(MEMORY_IDLE_MS - 1);
    expect(child.disconnect).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(child.disconnect).toHaveBeenCalledOnce();
    expect(children).toHaveLength(1);
  });

  /**
   * Fires the idle timer while another retirement is in progress, and runs `during` just as that
   * retirement ends, before the waiting idle retirement resumes.
   */
  async function idleBehindRetirement(during: () => void) {
    let finish = () => {};
    const earlier = new Promise<void>((resolve) => {
      finish = resolve;
    }).then(() => {
      Reflect.set(service, "retiring", undefined);
      during();
    });
    Reflect.set(service, "retiring", earlier);
    await vi.advanceTimersByTimeAsync(MEMORY_IDLE_MS);
    finish();
    await vi.advanceTimersByTimeAsync(0);
  }

  it("does not retire an idle child that received a request while the retirement waited", async () => {
    await service.loadSettings();
    const child = first();
    let pending: Promise<{ count: number }> | undefined;
    await idleBehindRetirement(() => {
      child.hold = true;
      pending = Reflect.get(service, "request").call(service, "snapshot", []);
    });
    expect(child.disconnect).not.toHaveBeenCalled();
    expect(child.kill).not.toHaveBeenCalled();
    child.release();
    expect((await pending)?.count).toBe(0);
    // The reply arms a fresh idle timer, which retires the child normally.
    await vi.advanceTimersByTimeAsync(MEMORY_IDLE_MS);
    expect(child.disconnect).toHaveBeenCalledOnce();
  });

  it("does not let a waiting idle retirement stop a newer child or reject its request", async () => {
    await service.loadSettings();
    const old = first();
    const newer = new Sidecar(world);
    newer.hold = true;
    const rejected = vi.fn();
    await idleBehindRetirement(() => {
      Reflect.set(service, "child", newer);
      (Reflect.get(service, "request").call(service, "snapshot", []) as Promise<unknown>).catch(
        rejected,
      );
    });
    expect(rejected).not.toHaveBeenCalled();
    expect(Reflect.get(service, "child")).toBe(newer);
    expect(Reflect.get(service, "requests").size).toBe(1);
    expect(newer.disconnect).not.toHaveBeenCalled();
    expect(newer.kill).not.toHaveBeenCalled();
    expect(old.disconnect).not.toHaveBeenCalled();
  });

  it("starts no sidecar for a snapshot whose signal already aborted", async () => {
    const controller = new AbortController();
    controller.abort(new Error("Health check timed out."));
    await expect(service.snapshot(controller.signal)).rejects.toThrow("Health check timed out.");
    expect(children).toHaveLength(0);
  });

  it("ignores a snapshot reply that arrives after its signal aborted", async () => {
    await service.loadSettings();
    first().hold = true;
    const controller = new AbortController();
    const pending = service.snapshot(controller.signal);
    const settled = expect(pending).rejects.toThrow("Health check timed out.");
    await vi.waitFor(() => expect(first().ops("snapshot")).toBe(1));
    controller.abort(new Error("Health check timed out."));
    first().release();
    await settled;
  });
});
