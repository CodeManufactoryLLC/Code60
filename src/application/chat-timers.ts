import { randomBytes } from "node:crypto";
import {
  parseTimerTool,
  TIMER_LIMITS,
  type TimerSummary,
  type TimerTool,
  type TimerWake,
  timerSchedule,
} from "../bridge/index.js";

/** Time and timeouts for chat timers; tests pass a fake one. */
export interface TimerClock {
  now(): number;
  /** Runs `run` after `delay` milliseconds and returns a function that cancels it. */
  schedule(run: () => void, delay: number): () => void;
}

/** The real clock; its timers never keep the process alive. */
export const systemTimerClock: TimerClock = {
  now: () => Date.now(),
  schedule(run, delay) {
    const handle = setTimeout(run, delay);
    handle.unref?.();
    return () => clearTimeout(handle);
  },
};

interface ChatTimer {
  id: string;
  note: string;
  nextAt: number;
  repeatMs?: number | undefined;
  /** Wake-ups left, counting the one at `nextAt`; absent when it repeats until cancelled. */
  remaining?: number | undefined;
  fired: number;
  /** The chat's task when the timer was set, so its wake-ups go to the same task. */
  taskId?: string | undefined;
  cancel?: (() => void) | undefined;
}

/** A wake-up waiting for the chat's next free turn. */
export interface PendingWake extends TimerWake {
  taskId?: string | undefined;
}

/**
 * The timers one project chat set for itself with `code60_set_timer`. They live in memory only.
 * When one comes due its wake-up waits in `pending` until the chat delivers it between turns; a
 * repeating timer that comes due again before then is merged into the waiting wake-up, so missed
 * intervals never pile up.
 */
export class ChatTimers {
  private readonly timers = new Map<string, ChatTimer>();
  private wakes: PendingWake[] = [];
  private armed = true;

  /** Called when a wake-up is waiting; the coordinator delivers it at the chat's next free turn. */
  onDue: () => void = () => {};

  constructor(private readonly clock: TimerClock = systemTimerClock) {}

  get size(): number {
    return this.timers.size;
  }

  /** Wake-ups waiting for delivery, oldest first. */
  pending(): readonly PendingWake[] {
    return this.wakes;
  }

  /** Drops wake-ups once the chat accepted them. */
  acknowledge(delivered: readonly PendingWake[]): void {
    this.wakes = this.wakes.filter((wake) => !delivered.includes(wake));
  }

  call(name: TimerTool, args: unknown, taskId: string | undefined): unknown {
    if (name === "code60_list_timers") {
      parseTimerTool(name, args);
      return { now: new Date(this.clock.now()).toISOString(), timers: this.list() };
    }
    if (name === "code60_cancel_timer") {
      const { timerId } = parseTimerTool(name, args);
      if (!this.cancel(timerId)) throw new Error(`This chat has no timer ${timerId}`);
      return { cancelled: timerId };
    }
    return this.set(parseTimerTool(name, args), taskId);
  }

  private set(
    args: {
      note: string;
      delaySeconds?: number | undefined;
      at?: string | undefined;
      repeatSeconds?: number | undefined;
      times?: number | undefined;
    },
    taskId: string | undefined,
  ): TimerSummary {
    if (this.timers.size >= TIMER_LIMITS.timers)
      throw new Error(
        `This chat already has ${TIMER_LIMITS.timers} timers. Cancel one with code60_cancel_timer first.`,
      );
    const now = this.clock.now();
    const repeatMs = args.repeatSeconds === undefined ? undefined : args.repeatSeconds * 1000;
    let nextAt: number;
    if (args.at !== undefined) {
      nextAt = Date.parse(args.at);
      const delay = nextAt - now;
      if (
        delay < TIMER_LIMITS.minDelaySeconds * 1000 ||
        delay > TIMER_LIMITS.maxDelaySeconds * 1000
      )
        throw new Error(
          `at must be between ${TIMER_LIMITS.minDelaySeconds} seconds and 7 days from now (${new Date(now).toISOString()})`,
        );
    } else
      nextAt = now + (args.delaySeconds !== undefined ? args.delaySeconds * 1000 : (repeatMs ?? 0));
    let id: string;
    do id = `timer-${randomBytes(4).toString("hex")}`;
    while (this.timers.has(id));
    const timer: ChatTimer = {
      id,
      note: args.note,
      nextAt,
      repeatMs,
      remaining: repeatMs === undefined ? 1 : args.times,
      fired: 0,
      taskId,
    };
    this.timers.set(id, timer);
    this.arm(timer);
    return this.summary(timer);
  }

