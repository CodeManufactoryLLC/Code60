import { WORKER_STALL_MINUTES, type WorkerStallKind } from "../bridge/index.js";
import type { RunEvent, RunStatus } from "../core/index.js";

/** Time and timeouts for watches like this one; tests pass a fake one. */
export interface TimerClock {
  now(): number;
  /** Runs `run` after `delay` milliseconds and returns a function that cancels it. */
  schedule(run: () => void, delay: number): () => void;
}

/** The real clock; its timeouts never keep the process alive. */
export const systemTimerClock: TimerClock = {
  now: () => Date.now(),
  schedule(run, delay) {
    const handle = setTimeout(run, delay);
    handle.unref?.();
    return () => clearTimeout(handle);
  },
};

/** How often the watch looks for stalled workers. */
const CHECK_EVERY_MS = 60_000;
const MINUTE = 60_000;

interface Watched {
  turn: number;
  status: RunStatus;
  /** When the worker last sent anything at all. */
  lastEventAt: number;
  /** When its current permission request started waiting. */
  waitingSince: number | undefined;
  /** The stalls already reported for this turn. */
  reported: Set<WorkerStallKind>;
}

/** A worker that is still running but has stopped making progress. */
export interface WorkerStall {
  runId: string;
  kind: WorkerStallKind;
  turn: number;
  minutes: number;
}

/**
 * Notices, in code, a worker that is still in a turn but has gone quiet or is waiting on a person,
 * so its orchestrator hears about it before the turn timeout ends it. Each kind is reported at most
 * once per worker turn; the usual update still follows when the turn ends. The owner feeds it every
 * event of its workers and decides what a report becomes.
 */
export class WorkerStallWatch {
  private readonly runs = new Map<string, Watched>();
  private cancel: (() => void) | undefined;

  constructor(
    private readonly clock: TimerClock,
    private readonly report: (stall: WorkerStall) => void,
  ) {}

  /** Records one event of a worker the owner tracks. */
  observe(event: RunEvent): void {
    const now = this.clock.now();
    let run = this.runs.get(event.runId);
    if (event.type === "prompt") {
      run = {
        turn: event.turn,
        status: "running",
        lastEventAt: now,
        waitingSince: undefined,
        reported: new Set(),
      };
      this.runs.set(event.runId, run);
      this.arm();
      return;
    }
    if (!run) return;
    run.lastEventAt = now;
    if (event.type !== "status") return;
    run.status = event.status;
    if (event.status === "waiting") run.waitingSince ??= now;
    else run.waitingSince = undefined;
    // Between turns, or ended: nothing to watch until the next prompt.
    if (event.status !== "running" && event.status !== "waiting") this.forget(event.runId);
  }

  /** Stops watching a worker the owner no longer tracks. */
  forget(runId: string): void {
    this.runs.delete(runId);
    if (this.runs.size) return;
    this.cancel?.();
    this.cancel = undefined;
  }

  /** Reports each stall that has passed its limit and was not reported in this turn. */
  check(): void {
    const now = this.clock.now();
    for (const [runId, run] of this.runs) {
      const since =
        run.status === "waiting"
          ? { kind: "permission" as const, at: run.waitingSince ?? now }
          : run.status === "running"
            ? { kind: "silent" as const, at: run.lastEventAt }
            : undefined;
      if (!since || run.reported.has(since.kind)) continue;
      const minutes = (now - since.at) / MINUTE;
      if (minutes < WORKER_STALL_MINUTES[since.kind]) continue;
      run.reported.add(since.kind);
      this.report({ runId, kind: since.kind, turn: run.turn, minutes });
    }
  }

  stop(): void {
    this.cancel?.();
    this.cancel = undefined;
    this.runs.clear();
  }

  /** Checks once a minute while any worker is in a turn, and not otherwise. */
  private arm(): void {
    if (this.cancel) return;
    this.cancel = this.clock.schedule(() => {
      this.cancel = undefined;
      this.check();
      if (this.runs.size) this.arm();
    }, CHECK_EVERY_MS);
  }
}
