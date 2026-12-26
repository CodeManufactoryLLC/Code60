import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_HEARTBEAT_POLICY,
  type HealthCheckItem,
  type HealthCheckRequest,
  type HealthSnapshot,
  type HeartbeatSnapshot,
} from "../bridge/index.js";
import {
  heartbeatDot,
  keepSameDots,
  MEMORY_PROBE_EVERY,
  SERVICE_PROBE_MS,
  type ServiceDot,
  type ServiceReadings,
  sameDots,
  serviceDots,
  watchServices,
} from "./service-status.js";

const NOW = Date.parse("2026-12-12T12:00:00.000Z");
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

function health(
  statuses: Partial<Record<HealthCheckItem["id"], HealthCheckItem["status"]>>,
  revision = 1,
): HealthSnapshot {
  return {
    revision,
    checks: Object.entries(statuses).map(([id, status]) => ({
      id,
      status,
      summary: `${id} ${status}`,
    })),
  } as unknown as HealthSnapshot;
}

function heartbeat(patch: Partial<HeartbeatSnapshot> = {}, revision = 1): HeartbeatSnapshot {
  return {
    revision,
    policy: { ...DEFAULT_HEARTBEAT_POLICY },
    nextRunAt: at(60_000),
    running: false,
    lowDiskPausedByHeartbeat: false,
    currentRun: null,
    lastCompletedRun: { status: "healthy" },
    recentRuns: [],
    storageWarning: null,
    ...patch,
  } as HeartbeatSnapshot;
}

describe("service dots", () => {
  it("maps each health status of the scheduler and memory checks to a dot state", () => {
    const state = (status: HealthCheckItem["status"]) =>
      serviceDots({ health: health({ "scheduler-status": status }), heartbeat: null }, NOW)[0]
        ?.state;
    expect(state("healthy")).toBe("up");
    expect(state("warning")).toBe("degraded");
    expect(state("error")).toBe("down");
    expect(state("unavailable")).toBe("down");
    expect(state("not_configured")).toBe("idle");
    expect(state("not_checked")).toBe("unknown");
    expect(state("running")).toBe("unknown");
  });

  it("lists Scheduler, Memory and Heartbeat in order with the check's own summary", () => {
    const dots = serviceDots(
      {
        health: health({ "scheduler-status": "healthy", "memory-health": "warning" }),
        heartbeat: heartbeat(),
      },
      NOW,
    );
    expect(dots.map((dot) => [dot.id, dot.label, dot.state])).toEqual([
      ["scheduler", "Scheduler", "up"],
      ["memory", "Memory", "degraded"],
      ["heartbeat", "Heartbeat", "up"],
    ]);
    expect(dots[1]?.summary).toBe("memory-health warning");
    expect(serviceDots({ health: null, heartbeat: null }, NOW).map((dot) => dot.state)).toEqual([
      "unknown",
      "unknown",
      "unknown",
    ]);
  });

  it("reads nothing as known while the backend is unreachable", () => {
    const dots = serviceDots(
      { health: health({ "scheduler-status": "healthy" }), heartbeat: heartbeat() },
      NOW,
      false,
    );
    expect(dots.every((dot) => dot.state === "unknown")).toBe(true);
    expect(dots[0]?.summary).toBe("Backend unreachable.");
  });

  it("turns the heartbeat amber once overdue and red once a whole interval is missed", () => {
    expect(heartbeatDot(null, NOW).state).toBe("unknown");
    expect(heartbeatDot(heartbeat(), NOW)).toMatchObject({
      state: "up",
      summary: "Running every 5 min.",
    });
    expect(heartbeatDot(heartbeat({ lastCompletedRun: null }), NOW).summary).toBe(
      "Running every 5 min; first run pending.",
    );
    expect(heartbeatDot(heartbeat({ nextRunAt: at(-60_000) }), NOW).state).toBe("up");
    expect(heartbeatDot(heartbeat({ nextRunAt: at(-3 * 60_000) }), NOW)).toMatchObject({
      state: "degraded",
      summary: "The heartbeat is 3 min overdue.",
    });
    expect(heartbeatDot(heartbeat({ nextRunAt: at(-6 * 60_000) }), NOW)).toMatchObject({
      state: "down",
      summary: "Heartbeats have stopped: the last one was due 6 min ago.",
    });
    expect(heartbeatDot(heartbeat({ nextRunAt: at(-6 * 60_000), running: true }), NOW).state).toBe(
      "up",
    );
    expect(heartbeatDot(heartbeat({ nextRunAt: null }), NOW).state).toBe("down");
    expect(
      heartbeatDot(
        heartbeat({
          lastCompletedRun: { status: "failed" } as HeartbeatSnapshot["lastCompletedRun"],
        }),
        NOW,
      ).state,
    ).toBe("degraded");
    expect(
      heartbeatDot(
        heartbeat({
          policy: { ...DEFAULT_HEARTBEAT_POLICY, enabled: false },
          nextRunAt: null,
        }),
        NOW,
      ).state,
    ).toBe("idle");
  });
});