  list(): TimerSummary[] {
    return [...this.timers.values()]
      .toSorted((a, b) => a.nextAt - b.nextAt)
      .map((timer) => this.summary(timer));
  }

  cancel(id: string): boolean {
    const timer = this.timers.get(id);
    if (!timer) return false;
    timer.cancel?.();
    this.timers.delete(id);
    this.wakes = this.wakes.filter((wake) => wake.timerId !== id);
    return true;
  }

  /** Keeps only the timers (and waiting wake-ups) that pass `keep`, such as after a rewind. */
  retain(keep: (taskId: string | undefined) => boolean): void {
    for (const timer of [...this.timers.values()]) if (!keep(timer.taskId)) this.cancel(timer.id);
    this.wakes = this.wakes.filter((wake) => keep(wake.taskId));
  }

  /** Stops every timeout without forgetting the timers, as when the chat is revoked. */
  disarm(): void {
    this.armed = false;
    for (const timer of this.timers.values()) {
      timer.cancel?.();
      timer.cancel = undefined;
    }
  }

  /**
   * Takes over the timers and waiting wake-ups of the chat this one replaces (a restart), and
   * arms them here. A timer that came due while neither chat held it comes due at once.
   */
  adopt(previous: ChatTimers): void {
    previous.disarm();
    for (const timer of previous.timers.values()) this.timers.set(timer.id, timer);
    this.wakes.push(...previous.wakes);
    previous.timers.clear();
    previous.wakes = [];
    if (this.armed) for (const timer of this.timers.values()) this.arm(timer);
    if (this.wakes.length) this.onDue();
  }

  private arm(timer: ChatTimer): void {
    if (!this.armed) return;
    timer.cancel?.();
    timer.cancel = this.clock.schedule(
      () => this.fire(timer.id),
      Math.max(0, timer.nextAt - this.clock.now()),
    );
  }

  private fire(id: string): void {
    const timer = this.timers.get(id);
    if (!timer) return;
    timer.cancel = undefined;
    const now = this.clock.now();
    if (now < timer.nextAt) {
      // A timeout can wake a little early; wait for the rest.
      this.arm(timer);
      return;
    }
    // Intervals that passed while the backend was asleep count once each, never as a backlog.
    let missed = 0;
    if (timer.repeatMs !== undefined)
      while (
        timer.nextAt + timer.repeatMs <= now &&
        (timer.remaining === undefined || timer.remaining - missed > 1)
      ) {
        timer.nextAt += timer.repeatMs;
        missed++;
      }
    const comes = 1 + missed;
    timer.fired += comes;
    if (timer.remaining !== undefined) timer.remaining -= comes;
    const left = timer.remaining;
    const waiting = this.wakes.find((wake) => wake.timerId === id);
    if (waiting) {
      waiting.merged += comes;
      waiting.remaining = left;
    } else
      this.wakes.push({
        timerId: id,
        note: timer.note,
        dueAt: timer.nextAt,
        merged: missed,
        repeatMs: timer.repeatMs,
        remaining: left,
        taskId: timer.taskId,
      });
    if (timer.repeatMs === undefined || left === 0) this.timers.delete(id);
    else {
      timer.nextAt += timer.repeatMs;
      this.arm(timer);
    }
    this.onDue();
  }

  private summary(timer: ChatTimer): TimerSummary {
    return {
      timerId: timer.id,
      note: timer.note,
      nextAt: new Date(timer.nextAt).toISOString(),
      schedule: timerSchedule(timer.repeatMs, timer.remaining),
      ...(timer.repeatMs === undefined ? {} : { repeatSeconds: timer.repeatMs / 1000 }),
      ...(timer.repeatMs === undefined || timer.remaining === undefined
        ? {}
        : { remaining: timer.remaining }),
      fired: timer.fired,
    };
  }
}
