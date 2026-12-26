import { describe, expect, it } from "vitest";
import {
  type BackendProcess,
  type BackendState,
  BackendSupervisor,
  type SupervisorPorts,
} from "./supervisor.js";

const ORIGIN = "http://127.0.0.1:6060";
/** The supervisor's default interval between liveness probes of a joined backend. */
const WATCH_MS = 5_000;

/** An in-memory backend world: processes that start, answer after a delay, exit and stop. */
function world(
  options: {
    readyAfterMs?: number;
    alreadyRunning?: number;
    exitOnStart?: boolean;
    /** The owned process is a helper that runs the backend as its child, as on Windows. */
    viaHelper?: boolean;
  } = {},
) {
  let now = 0;
  let nextPid = 100;
  let answering: number | null = options.alreadyRunning ?? null;
  const log: string[] = [];
  /** Liveness-watch waits are held until the test releases them, so no loop spins on its own. */
  const held: Array<() => void> = [];
  const children: Array<BackendProcess & { end(): void; startedAt: number }> = [];
  const ports: SupervisorPorts = {
    async spawn() {
      const pid = nextPid++;
      let exited = false;
      let resolve!: () => void;
      const done = new Promise<void>((r) => {
        resolve = r;
      });
      const child = {
        pid,
        exited: done,
        startedAt: now,
        hasExited: () => exited,
        end() {
          if (exited) return;
          exited = true;
          if (answering === pid) answering = null;
          resolve();
        },
        async stop(graceMs?: number) {
          log.push(`stop:${pid}:${graceMs}`);
          child.end();
        },
      };
      children.push(child);
      log.push(`spawn:${pid}`);
      if (options.exitOnStart) child.end();
      return child;
    },
    async runningBackend() {
      const child = children.at(-1);
      if (child && !child.hasExited() && now - child.startedAt >= (options.readyAfterMs ?? 0))
        answering = child.pid;
      if (answering === null) throw Object.assign(new Error("no backend"), { code: "ENOENT" });
      const owned = children.some((child) => child.pid === answering);
      return owned && options.viaHelper
        ? { pid: answering + 1_000, parentPid: answering }
        : { pid: answering, parentPid: 1 };
    },
    origin: async () => ORIGIN,
    async shutdown() {
      log.push("shutdown");
    },
    async wait(milliseconds) {
      if (milliseconds === WATCH_MS)
        return new Promise<void>((resolve) =>
          held.push(() => {
            now += milliseconds;
            resolve();
          }),
        );
      now += milliseconds;
    },
    now: () => now,
  };
  return {
    ports,
    log,
    children,
    advance: (ms: number) => (now += ms),
    /** Makes the already-running backend stop (or start) answering. */
    answer: (pid: number | null) => {
      answering = pid;
    },
    /** Releases one liveness-watch interval and lets the probe that follows it run. */
    async tick() {
      for (const release of held.splice(0)) release();
      await settle();
    },
    held: () => held.length,
  };
}

const settle = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
};

