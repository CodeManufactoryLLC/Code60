import { describe, expect, it, vi } from "vitest";
import type {
  HeartbeatSnapshot,
  MissionControlSnapshot,
  MissionControlWindow,
  WorkflowRecord,
} from "../bridge/index.js";
import {
  type DataTimers,
  MissionControlData,
  type MissionControlDataApi,
  WORKFLOW_POLL_MS,
} from "./mission-control-data.js";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(cause: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
}

function fakeTimers(): DataTimers & {
  active: Map<number, { callback: () => void; ms: number }>;
  tick(ms: number): void;
} {
  const active = new Map<number, { callback: () => void; ms: number }>();
  let next = 1;
  return {
    active,
    setInterval: (callback, ms) => {
      active.set(next, { callback, ms });
      return next++;
    },
    clearInterval: (handle) => {
      active.delete(handle as number);
    },
    tick(ms) {
      for (const timer of [...active.values()]) if (timer.ms === ms) timer.callback();
    },
  };
}

function snapshot(window: MissionControlWindow, bucketMs = 5_000): MissionControlSnapshot {
  return {
    generatedAt: "2026-12-05T00:00:00.000Z",
    startedAt: "2026-12-05T00:00:00.000Z",
    window,
    windowStartMs: 0,
    windowEndMs: 1,
    sampleIntervalMs: 5_000,
    bucketMs,
    timestamps: [],
    usageUnavailable: false,
    events: [],
    series: [],
  };
}

const heartbeat = { revision: 1 } as HeartbeatSnapshot;
const workflow = { id: "wf-1" } as WorkflowRecord;

describe("MissionControlData snapshots", () => {
  it("loads each window once on activation and polls only while active, visible and unpaused", async () => {
    const calls: MissionControlWindow[] = [];
    const api: MissionControlDataApi = {
      missionControlSnapshot: async (request) => {
        const window = request?.window ?? "15m";
        calls.push(window);
        return snapshot(window, window === "24h" ? 60_000 : 2_000);
      },
    };
    const timers = fakeTimers();
    const data = new MissionControlData(api, timers);
    const listener = vi.fn();
    const off = data.subscribe(listener);
    data.configure({ active: false, visible: true, paused: false, windows: ["15m"] });
    expect(calls).toEqual([]);
    expect(timers.active.size).toBe(0);

    data.configure({ active: true, visible: true, paused: false, windows: ["15m", "24h"] });
    await settle();
    expect(calls).toEqual(["15m", "24h"]);
    expect(data.getState().snapshots["24h"]?.bucketMs).toBe(60_000);
    expect(data.getState().loading).toEqual({ "15m": false, "24h": false });
    expect(listener).toHaveBeenCalled();
    // The shortest bucket (2s) sets the poll, but never faster than the sample interval.
    expect([...timers.active.values()].map((timer) => timer.ms).sort()).toEqual([2_000]);

    timers.tick(2_000);
    await settle();
    expect(calls).toEqual(["15m", "24h", "15m", "24h"]);

    data.configure({ active: true, visible: true, paused: false, windows: ["15m", "24h", "1h"] });
    await settle();
    expect(calls.at(-1)).toBe("1h");

    data.configure({ active: true, visible: false, paused: false, windows: ["15m"] });
    expect(timers.active.size).toBe(0);
    data.configure({ active: true, visible: true, paused: true, windows: ["15m"] });
    expect(timers.active.size).toBe(0);
    off();
    data.dispose();
  });

  it("skips overlapping polls, drops stale responses and keeps errors per window", async () => {
    const pending: Deferred<MissionControlSnapshot>[] = [];
    const api: MissionControlDataApi = {
      missionControlSnapshot: () => {
        const next = deferred<MissionControlSnapshot>();
        pending.push(next);
        return next.promise;
      },
    };
    const data = new MissionControlData(api, fakeTimers());
    void data.loadSnapshot("5m", false);
    void data.loadSnapshot("5m", false);
    expect(pending).toHaveLength(1);
    void data.loadSnapshot("5m", true);
    expect(pending).toHaveLength(2);
    pending[1]?.resolve(snapshot("5m", 1_000));
    pending[0]?.resolve(snapshot("5m", 9_000));
    await settle();
    expect(data.getState().snapshots["5m"]?.bucketMs).toBe(1_000);

    void data.loadSnapshot("5m", true);
    pending[2]?.reject(new Error("Socket closed."));
    await settle();
    expect(data.getState().errors["5m"]).toBe("Socket closed.");
    void data.loadSnapshot("1m", true);
    void data.loadSnapshot("1m", true);
    pending[3]?.reject(new Error("stale failure"));
    pending[4]?.resolve(snapshot("1m"));
    await settle();
    expect(data.getState().errors["1m"]).toBeUndefined();

    void data.loadSnapshot("5m", true);
    pending[5]?.resolve(snapshot("5m"));
    await settle();
    expect(data.getState().errors).toEqual({});
  });

  it("explains when the backend has no telemetry", async () => {
    const data = new MissionControlData({}, fakeTimers());
    data.configure({ active: true, visible: true, paused: false, windows: ["15m"] });
    await settle();
    expect(data.getState().errors["15m"]).toBe(
      "Mission Control telemetry is unavailable in this backend.",
    );
  });
});

