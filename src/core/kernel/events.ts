import type { Clock } from "./clock.js";

/**
 * How long a subscriber waits for an event's ledger append before the event is delivered anyway,
 * marked `persisted: false`. Short enough that streamed text stays fluid on a slow disk.
 */
export const EVENT_APPEND_GRACE_MS = 50;

/** How one event reached a subscriber. A property of the delivery, never of the event. */
export interface EventDelivery {
  /** False when the ledger append failed, or had not finished within the grace period. */
  persisted: boolean;
}

export interface EventStreamOptions<E> {
  clock: Clock;
  /** Appends one event to the ledger. */
  append(event: E): Promise<void>;
  /** Hands one event to the subscribers. Called in emit order, once per event. */
  deliver(event: E, delivery: EventDelivery): void;
  /** Called for every append that fails. */
  appendFailed(error: unknown): void;
  /** Sequence number of the last event already in the ledger; 0 for a new run. */
  lastSeq?: number;
  graceMs?: number;
}

/** One run's event stream (KB-ARCH-013 section 2.6). */
export interface EventStream<E> {
  /**
   * Stamps the next sequence number, appends the event to the ledger and delivers it once the
   * append settles or the grace period ends, whichever is first. Returns the event at once.
   */
  emit(make: (seq: number) => E): E;
  /** Resolves once every event emitted so far has been delivered. */
  drained(): Promise<void>;
}

interface Entry<E> {
  event: E;
  state: "pending" | "saved" | "failed";
  deadline: number;
  waiters: (() => void)[];
}

/**
 * Persisted-before-published delivery with per-run sequence numbers. Events reach subscribers in
 * emit order. A failing `deliver` or `appendFailed` never stops the stream.
 */
export function createEventStream<E>(options: EventStreamOptions<E>): EventStream<E> {
  const { clock } = options;
  const grace = options.graceMs ?? EVENT_APPEND_GRACE_MS;
  const queue: Entry<E>[] = [];
  let seq = options.lastSeq ?? 0;
  let timer: unknown;
  let armed = false;
  let flushing = false;

  const arm = () => {
    const head = queue[0];
    if (armed || head === undefined) return;
    armed = true;
    timer = clock.setTimeout(
      () => {
        armed = false;
        flush();
      },
      Math.max(0, head.deadline - clock.now().getTime()),
    );
  };

  const flush = () => {
    // A subscriber that emits during delivery is served by the loop already running.
    if (flushing) return;
    flushing = true;
    if (armed) {
      clock.clearTimeout(timer);
      armed = false;
    }
    try {
      const now = clock.now().getTime();
      for (let head = queue[0]; head !== undefined; head = queue[0]) {
        if (head.state === "pending" && now < head.deadline) break;
        queue.shift();
        try {
          options.deliver(head.event, { persisted: head.state === "saved" });
        } catch {
          // Subscribers never change execution.
        }
        for (const resolve of head.waiters) resolve();
      }
    } finally {
      flushing = false;
    }
    arm();
  };

  return {
    emit(make) {
      seq += 1;
      const entry: Entry<E> = {
        event: make(seq),
        state: "pending",
        deadline: clock.now().getTime() + grace,
        waiters: [],
      };
      queue.push(entry);
      let appended: Promise<void>;
      try {
        appended = options.append(entry.event);
      } catch (error) {
        appended = Promise.reject(error);
      }
      void appended
        .then(
          () => {
            entry.state = "saved";
          },
          (error) => {
            entry.state = "failed";
            try {
              options.appendFailed(error);
            } catch {
              // Reporting must never disrupt delivery.
            }
          },
        )
        .then(flush);
      if (!flushing) arm();
      return entry.event;
    },
    drained() {
      const last = queue.at(-1);
      if (last === undefined) return Promise.resolve();
      return new Promise((resolve) => {
        last.waiters.push(resolve);
      });
    },
  };
}