describe("BackendSupervisor", () => {
  it("starts the backend, waits until its own child answers, and reports the address", async () => {
    const w = world({ readyAfterMs: 300 });
    const states: BackendState[] = [];
    const supervisor = new BackendSupervisor(w.ports, { onChange: (state) => states.push(state) });
    expect(await supervisor.start()).toBe(ORIGIN);
    expect(states).toEqual([{ kind: "starting" }, { kind: "ready", origin: ORIGIN, owned: true }]);
    expect(w.log).toEqual(["spawn:100"]);
    // A second start while ready does not start a second backend.
    expect(await supervisor.start()).toBe(ORIGIN);
    expect(w.children).toHaveLength(1);
  });

  it("recognizes its backend when a helper runs it as the owned process's child", async () => {
    const w = world({ readyAfterMs: 300, viaHelper: true });
    const supervisor = new BackendSupervisor(w.ports, { startupMs: 1_000 });
    expect(await supervisor.start()).toBe(ORIGIN);
    expect(supervisor.state).toEqual({ kind: "ready", origin: ORIGIN, owned: true });
    expect(w.log).toEqual(["spawn:100"]);
  });

  it("shares one start between concurrent callers", async () => {
    const w = world({ readyAfterMs: 200 });
    const supervisor = new BackendSupervisor(w.ports);
    expect(await Promise.all([supervisor.start(), supervisor.start()])).toEqual([ORIGIN, ORIGIN]);
    expect(w.children).toHaveLength(1);
  });

  it("attaches to a backend that is already running and never stops it", async () => {
    const w = world({ alreadyRunning: 7 });
    const supervisor = new BackendSupervisor(w.ports);
    expect(await supervisor.start()).toBe(ORIGIN);
    expect(supervisor.state).toEqual({ kind: "ready", origin: ORIGIN, owned: false });
    await supervisor.stop();
    expect(w.log).toEqual([]);
    expect(supervisor.state).toEqual({ kind: "stopped" });
  });

  it("notices when a backend it joined goes away, and starts its own", async () => {
    const w = world({ alreadyRunning: 7 });
    const states: BackendState[] = [];
    const supervisor = new BackendSupervisor(w.ports, { onChange: (state) => states.push(state) });
    await supervisor.start();
    expect(supervisor.state).toEqual({ kind: "ready", origin: ORIGIN, owned: false });
    w.answer(null);
    for (let probe = 0; probe < 3; probe++) await w.tick();
    // Same path as an owned backend ending: leave "ready", then start (here, spawn) again.
    expect(states).toContainEqual({ kind: "starting" });
    expect(w.log).toEqual(["spawn:100"]);
    expect(supervisor.state).toEqual({ kind: "ready", origin: ORIGIN, owned: true });
  });

  it("fails with Try again when a joined backend goes away and no restarts are left", async () => {
    const w = world({ alreadyRunning: 7 });
    const supervisor = new BackendSupervisor(w.ports, { restarts: 0 });
    await supervisor.start();
    w.answer(null);
    for (let probe = 0; probe < 3; probe++) await w.tick();
    expect(supervisor.state).toEqual({
      kind: "failed",
      reason: "The Code60 backend stopped unexpectedly.",
    });
    expect(await supervisor.retry()).toBe(ORIGIN);
    expect(w.log).toEqual(["spawn:100"]);
  });

  it("keeps a joined backend ready through a short blip", async () => {
    const w = world({ alreadyRunning: 7 });
    const states: BackendState[] = [];
    const supervisor = new BackendSupervisor(w.ports, { onChange: (state) => states.push(state) });
    await supervisor.start();
    w.answer(null);
    await w.tick();
    await w.tick();
    w.answer(7);
    await w.tick();
    w.answer(null);
    await w.tick();
    await w.tick();
    expect(states).toEqual([{ kind: "starting" }, { kind: "ready", origin: ORIGIN, owned: false }]);
    expect(w.log).toEqual([]);
  });

  it("stops watching a joined backend when the shell stops", async () => {
    const w = world({ alreadyRunning: 7 });
    const supervisor = new BackendSupervisor(w.ports);
    await supervisor.start();
    await supervisor.stop();
    w.answer(null);
    for (let probe = 0; probe < 5; probe++) await w.tick();
    expect(w.held()).toBe(0);
    expect(w.log).toEqual([]);
    expect(supervisor.state).toEqual({ kind: "stopped" });
  });

  it("fails, and stops its child, when the backend never answers in time", async () => {
    const w = world({ readyAfterMs: 10_000 });
    const supervisor = new BackendSupervisor(w.ports, { startupMs: 1_000, pollMs: 100 });
    await expect(supervisor.start()).rejects.toThrow("did not become ready");
    expect(supervisor.state).toEqual({
      kind: "failed",
      reason: "The Code60 backend did not become ready in time.",
    });
    expect(w.log).toEqual(["spawn:100", "stop:100:0"]);
    expect(w.children[0]?.hasExited()).toBe(true);
  });

  it("fails without waiting when the backend exits during startup", async () => {
    const w = world({ exitOnStart: true });
    const supervisor = new BackendSupervisor(w.ports);
    await expect(supervisor.start()).rejects.toThrow("stopped while starting");
    expect(supervisor.state.kind).toBe("failed");
  });

  it("restarts a backend that ends unexpectedly, a bounded number of times", async () => {
    const w = world();
    const supervisor = new BackendSupervisor(w.ports, { restarts: 2 });
    await supervisor.start();
    for (const expected of [2, 3]) {
      w.children.at(-1)?.end();
      await settle();
      expect(w.children).toHaveLength(expected);
      expect(supervisor.state.kind).toBe("ready");
    }
    w.children.at(-1)?.end();
    await settle();
    expect(w.children).toHaveLength(3);
    expect(supervisor.state).toEqual({
      kind: "failed",
      reason: "The Code60 backend stopped unexpectedly.",
    });
    // An explicit retry restores the allowance and starts again.
    expect(await supervisor.retry()).toBe(ORIGIN);
    expect(w.children).toHaveLength(4);
  });

  it("asks the backend to shut down, then stops its process, and does not restart it", async () => {
    const w = world();
    const states: BackendState[] = [];
    const supervisor = new BackendSupervisor(w.ports, {
      stopGraceMs: 5_000,
      onChange: (state) => states.push(state),
    });
    await supervisor.start();
    await Promise.all([supervisor.stop(), supervisor.stop()]);
    await settle();
    expect(w.log).toEqual(["spawn:100", "shutdown", "stop:100:5000"]);
    expect(w.children).toHaveLength(1);
    expect(states.slice(-2)).toEqual([{ kind: "stopping" }, { kind: "stopped" }]);
    await expect(supervisor.start()).rejects.toThrow("stopping");
  });

  it("still stops the process when the shutdown request fails", async () => {
    const w = world();
    const supervisor = new BackendSupervisor({
      ...w.ports,
      shutdown: async () => {
        throw new Error("unreachable");
      },
    });
    await supervisor.start();
    await supervisor.stop();
    expect(w.children[0]?.hasExited()).toBe(true);
    expect(supervisor.state).toEqual({ kind: "stopped" });
  });

  it("waits for a start in progress before stopping", async () => {
    const w = world({ readyAfterMs: 300 });
    const supervisor = new BackendSupervisor(w.ports);
    const starting = supervisor.start();
    const stopping = supervisor.stop();
    await starting;
    await stopping;
    expect(w.children[0]?.hasExited()).toBe(true);
    expect(supervisor.state).toEqual({ kind: "stopped" });
  });
});