describe("MissionControlData workflows", () => {
  it("loads on activation, polls, and keeps the last list through transient errors", async () => {
    let fail = false;
    const workflowCall = vi.fn(async () => {
      if (fail) throw new Error("offline");
      return { entries: [workflow] };
    });
    const timers = fakeTimers();
    const data = new MissionControlData({ workflow: workflowCall }, timers);
    data.configure({ active: true, visible: true, paused: false, windows: [] });
    expect(data.getState().workflowsLoading).toBe(true);
    await settle();
    expect(data.getState()).toMatchObject({ workflows: [workflow], workflowsLoading: false });
    fail = true;
    timers.tick(WORKFLOW_POLL_MS);
    await settle();
    expect(data.getState()).toMatchObject({ workflows: [workflow], workflowsError: "" });
    data.configure({ active: false, visible: true, paused: false, windows: [] });
    expect(timers.active.size).toBe(0);
  });

  it("reports a first-load failure, ignores overlaps and handles missing entries", async () => {
    const pending: Deferred<unknown>[] = [];
    const data = new MissionControlData(
      {
        workflow: () => {
          const next = deferred<unknown>();
          pending.push(next);
          return next.promise;
        },
      },
      fakeTimers(),
    );
    void data.loadWorkflows(false);
    void data.loadWorkflows(false);
    expect(pending).toHaveLength(1);
    pending[0]?.reject(new Error("offline"));
    await settle();
    expect(data.getState().workflowsError).toBe("Could not load workflows.");
    void data.loadWorkflows(true);
    void data.loadWorkflows(true);
    pending[2]?.resolve({});
    pending[1]?.resolve({ entries: [workflow] });
    await settle();
    expect(data.getState()).toMatchObject({ workflows: [], workflowsError: "" });
    await new MissionControlData({}, fakeTimers()).loadWorkflows(true);
  });
});

describe("MissionControlData heartbeat", () => {
  it("subscribes while active and visible, and ignores updates after leaving", async () => {
    let push: ((next: HeartbeatSnapshot) => void) | undefined;
    const off = vi.fn();
    const data = new MissionControlData(
      {
        heartbeat: async () => heartbeat,
        onHeartbeatChanged: (listener) => {
          push = listener;
          return off;
        },
      },
      fakeTimers(),
    );
    data.configure({ active: true, visible: true, paused: false, windows: [] });
    expect(data.getState().heartbeatLoading).toBe(true);
    await settle();
    expect(data.getState()).toMatchObject({ heartbeat, heartbeatLoading: false });
    const pushed = { revision: 2 } as HeartbeatSnapshot;
    push?.(pushed);
    expect(data.getState().heartbeat).toBe(pushed);
    data.configure({ active: true, visible: true, paused: true, windows: [] });
    expect(off).not.toHaveBeenCalled();
    data.configure({ active: true, visible: false, paused: false, windows: [] });
    expect(off).toHaveBeenCalledOnce();
    push?.({ revision: 3 } as HeartbeatSnapshot);
    expect(data.getState().heartbeat).toBe(pushed);
  });

  it("reports load failures and drops ones that arrive after leaving", async () => {
    const pending: Deferred<HeartbeatSnapshot>[] = [];
    const data = new MissionControlData(
      {
        heartbeat: () => {
          const next = deferred<HeartbeatSnapshot>();
          pending.push(next);
          return next.promise;
        },
      },
      fakeTimers(),
    );
    data.configure({ active: true, visible: true, paused: false, windows: [] });
    pending[0]?.reject(new Error("Down."));
    await settle();
    expect(data.getState().heartbeatError).toBe("Down.");
    data.configure({ active: false, visible: true, paused: false, windows: [] });
    data.configure({ active: true, visible: true, paused: false, windows: [] });
    data.configure({ active: false, visible: true, paused: false, windows: [] });
    pending[1]?.reject(new Error("late"));
    await settle();
    expect(data.getState().heartbeatError).toBe("Down.");
  });

  it("runs a heartbeat once at a time and reports failures", async () => {
    const runs: Deferred<HeartbeatSnapshot>[] = [];
    const data = new MissionControlData(
      {
        heartbeat: (request) => {
          if (request.action === "snapshot") return Promise.resolve(heartbeat);
          const next = deferred<HeartbeatSnapshot>();
          runs.push(next);
          return next.promise;
        },
      },
      fakeTimers(),
    );
    const first = data.runHeartbeat();
    void data.runHeartbeat();
    expect(runs).toHaveLength(1);
    expect(data.getState().heartbeatTriggering).toBe(true);
    runs[0]?.resolve(heartbeat);
    await first;
    expect(data.getState()).toMatchObject({ heartbeat, heartbeatTriggering: false });
    const second = data.runHeartbeat();
    runs[1]?.reject(new Error("Busy."));
    await second;
    expect(data.getState().heartbeatError).toBe("Busy.");
    await new MissionControlData({}, fakeTimers()).runHeartbeat();
  });
});