describe("watchServices", () => {
  function harness() {
    const listeners: {
      health?: (snapshot: HealthSnapshot) => void;
      heartbeat?: (snapshot: HeartbeatSnapshot) => void;
    } = {};
    const probes: string[] = [];
    const off = { health: vi.fn(), heartbeat: vi.fn() };
    const seen: ServiceReadings[] = [];
    let tick: () => void = () => {};
    let hidden = false;
    let failing = false;
    const clearInterval = vi.fn();
    const api = {
      healthCheck: async (request: HealthCheckRequest) => {
        if (request.action !== "run" || request.scope.kind !== "check") throw new Error("scope");
        probes.push(request.scope.checkId);
        if (failing) throw new Error("offline");
        return health({ [request.scope.checkId]: "healthy" }, probes.length);
      },
      onHealthChanged: (listener: (snapshot: HealthSnapshot) => void) => {
        listeners.health = listener;
        return off.health;
      },
      heartbeat: async () => heartbeat({}, 5),
      onHeartbeatChanged: (listener: (snapshot: HeartbeatSnapshot) => void) => {
        listeners.heartbeat = listener;
        return off.heartbeat;
      },
    };
    const stop = watchServices(api, (readings) => seen.push(readings), {
      setInterval: (run, ms) => {
        expect(ms).toBe(SERVICE_PROBE_MS);
        tick = run;
        return "timer";
      },
      clearInterval,
      hidden: () => hidden,
    });
    return {
      listeners,
      probes,
      off,
      seen,
      stop,
      clearInterval,
      tick: () => tick(),
      setHidden: (value: boolean) => {
        hidden = value;
      },
      setFailing: (value: boolean) => {
        failing = value;
      },
    };
  }

  it("probes both checks and reads the heartbeat at once", async () => {
    const watch = harness();
    expect(watch.probes).toEqual(["scheduler-status", "memory-health"]);
    await vi.waitFor(() => expect(watch.seen.at(-1)?.heartbeat?.revision).toBe(5));
    expect(watch.seen.at(-1)?.health?.revision).toBe(2);
  });

  it("re-probes the scheduler every tick and memory every fifth, never while hidden", () => {
    const watch = harness();
    watch.probes.length = 0;
    watch.setHidden(true);
    watch.tick();
    expect(watch.probes).toEqual([]);
    watch.setHidden(false);
    for (let i = 0; i < MEMORY_PROBE_EVERY; i++) watch.tick();
    expect(watch.probes.filter((id) => id === "scheduler-status")).toHaveLength(MEMORY_PROBE_EVERY);
    expect(watch.probes.filter((id) => id === "memory-health")).toHaveLength(1);
  });

  it("takes pushed snapshots, drops older revisions and keeps the last reading on failure", async () => {
    const watch = harness();
    await vi.waitFor(() => expect(watch.seen.at(-1)?.health?.revision).toBe(2));
    watch.listeners.health?.(health({ "scheduler-status": "error" }, 9));
    expect(watch.seen.at(-1)?.health?.revision).toBe(9);
    watch.listeners.health?.(health({ "scheduler-status": "healthy" }, 3));
    expect(watch.seen.at(-1)?.health?.revision).toBe(9);
    watch.listeners.heartbeat?.(heartbeat({ running: true }, 6));
    expect(watch.seen.at(-1)?.heartbeat?.running).toBe(true);
    const count = watch.seen.length;
    watch.setFailing(true);
    watch.tick();
    await vi.waitFor(() => expect(watch.probes).toHaveLength(3));
    expect(watch.seen).toHaveLength(count);
  });

  it("stops listening, probing and reporting once stopped", () => {
    const watch = harness();
    watch.stop();
    expect(watch.clearInterval).toHaveBeenCalledWith("timer");
    expect(watch.off.health).toHaveBeenCalledOnce();
    expect(watch.off.heartbeat).toHaveBeenCalledOnce();
    const count = watch.seen.length;
    watch.listeners.health?.(health({ "scheduler-status": "error" }, 99));
    expect(watch.seen).toHaveLength(count);
  });

  it("works against a client without health or heartbeat support", () => {
    const stop = watchServices({}, () => {}, {
      setInterval: () => "timer",
      clearInterval: () => {},
      hidden: () => false,
    });
    expect(() => stop()).not.toThrow();
  });
});

describe("the dots handed on", () => {
  const dot = (state: ServiceDot["state"], summary = "Running."): ServiceDot => ({
    id: "memory",
    label: "Memory",
    state,
    summary,
  });
  it("stay the same array while every dot reads the same, so the sidebar's marks do not render again", () => {
    const first = [dot("up")];
    expect(keepSameDots(first, [dot("up")])).toBe(first);
    const changed = [dot("down")];
    expect(keepSameDots(first, changed)).toBe(changed);
    const reworded = [dot("up", "Running again.")];
    expect(keepSameDots(first, reworded)).toBe(reworded);
    const more = [dot("up"), { ...dot("up"), id: "heartbeat" as const }];
    expect(keepSameDots(first, more)).toBe(more);
    expect(keepSameDots(undefined, first)).toBe(first);
    expect(sameDots(first, [dot("up")])).toBe(true);
    expect(sameDots(first, changed)).toBe(false);
  });
});
