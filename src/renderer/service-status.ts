import { useEffect, useMemo, useState } from "react";
import type {
  ApplicationClient,
  HealthCheckId,
  HealthSnapshot,
  HeartbeatSnapshot,
} from "../bridge/index.js";

/**
 * The navigation's service dots: one per background service that can stop while the backend
 * connection stays open. `idle` is a service the user turned off; `unknown` has no reading yet.
 */
type ServiceDotState = "up" | "degraded" | "down" | "idle" | "unknown";
type ServiceDotId = "scheduler" | "memory" | "heartbeat";

export interface ServiceDot {
  id: ServiceDotId;
  label: string;
  state: ServiceDotState;
  summary: string;
}

export interface ServiceReadings {
  health: HealthSnapshot | null;
  heartbeat: HeartbeatSnapshot | null;
}

type ServiceApi = Pick<
  ApplicationClient,
  "healthCheck" | "onHealthChanged" | "heartbeat" | "onHeartbeatChanged"
>;

/** How often the scheduler is asked for its status. */
export const SERVICE_PROBE_MS = 60_000;
/**
 * The memory worker exits after a minute without requests, and a probe starts it again, so it is
 * probed on every fifth tick to leave it asleep most of the time.
 */
export const MEMORY_PROBE_EVERY = 5;
/** How often the dots are worked out again without news, so a late heartbeat shows as late. */
export const DOT_REFRESH_MS = 30_000;
/** A heartbeat this late is overdue; one a whole interval late has stopped. */
const HEARTBEAT_GRACE_MS = 2 * 60_000;

const CHECKS: readonly {
  id: Exclude<ServiceDotId, "heartbeat">;
  label: string;
  check: HealthCheckId;
}[] = [
  { id: "scheduler", label: "Scheduler", check: "scheduler-status" },
  { id: "memory", label: "Memory", check: "memory-health" },
];

function checkDot(
  id: ServiceDotId,
  label: string,
  health: HealthSnapshot | null,
  checkId: HealthCheckId,
): ServiceDot {
  const check = health?.checks.find((item) => item.id === checkId);
  if (!check || check.status === "not_checked" || check.status === "running")
    return { id, label, state: "unknown", summary: "Checking…" };
  const state: ServiceDotState =
    check.status === "healthy"
      ? "up"
      : check.status === "warning"
        ? "degraded"
        : check.status === "not_configured"
          ? "idle"
          : "down";
  return { id, label, state, summary: check.summary };
}

export function heartbeatDot(snapshot: HeartbeatSnapshot | null, now: number): ServiceDot {
  const dot = (state: ServiceDotState, summary: string): ServiceDot => ({
    id: "heartbeat",
    label: "Heartbeat",
    state,
    summary,
  });
  if (!snapshot) return dot("unknown", "Checking…");
  if (!snapshot.policy.enabled) return dot("idle", "Scheduled heartbeats are off.");
  if (snapshot.running) return dot("up", "A heartbeat is running.");
  if (!snapshot.nextRunAt) return dot("down", "No heartbeat is scheduled.");
  const late = now - Date.parse(snapshot.nextRunAt);
  const minutes = Math.floor(late / 60_000);
  if (late > snapshot.policy.intervalMinutes * 60_000)
    return dot("down", `Heartbeats have stopped: the last one was due ${minutes} min ago.`);
  if (late > HEARTBEAT_GRACE_MS) return dot("degraded", `The heartbeat is ${minutes} min overdue.`);
  if (snapshot.lastCompletedRun?.status === "failed")
    return dot("degraded", "The last heartbeat failed.");
  return dot(
    "up",
    `Running every ${snapshot.policy.intervalMinutes} min${snapshot.lastCompletedRun ? "" : "; first run pending"}.`,
  );
}

/** The dots in header order. */
export function serviceDots(readings: ServiceReadings, now: number): ServiceDot[] {
  return [
    ...CHECKS.map((entry) => checkDot(entry.id, entry.label, readings.health, entry.check)),
    heartbeatDot(readings.heartbeat, now),
  ];
}

/** Without a backend connection nothing the dots show can be read. */
export const unreachableDots = (dots: readonly ServiceDot[]): ServiceDot[] =>
  dots.map((dot) => ({ ...dot, state: "unknown", summary: "Backend unreachable." }));

export interface ServiceWatchPorts {
  setInterval(run: () => void, ms: number): unknown;
  clearInterval(timer: unknown): void;
  hidden(): boolean;
}

