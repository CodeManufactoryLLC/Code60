import type { Clock } from "./clock.js";

/**
 * Accumulates active time (KB-ARCH-013 section 2.5). It advances only while it is set running,
 * so waits for a person, pauses and queueing never count. `spent` is the time saved earlier.
 */
export class ActiveClock {
  private since: number | null = null;

  constructor(
    private readonly clock: Clock,
    private spent = 0,
  ) {}

  /** Active milliseconds so far, including the stretch now running. */
  get elapsed(): number {
    return (
      this.spent + (this.since === null ? 0 : Math.max(0, this.clock.now().getTime() - this.since))
    );
  }

  get running(): boolean {
    return this.since !== null;
  }

  set(running: boolean): void {
    if (running && this.since === null) this.since = this.clock.now().getTime();
    if (!running && this.since !== null) {
      this.spent = this.elapsed;
      this.since = null;
    }
  }
}

/** A deadline measured on an `ActiveClock`. */
export interface ActiveDeadline {
  /** Re-arms the timer after the clock started or stopped. */
  sync(): void;
  /** Disarms the deadline for good. */
  clear(): void;
}

/**
 * Calls `expire` once when `active` has advanced `limitMs` from now. Call `sync` whenever the
 * active clock starts or stops: a stopped clock holds no timer, so a deadline never fires while
 * nothing is running.
 */
export function activeDeadline(
  clock: Clock,
  active: ActiveClock,
  limitMs: number,
  expire: () => void,
): ActiveDeadline {
  const startedAt = active.elapsed;
  let timer: unknown;
  let done = false;
  const sync = () => {
    clock.clearTimeout(timer);
    timer = undefined;
    if (done || !active.running) return;
    const remaining = limitMs - (active.elapsed - startedAt);
    timer = clock.setTimeout(
      () => {
        timer = undefined;
        if (done) return;
        if (active.running && active.elapsed - startedAt >= limitMs) {
          done = true;
          expire();
        } else sync();
      },
      Math.max(0, remaining),
    );
  };
  return {
    sync,
    clear() {
      done = true;
      clock.clearTimeout(timer);
      timer = undefined;
    },
  };
}