const browserPorts: ServiceWatchPorts = {
  setInterval: (run, ms) => setInterval(run, ms),
  clearInterval: (timer) => clearInterval(timer as ReturnType<typeof setInterval>),
  hidden: () => document.hidden,
};

/**
 * Keeps the readings current: backend pushes arrive through the change events, and a timer
 * re-runs the two passive checks so a service that stops between heartbeats still turns red.
 */
export function watchServices(
  api: ServiceApi,
  onChange: (readings: ServiceReadings) => void,
  ports: ServiceWatchPorts = browserPorts,
): () => void {
  let active = true;
  let tick = 0;
  const readings: ServiceReadings = { health: null, heartbeat: null };
  const accept = <K extends keyof ServiceReadings>(key: K, next: ServiceReadings[K]) => {
    const current = readings[key];
    if (!active || !next || (current && next.revision < current.revision)) return;
    readings[key] = next;
    onChange({ ...readings });
  };
  const probe = (check: HealthCheckId) =>
    void api
      .healthCheck?.({ action: "run", scope: { kind: "check", checkId: check } })
      .then((next) => accept("health", next))
      // A failed probe leaves the last reading; a lost backend shows on the backend dot.
      .catch(() => {});
  // Subscribe before the first reads so updates arriving during them are never missed.
  const offHealth = api.onHealthChanged?.((next) => accept("health", next));
  const offHeartbeat = api.onHeartbeatChanged?.((next) => accept("heartbeat", next));
  void api
    .heartbeat?.({ action: "snapshot" })
    .then((next) => accept("heartbeat", next))
    .catch(() => {});
  for (const entry of CHECKS) probe(entry.check);
  const timer = ports.setInterval(() => {
    if (ports.hidden()) return;
    tick++;
    probe("scheduler-status");
    if (tick % MEMORY_PROBE_EVERY === 0) probe("memory-health");
  }, SERVICE_PROBE_MS);
  return () => {
    active = false;
    ports.clearInterval(timer);
    offHealth?.();
    offHeartbeat?.();
  };
}

/**
 * Reports the dots only when one of them changes. A probe publishes several snapshots a minute
 * that repeat what the dots show, and each report renders the whole app again.
 */
export function watchServiceDots(
  api: ServiceApi,
  onChange: (dots: ServiceDot[]) => void,
  now: () => number = Date.now,
): () => void {
  let readings: ServiceReadings = { health: null, heartbeat: null };
  let shown: ServiceDot[] | undefined;
  const refresh = () => {
    if (document.hidden) return;
    const next = serviceDots(readings, now());
    if (shown && sameDots(shown, next)) return;
    shown = next;
    onChange(next);
  };
  const stop = watchServices(api, (next) => {
    readings = next;
    refresh();
  });
  const timer = setInterval(refresh, DOT_REFRESH_MS);
  document.addEventListener("visibilitychange", refresh);
  return () => {
    stop();
    clearInterval(timer);
    document.removeEventListener("visibilitychange", refresh);
  };
}

/** The sidebar's service dots, or none while disabled (the start screen). */
export function useServiceDots(
  api: ServiceApi,
  enabled: boolean,
  connected: boolean | undefined,
): ServiceDot[] {
  const [dots, setDots] = useState(() => serviceDots({ health: null, heartbeat: null }, 0));
  const reachable = connected !== false;
  const watching = enabled && reachable;
  useEffect(() => {
    if (!watching) return;
    // The first report after connecting often reads the same as the dots already shown.
    return watchServiceDots(api, (next) => setDots((last) => keepSameDots(last, next)));
  }, [api, watching]);
  return useMemo(
    () => (!enabled ? [] : reachable ? dots : unreachableDots(dots)),
    [enabled, reachable, dots],
  );
}

/** True when every dot in `b` reads the same as in `a` (`keepSameDots` would keep `a`). */
export const sameDots = (a: ServiceDot[], b: ServiceDot[]) => keepSameDots(a, b) === a;

/** `previous` while every dot in `next` reads the same as it; otherwise `next`. */
export function keepSameDots(previous: ServiceDot[] | undefined, next: ServiceDot[]): ServiceDot[] {
  if (!previous || previous.length !== next.length) return next;
  const same = next.every((dot, index) => {
    const before = previous[index];
    return (
      before?.id === dot.id &&
      before.label === dot.label &&
      before.state === dot.state &&
      before.summary === dot.summary
    );
  });
  return same ? previous : next;
}
